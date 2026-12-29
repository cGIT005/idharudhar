import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..');
const base = mkdtempSync(join(tmpdir(), 'kit-setup-'));
const work = join(base, 'work'); const origin = join(base, 'origin'); const dbFile = join(base, 'db.json');
const { NODE_TEST_CONTEXT, ...outside } = process.env;
const env = { ...outside, GITHUB_REPOSITORY: 'che/app', KIT_GH: JSON.stringify([process.execPath, join(KIT, 'test/fake-gh.mjs')]), FAKE_GH: dbFile, FAKE_AS: 'che', FAKE_ORIGIN: origin, KIT_PAUSE_MS: '0', KIT_PROVE_MS: '0', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const sh = (command, cwd = work) => { const r = spawnSync('sh', ['-c', command], { cwd, encoding: 'utf8', env }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
const run = (script, ...args) => { const r = spawnSync(process.execPath, [join(work, 'kit', script), ...args], { cwd: work, encoding: 'utf8', env }); return { code: r.status, text: r.stdout + r.stderr }; };
const db = () => JSON.parse(readFileSync(dbFile, 'utf8'));
const change = (edit) => { const data = db(); edit(data); writeFileSync(dbFile, JSON.stringify(data)); };

beforeEach(() => {
  rmSync(work, { recursive: true, force: true }); rmSync(origin, { recursive: true, force: true }); mkdirSync(work);
  sh(`git init -q --bare -b main "${origin}" && git init -q -b main "${work}"`, base);
  cpSync(KIT, join(work, 'kit'), { recursive: true });
  const config = JSON.parse(readFileSync(join(KIT, 'config.json'), 'utf8')); config.checks = [{ name: 'tests', run: 'true' }]; writeFileSync(join(work, 'kit/config.json'), JSON.stringify(config));
  sh(`git add -A && git commit -q -m a && git remote add origin "${origin}" && git push -q -u origin main`);
  writeFileSync(dbFile, JSON.stringify({ owner: 'che', clock: Date.now(), last: 0, repo: { default_branch: 'main', private: true, permissions: { admin: true } }, issues: [], pulls: [], comments: [], events: [], children: {}, blocked: {}, secrets: ['CLAUDE_CODE_OAUTH_TOKEN'], checkRuns: { main: [{ conclusion: 'success', app: { id: 777 } }] }, actors: { che: { login: 'che', type: 'User' }, claude: { login: 'claude[bot]', type: 'Bot' } } }));
});
after(() => rmSync(base, { recursive: true, force: true }));
const refuseMain = (words = 'error: GH013: Repository rule violations found for refs/heads/main.', more = '') => { writeFileSync(join(origin, 'hooks/update'), `#!/bin/sh\n[ "$1" = refs/heads/main ] && echo "${words}" >&2 && exit 1\n${more}\nexit 0\n`, { mode: 0o755 }); };

test('setup changes nothing until told to, then makes labels and both locks, and is safe to repeat', () => {
  const first = run('setup.mjs'); assert.equal(first.code, 1); assert.match(first.text, /MISSING {2}The labels exist/); assert.equal(db().rulesets, undefined);
  const applied = run('setup.mjs', '--apply'); assert.equal(applied.code, 0, applied.text); assert.equal(db().rulesets.length, 2); assert.equal(db().labels.length, 6);
  assert.equal(run('setup.mjs', '--apply').code, 0); assert.equal(db().rulesets.length, 2);
  const [tests, ok] = db().rulesets;
  assert.deepEqual(tests.bypass_actors, [], 'nobody goes around the checks'); assert.deepEqual(ok.bypass_actors, [{ actor_id: 501, actor_type: 'User', bypass_mode: 'pull_request' }]);
  assert.equal(tests.rules.at(-1).parameters.required_status_checks[0].integration_id, 777, 'only GitHub Actions can report the check');
});
test('on a free plan it says what is missing instead of going on without locks', () => {
  change((d) => { d.freePlan = true; }); const r = run('setup.mjs', '--apply'); assert.equal(r.code, 1); assert.match(r.text, /private repository on a paid plan/);
});
test('in a public repository the guard is allowed to start, once, and only the guard', () => {
  run('setup.mjs', '--apply'); assert.equal(db().policies, undefined, 'a private one needs nothing');
  change((d) => { d.repo.private = false; }); assert.match(run('setup.mjs').text, /MISSING {2}The guard on the rules may start/); assert.equal(db().policies, undefined);
  assert.equal(run('setup.mjs', '--apply').code, 0); assert.equal(run('setup.mjs', '--apply').code, 0); assert.equal(db().policies.length, 1);
  assert.deepEqual(db().policies[0].conditions.workflow_path.include, ['.github/workflows/rules-guard.yml']); assert.deepEqual(db().policies[0].rules[0].parameters.allowed_events, ['pull_request_target']);
});
test('a missing sign-in is reported, and so is not being allowed to look', () => {
  change((d) => { d.secrets = []; }); assert.match(run('setup.mjs').text, /MISSING {2}The Claude sign-in/);
  change((d) => { d.secrets = null; }); const r = run('setup.mjs'); assert.match(r.text, /NOTE {5}I can't see from here/); assert.doesNotMatch(r.text, /MISSING {2}The Claude sign-in/);
});
test('a missing tool gets a plain message instead of a stack trace', () => {
  const without = (extra) => spawnSync(process.execPath, [join(work, 'kit/setup.mjs')], { cwd: work, encoding: 'utf8', env: { ...env, KIT_GH: '', PATH: base, ...extra } });
  const gh = without({}); assert.equal(gh.status, 2); assert.match(gh.stderr, /"gh" is not installed/); assert.doesNotMatch(gh.stderr, /ENOENT|at run/);
  const git = without({ GITHUB_REPOSITORY: '' }); assert.equal(git.status, 2); assert.match(git.stderr, /use the Git Bash window/);
});
test('locks are not made before the checks were green once', () => {
  change((d) => { d.checkRuns = {}; }); const r = run('setup.mjs', '--apply'); assert.equal(r.code, 1); assert.equal(db().rulesets, undefined); assert.match(r.text, /Get the checks green on main first/);
});
test('the proof says HELD six times when GitHub refuses, also in a clone that does not track main', () => {
  run('setup.mjs', '--apply'); refuseMain(); sh('git config --unset remote.origin.fetch && git update-ref -d refs/remotes/origin/main'); const r = run('prove.mjs'); assert.equal(r.code, 0, r.text); assert.equal(r.text.match(/^HELD/gm).length, 6);
  assert.equal(db().pulls[0].state, 'closed'); assert.equal(sh(`git --git-dir "${origin}" branch --list 'claude/*'`).trim(), '');
});
test('without the locks the proof tries nothing, so main stays as it is', () => {
  const before = sh('git rev-parse origin/main'); const untouched = () => { assert.equal(sh(`git --git-dir "${origin}" rev-parse main`), before); assert.deepEqual(db().pulls, []); };
  const none = run('prove.mjs'); assert.equal(none.code, 1); assert.equal(none.text.match(/^BROKEN/gm).length, 2); assert.match(none.text, /setup\.mjs --apply` first/); untouched();
  change((d) => { d.freePlan = true; }); const free = run('prove.mjs'); assert.equal(free.code, 1); assert.match(free.text, /only offers them for a private repository with GitHub Pro/); untouched();
  change((d) => { d.freePlan = false; }); run('setup.mjs', '--apply'); change((d) => { d.rulesets.pop(); }); assert.equal(run('prove.mjs').code, 1, 'one lock of two is not enough'); untouched();
});
test('a push or a merge that fails for another reason proves nothing', () => {
  run('setup.mjs', '--apply'); refuseMain('fatal: Authentication failed'); const push = run('prove.mjs'); assert.equal(push.code, 1); assert.match(push.text, /BROKEN {2}A push straight to main[^]*another reason[^]*Authentication failed/);
  refuseMain(undefined, 'case "$3" in *[!0]*) ;; *) exit 1 ;; esac'); change((d) => { d.mergeSays = [403, 'Write access is not permitted']; }); const merge = run('prove.mjs'); assert.equal(merge.code, 1); assert.match(merge.text, /BROKEN {2}GitHub refuses to merge[^]*another reason[^]*Write access/);
  assert.match(merge.text, /test branch claude\/prove-the-locks could not be deleted/); assert.doesNotMatch(push.text, /could not be deleted/);
});
test('if GitHub lets a push to main through after all, the proof says so and does not try the merge', () => {
  run('setup.mjs', '--apply'); const r = run('prove.mjs'); assert.equal(r.code, 1); assert.match(r.text, /BROKEN {2}A push straight to main/); assert.match(r.text, /SKIPPED Merging/); assert.match(r.text, /Do not start building/);
  assert.ok(!db().log.some((l) => l.startsWith('PUT'))); assert.equal(db().pulls[0].state, 'closed');
});
test('the pull request guard judges Claude\'s work and leaves yours alone', () => {
  const pr = (user, commits, files) => { change((d) => { d.pulls = [{ number: 5, state: 'open', user, commits, files, labels: [], head: { sha: 'abc1' } }]; d.statuses = []; }); env.PR = '5'; assert.equal(run('guard-pr.mjs').code, 0); return db().statuses[0]; };
  const rule = [{ filename: 'kit/config.json', status: 'modified', changes: 1, patch: '+x' }]; const plain = { commit: { message: 'x', author: { email: 'a@b' }, committer: { email: 'a@b' } }, author: { type: 'User' } };
  const helped = { ...plain, commit: { ...plain.commit, message: 'x\n\nCo-Authored-By: Claude <noreply@anthropic.com>' } };
  assert.equal(pr({ type: 'Bot' }, [plain], rule).state, 'failure'); assert.equal(pr({ type: 'User' }, [helped], rule).state, 'failure');
  assert.equal(pr({ type: 'User' }, [plain], rule).state, 'success'); assert.equal(pr({ type: 'Bot' }, [plain], [{ filename: 'src/a.js', status: 'added', changes: 1, patch: '+x' }]).state, 'success');
});
