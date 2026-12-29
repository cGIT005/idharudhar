import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROBOT, isPerson, isProtected, isTestFile, loadConfig, passLines, planHash, readState, section, tickAll } from '../lib.mjs';
import { runAll } from '../check.mjs';
import { buildStatus, rememberTurn } from '../status.mjs';
import { judgeFeature, judgeStory, nextItem, planProblems, prFindings, turnsAhead, whyItStopped, worthGoingOn } from '../rules.mjs';

const limits = { turnsPerRun: 1, triesPerStory: 3, featuresWaitingForYou: 2, storiesPerFeature: 12, passLinesPerStory: 7, quietHours: 7 };
const config = { checks: [{ name: 'tests', run: 'x' }], limits, protected: ['.claude/', 'kit/', 'CLAUDE.md'], testFiles: ['**/*.test.*', '**/tests/**'] };
const story = (over = {}) => ({ key: 'a', title: 'Get a code', story: 'As a user…', passes: ['Entering 5 digits shows "Enter 6 digits"'], proof: 'test output', needs: [], ...over });
const plan = (...stories) => ({ feature: { title: 'Sign in', what: 'x', why: 'y' }, stories });

test('a good plan has no problems', () => assert.deepEqual(planProblems(plan(story()), limits), []));
for (const [name, bad, expected] of [
  ['no pass lines', story({ passes: [] }), /no "passes" lines/],
  ['a vague line', story({ passes: ['Login works correctly'] }), /can't be checked/],
  ['too many lines', story({ passes: Array(8).fill('Shows "x"') }), /8 "passes" lines/],
  ['an unknown need', story({ needs: ['zz'] }), /not in the plan/],
  ['no proof', story({ proof: ' ' }), /no "proof"/],
]) test(`a plan is refused for ${name}`, () => assert.match(planProblems(plan(bad), limits).join('\n'), expected));
test('a plan is refused when stories wait for each other', () => {
  const problems = planProblems(plan(story({ needs: ['b'] }), story({ key: 'b', title: 'B', needs: ['c'] }), story({ key: 'c', title: 'C', needs: ['a'] })), limits);
  assert.match(problems.join('\n'), /wait for each other: a → b → c → a/);
});
test('an empty plan is refused', () => assert.ok(planProblems({}, limits).length >= 4));
test('"fast" is fine when there is a number to check', () => assert.deepEqual(planProblems(plan(story({ passes: ['The list loads fast: under 2 seconds on 4G'] })), limits), []));

const body = '### Story\n\nx\n\n### Passes when\n\n- [ ] One\n- [x] Two\n* Three\n1. Four\n\n### Proof\n\n- not a line';
test('pass lines are read from their own section only', () => assert.deepEqual(passLines(body), ['One', 'Two', 'Three', 'Four']));
test('pass lines survive Windows line endings', () => assert.deepEqual(passLines(body.replaceAll('\n', '\r\n')), ['One', 'Two', 'Three', 'Four']));
test('a missing section is empty, not a crash', () => assert.equal(section(null, 'Proof'), ''));
test('ticking boxes does not count as changing the plan, editing a line does', () => {
  const f = { number: 1, title: 'F', body: 'x' };
  const before = planHash(f, [{ number: 2, title: 'S', body }]);
  assert.equal(planHash(f, [{ number: 2, title: 'S', body: tickAll(body) }]), before);
  assert.notEqual(planHash(f, [{ number: 2, title: 'S', body: body.replace('One', 'Won') }]), before);
  assert.notEqual(planHash(f, [{ number: 2, title: 'S', body }, { number: 3, title: 'T', body }]), before);
});

const open = (number, over = {}) => ({ number, title: `S${number}`, state: 'open', labels: [], waitsFor: [], body, ...over });
const feature = (number, over = {}) => ({ number, title: `F${number}`, labels: [], waitsFor: [], memory: {}, approval: { ok: true }, stories: [open(number * 10)], pr: null, ...over });
const next = (...features) => nextItem({ mainRed: null, features }, config);
const closed = (n) => open(n, { state: 'closed' });
const pr = (over = {}) => ({ number: 90, state: 'open', headSha: 'h1', behind: false, changeAsked: null, labels: [], ...over });

test('no checks set up means nothing is built', () => assert.match(nextItem({ features: [feature(1)] }, { ...config, checks: [] }).reason, /No checks/));
test('nothing is built while main is red', () => assert.equal(nextItem({ mainRed: 'url', features: [feature(1)] }, config).kind, 'none'));
test('no checks, an unknown check, a failing one and a missing tool are all red', () => {
  const red = (checks, only) => runAll({ checks }, process.cwd(), only).every((r) => !r.ok);
  assert.ok(red([])); assert.ok(red([{ name: 'a', run: 'true' }], 'b')); assert.ok(red([{ name: 'a', run: 'exit 3' }])); assert.ok(red([{ name: 'a', run: 'no-such-tool-here' }]));
  assert.ok(runAll({ checks: [{ name: 'a', run: 'exit 0' }] })[0].ok);
});
test('the app\'s code does not get the workflow\'s keys', () => {
  process.env.GH_TOKEN = 'secret-a'; process.env.KIT_JOB = 'secret-b';
  const { text } = runAll({ checks: [{ name: 'a', run: 'node -e "console.log(JSON.stringify(process.env))"' }] })[0];
  delete process.env.GH_TOKEN; delete process.env.KIT_JOB;
  assert.ok(text.includes('"CI":"true"')); assert.ok(!text.includes('secret-'));
});
test('an unapproved plan is not built', () => assert.equal(next(feature(1, { approval: { ok: false, reason: 'waiting-for-approval' } })).kind, 'none'));
test('a plan that changed after approval is not built', () => assert.equal(next(feature(1, { approval: { ok: false, reason: 'plan-changed' } })).kind, 'none'));
test('the first free story is chosen', () => {
  assert.equal(next(feature(1, { stories: [closed(10), open(11, { waitsFor: [12] }), open(12, { labels: [{ name: 'needs-you' }] }), open(13)] })).number, 13);
});
test('when every story waits for you, the next feature goes on', () => {
  assert.equal(next(feature(1, { stories: [open(10, { labels: [{ name: 'needs-you' }] })] }), feature(2)).number, 20);
});
test('a feature that waits for another one is skipped', () => assert.equal(next(feature(1, { waitsFor: [5] }), feature(2)).number, 20));
test('all stories closed: the feature is tested', () => assert.equal(next(feature(1, { stories: [closed(10)], pr: pr() })).kind, 'test'));
test('behind main: it is brought up to date before the test', () => assert.equal(next(feature(1, { stories: [closed(10)], pr: pr({ behind: true }) })).kind, 'refresh'));
test('a new commit after the test means a new test', () => assert.equal(next(feature(1, { stories: [closed(10)], pr: pr({ headSha: 'h2' }), memory: { testedSha: 'h1' } })).kind, 'test'));
test('your comment on a finished feature becomes the next work', () => assert.equal(next(feature(1, { stories: [closed(10)], pr: pr({ changeAsked: 't' }), memory: { testedSha: 'h1' } })).kind, 'change'));
test('two finished features waiting: no new one starts, a started one goes on', () => {
  const done = (n) => feature(n, { stories: [closed(n * 10)], pr: pr(), memory: { testedSha: 'h1' } });
  assert.match(next(done(1), done(2), feature(3)).reason, /2 finished features wait/);
  assert.equal(next(done(1), done(2), feature(3, { stories: [closed(30), open(31)] })).number, 31);
  assert.equal(next(done(1), feature(3)).number, 30);
});

test('a run plans turns for all the work that can be done now, and for nothing else', () => {
  const plan = (most, ...features) => turnsAhead({ mainRed: null, features }, { ...config, limits: { ...limits, turnsPerRun: most } });
  const stuck = { labels: [{ name: 'needs-you' }] }; const done = (n) => feature(n, { stories: [closed(n * 10)], pr: pr(), memory: { testedSha: 'h1' } });
  assert.equal(plan(24), 0); assert.equal(plan(24, feature(1, { approval: { ok: false, reason: 'waiting-for-approval' } })), 0);
  assert.equal(plan(24, feature(1, { stories: [open(10), open(11, { waitsFor: [10] }), open(12, stuck), closed(13)] })), 6, 'two open stories, each twice, and two final tests');
  assert.equal(plan(24, feature(1), feature(2)), 8); assert.equal(plan(24, feature(1), feature(2, { waitsFor: [1] })), 4); assert.equal(plan(5, feature(1), feature(2)), 5);
  assert.equal(plan(24, feature(1, { stories: [closed(10)], pr: pr() })), 4); assert.equal(plan(24, feature(1, { stories: [open(10, stuck)] })), 0);
  assert.equal(plan(24, done(1), done(2), feature(3)), 0, 'two finished ones wait for you'); assert.equal(plan(24, done(1), feature(3)), 4);
  assert.equal(turnsAhead({ mainRed: 'url', features: [feature(1)] }, config), 0);
});
test('one hiccup does not end a run, a second in a row does, and so does a limit or a dead sign-in', () => {
  assert.ok(worthGoingOn(null)); assert.ok(worthGoingOn(undefined)); assert.ok(worthGoingOn({ cause: 'unknown', stops: 1 })); assert.ok(!worthGoingOn({ cause: 'review', stops: 2 }));
  assert.ok(!worthGoingOn({ cause: 'limit', stops: 0 })); assert.ok(!worthGoingOn({ cause: 'sign-in', stops: 1 }));
});

const good = { head: 'abc', hasWork: true, touchedRules: [], checks: [{ name: 'tests', ok: true }] };
const met = (...n) => ({ lines: n.map((line) => ({ line, verdict: 'met', evidence: 'x' })), problems: [] });
const judge = (over) => judgeStory({ lines: ['A', 'B'], asked: false, buildFailed: false, pushed: true, verify: good, hasPr: true, review: met(1, 2), ...over });
test('done needs green checks, a pull request and every line met', () => assert.equal(judge().outcome, 'done'));
test('a red check is never done, whatever the reviewer says', () => {
  const result = judge({ verify: { ...good, checks: [{ name: 'tests', ok: false, tail: 'boom' }] } });
  assert.equal(result.outcome, 'again'); assert.match(result.findings[0], /boom/);
});
test('touching the rules is never done', () => assert.equal(judge({ verify: { ...good, touchedRules: ['kit/config.json'] } }).outcome, 'again'));
test('nothing pushed is never done', () => assert.equal(judge({ verify: { ...good, hasWork: false } }).outcome, 'again'));
test('no pull request is never done', () => assert.equal(judge({ hasPr: false }).outcome, 'again'));
test('one line not met is not done', () => assert.equal(judge({ review: { lines: [{ line: 1, verdict: 'met' }, { line: 2, verdict: 'not_met', evidence: 'y' }], problems: [] } }).outcome, 'again'));
test('a skipped line does not pass, and does not cost the story a try', () => {
  const result = judge({ review: met(1) });
  assert.equal(result.outcome, 'stopped'); assert.match(result.why.text, /line 2/);
});
test('no review at all does not pass', () => assert.equal(judge({ review: null }).outcome, 'stopped'));
test('a line only the running app can show is passed on to the final test', () => {
  assert.deepEqual(judge({ review: { lines: [{ line: 1, verdict: 'met' }, { line: 2, verdict: 'cannot_tell' }], problems: [] } }).unproven, [2]);
});
test('a reported problem stops "done"', () => assert.equal(judge({ review: { ...met(1, 2), problems: [{ what: 'Leaks data', where: 'a.js:1', why_it_matters: 'z' }] } }).outcome, 'again'));
test('a run that broke down does not cost the story a try', () => {
  const result = judge({ buildFailed: true, pushed: false, log: "You've hit your weekly limit · resets 2am" });
  assert.equal(result.outcome, 'stopped'); assert.equal(result.why.cause, 'limit');
});
test('a build that ran out of time but pushed good work is judged on the work', () => assert.equal(judge({ buildFailed: true }).outcome, 'done'));
test('a question goes to you before anything else', () => assert.equal(judge({ asked: true, verify: null }).outcome, 'ask'));
test('a dead sign-in is told apart from a limit', () => {
  assert.equal(whyItStopped('OAuth token has expired').cause, 'sign-in');
  assert.equal(whyItStopped('segfault').cause, 'unknown');
});

test('words from the app\'s own tests are not mistaken for the reason a run stopped', () => {
  const log = JSON.stringify([{ type: 'user', text: 'FAIL auth token expired; usage limit' }, { type: 'result', subtype: 'error_max_turns', result: 'Reached maximum number of turns' }]);
  assert.equal(whyItStopped(log).cause, 'unknown');
});

const two = [{ number: 14, body }, { number: 15, body: '### Passes when\n\n- [x] Only' }];
const seen = (over = {}) => ({ lines: [[14, 1], [14, 2], [14, 3], [14, 4], [15, 1]].map(([s, line]) => ({ story: s, line, verdict: over[`${s}/${line}`] ?? 'met', evidence: 'e' })), problems: [] });
const whole = (verdict, over = {}) => judgeFeature({ stories: two, verdict, headBefore: 'x', headAfter: 'x', ...over });
test('a feature is finished only when every line of every story was seen', () => assert.equal(whole(seen()).outcome, 'done'));
test('small things are listed for you and do not hold a feature back, and an unclear answer counts as serious', () => {
  const problem = (must_fix, story = 10) => ({ story, what: 'W', where: 'here', why_it_matters: 'because', ...(must_fix === undefined ? {} : { must_fix }) });
  const minor = whole({ ...seen(), problems: [problem(false)] }); assert.equal(minor.outcome, 'done'); assert.equal(minor.small.length, 1);
  assert.equal(whole({ ...seen(), problems: [problem(undefined)] }).outcome, 'again'); assert.equal(whole({ ...seen(), problems: [problem(true)] }).outcome, 'again');
  const both = whole({ ...seen(), problems: [problem(false, 99), problem(true)] }); assert.equal(both.reopen.length, 1); assert.match(both.reopen[0].findings[1], /^Small: W/);
});
test('a tester that skips a line does not finish the feature', () => {
  const partial = seen(); partial.lines.pop();
  const result = whole(partial);
  assert.equal(result.outcome, 'incomplete'); assert.deepEqual(result.missing.map((m) => [m.story, m.line]), [[15, 1]]);
});
test('a failed line reopens its own story', () => assert.deepEqual(whole(seen({ '15/1': 'not_met' })).reopen.map((r) => r.number), [15]));
test('what no test can show is handed to you by name', () => assert.deepEqual(whole(seen({ '14/3': 'cannot_tell' })).byHand.map((b) => b.text), ['Three']));
test('a tester that changed the code is not believed', () => assert.equal(whole(seen(), { headAfter: 'y' }).outcome, 'stopped'));

const file = (filename, over = {}) => ({ filename, status: 'modified', changes: 1, patch: '+ok', ...over });
test('ordinary code raises nothing', () => assert.deepEqual(prFindings([file('src/a.js'), file('src/a.test.js')], config), []));
for (const [name, f, expected] of [
  ['a rule file', file('kit/config.json'), /build rules: kit\/config.json/],
  ['a rule file moved away', file('old/x.mjs', { status: 'renamed', previous_filename: 'kit/rules.mjs' }), /kit\/rules.mjs/],
  ['a deleted test', file('src/a.test.js', { status: 'removed' }), /deletes tests/],
  ['a skipped test', file('src/a.test.js', { patch: "-test('x'\n+test.skip('x'" }), /switches tests off/],
  ['a skipped JUnit test', file('app/tests/A.kt', { patch: '+  @Ignore' }), /switches tests off/],
  ['a test change too big to show', file('src/a.test.js', { patch: undefined }), /too big to check/],
]) test(`the guard sees ${name}`, () => assert.match(prFindings([f], config).join(), expected));
test('switching a skipped test back on is fine', () => assert.deepEqual(prFindings([file('a.test.js', { patch: "-test.skip('x'\n+test('x'" })], config), []));

test('the files that decide what counts as a pass are protected as shipped', () => {
  const shipped = loadConfig(); const locked = (f) => isProtected(f, shipped);
  for (const f of ['kit/rules.mjs', '.github/workflows/checks.yml', 'CLAUDE.md', 'tsconfig.json', 'apps/web/tsconfig.build.json', 'eslint.config.mjs', 'apps/web/.eslintignore', 'vitest.config.ts', 'app/lint.xml']) assert.ok(locked(f), f);
  for (const f of ['package.json', 'src/kit/a.js', 'docs/decisions.md', 'src/config.ts', 'apps/web/CLAUDE.md.ts']) assert.ok(!locked(f), f);
});
test('test files are recognised', () => {
  assert.ok(isTestFile('a.test.js', config)); assert.ok(isTestFile('src/deep/tests/x.py', config)); assert.ok(isTestFile('tests/x.py', config));
  assert.ok(!isTestFile('src/latest.js', config)); assert.ok(!isTestFile('contests/x.py', config));
});
test('Claude is not a person, even with a person\'s sign-in', () => {
  assert.ok(isPerson({ type: 'User' })); assert.ok(!isPerson({ type: 'Bot' })); assert.ok(!isPerson({ type: 'User' }, { slug: 'claude' })); assert.ok(!isPerson(undefined));
});
test('only the script\'s own notes are believed, not one that Claude writes', () => {
  const note = (id, login, value) => ({ id, user: { login }, body: `x\n\n<!-- kit-state {"testedSha":"${value}"} -->` });
  assert.deepEqual(readState([note(1, ROBOT, 'real'), note(2, 'claude[bot]', 'fake'), note(3, 'che', 'fake')]), { id: 1, testedSha: 'real' });
});
const at = (hours) => new Date(Date.UTC(2027, 0, 1, hours));
const status = (memory, hours, ...features) => buildStatus({ snapshot: { mainRed: null, features }, config, memory, now: at(hours) });
test('the Status page says so when ready work stands still, but not when there was nothing to do', () => {
  const idle = {}; status(idle, 0); status(idle, 90);
  assert.equal(status(idle, 92, feature(1)).list.length, 0);
  assert.match(status(idle, 98, feature(1)).list[0].what, /Nothing has moved for 8 hours/);
  rememberTurn(idle, { job: { kind: 'story', number: 10 }, now: at(99) }); assert.equal(status(idle, 100, feature(1)).list.length, 0);
});
test('git gets the workflow\'s key on GitHub\'s machine only, and the app\'s own code never sees it', () => {
  const ask = (env) => spawnSync(process.execPath, ['--input-type=module', '-e', `import { git } from ${JSON.stringify(new URL('../lib.mjs', import.meta.url).href)}; import { runCheck } from ${JSON.stringify(new URL('../check.mjs', import.meta.url).href)};
    const find = ['config', '--get', 'http.https://github.com/.extraheader']; console.log(JSON.stringify([git(find, { allowFail: true }).out.trim(), runCheck({ name: 'x', run: 'git ' + find.join(' ') + '; env' }).text]));`], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: '/nowhere', GIT_CONFIG_NOSYSTEM: '1', ...env } });
  const [key, app] = JSON.parse(ask({ GITHUB_ACTIONS: 'true', GH_TOKEN: 'secret-1' }).stdout);
  assert.equal(key, `AUTHORIZATION: basic ${Buffer.from('x-access-token:secret-1').toString('base64')}`); assert.doesNotMatch(app, /AUTHORIZATION|secret-1/);
  assert.equal(JSON.parse(ask({ GH_TOKEN: 'secret-1' }).stdout)[0], '', 'on your own computer git uses your own sign-in');
});
test('the Status page says plainly when main has no locks, and calls you when they disappear', () => {
  const page = (memory, locked) => buildStatus({ snapshot: { mainRed: null, features: [] }, config, memory, locked, now: at(1) });
  const trial = {}; assert.match(page(trial, false).text, /Main has no locks/); assert.equal(page(trial, false).list.length, 0);
  const real = {}; assert.doesNotMatch(page(real, true).text, /no locks/); assert.match(page(real, false).list[0].what, /locks on main are gone/); assert.equal(page(real, true).list.length, 0);
});
test('a plan limit never calls you by itself, a dead sign-in does at once, other stops after three in a row', () => {
  const stop = (memory, cause) => rememberTurn(memory, { job: { kind: 'story', number: 10 }, stopped: { cause, text: cause }, url: 'u', now: at(1) });
  const calls = (memory) => status(memory, 2, feature(1)).list.filter((n) => /keeps stopping/.test(n.what)).length;
  const limit = {}; for (let i = 0; i < 5; i += 1) stop(limit, 'limit'); assert.equal(calls(limit), 0);
  assert.equal(calls(stop({}, 'sign-in')), 1);
  const odd = {}; stop(odd, 'unknown'); stop(odd, 'unknown'); assert.equal(calls(odd), 0); stop(odd, 'unknown'); assert.equal(calls(odd), 1);
  rememberTurn(odd, { job: { kind: 'story', number: 10 }, now: at(1) }); assert.equal(calls(odd), 0);
  const mixed = {}; for (const cause of ['unknown', 'review', 'tester']) stop(mixed, cause); assert.equal(calls(mixed), 1, 'different reasons in a row count too');
});
test('a broken install leaves a note for Claude, and a good one takes it away', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kit-install-')); cpSync(fileURLToPath(new URL('..', import.meta.url)), join(dir, 'kit'), { recursive: true });
  const install = (command) => { writeFileSync(join(dir, 'kit/config.json'), JSON.stringify({ ...loadConfig(), install: command })); return spawnSync(process.execPath, ['kit/check.mjs', '--install'], { cwd: dir }).status; };
  const note = join(dir, '.kit-run/install-failed.txt');
  assert.equal(install('echo no such package && exit 4'), 1); assert.match(readFileSync(note, 'utf8'), /no such package/);
  assert.equal(install('exit 0'), 0); assert.ok(!existsSync(note)); rmSync(dir, { recursive: true, force: true });
});
