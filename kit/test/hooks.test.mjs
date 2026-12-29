import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = join(dirname(fileURLToPath(import.meta.url)), '../../.claude/hooks');
const { decide } = await import(join(HOOKS, 'guard.mjs'));
const setting = { protectedPaths: ['.claude/', '.github/', 'kit/', 'CLAUDE.md', '**/tsconfig*.json'], branch: 'claude/feature-1', unattended: true };
const bash = (command, more = {}) => decide({ tool_name: 'Bash', tool_input: { command }, cwd: '/w' }, { ...setting, ...more })?.permissionDecision ?? 'go';
const edit = (file_path, more = {}) => decide({ tool_name: 'Edit', tool_input: { file_path }, cwd: '/w' }, { ...setting, ...more })?.permissionDecision ?? 'go';

for (const command of [
  'gh pr merge 7 --squash', 'gh pr merge 7 --auto', 'gh api -X PUT repos/a/b/pulls/7/merge', 'gh pr review 7 --approve', 'gh api graphql -f query="mutation{mergePullRequest(input:{})}"',
  'git push origin main', 'git push origin HEAD:main', 'git push origin HEAD:refs/heads/main', 'cd x && git push origin claude/feature-1:main', 'git -C . push origin main',
  'git push --force origin claude/feature-1', 'git push -f', 'git push --force-with-lease', 'git push origin +claude/feature-1', 'git push origin --delete claude/feature-1', 'git push origin :claude/feature-1',
  'git commit --no-verify -m x', 'git -c core.hooksPath=/dev/null commit -m x', 'HUSKY=0 git commit -m x',
  'gh issue edit 3 --add-label approved', 'gh api repos/a/b/issues/3/labels -f "labels[]=approved"',
  'gh api -X DELETE repos/a/b/rulesets/12', 'gh api repos/a/b/rulesets --input x.json', 'gh api --method PUT repos/a/b/branches/main/protection', 'gh repo edit --visibility public', 'gh repo delete a/b --yes',
  'cat .env', 'cat ./app/.env.production', 'echo X=1 >> .env', 'rm -rf /', 'rm -rf ~', 'rm -rf .', 'rm -rf .git', 'rm -fr "$HOME"',
  'echo "{}" > kit/config.json', 'sed -i s/3/9/ kit/config.json', 'rm .github/workflows/checks.yml', 'git checkout HEAD~3 -- .claude/settings.json', 'cp /tmp/x CLAUDE.md', 'tee kit/rules.mjs < /tmp/x',
]) test(`stopped: ${command}`, () => assert.equal(bash(command), 'deny'));

for (const command of [
  'git push origin claude/feature-1', 'git push -u origin HEAD', 'git push origin HEAD:claude/feature-1', 'git push origin feature/main-menu', 'git push origin claude/maintenance',
  'gh pr create --draft --title "Sign in" --body "Merge later"', 'gh pr view 7 --json mergeable', 'gh pr checks 7', 'git merge origin/main', 'git fetch origin main && git log origin/main',
  'gh api repos/a/b/rulesets', 'gh repo view a/b', 'node kit/setup.mjs --apply', 'node kit/prove.mjs',
  'node kit/check.mjs', 'node kit/check.mjs tests > /tmp/out.txt', 'cat kit/config.json', 'cat .env.example', 'cp .env.example /tmp/x', 'rm -rf dist', 'rm -rf ./node_modules/.cache', 'grep -rn environment src',
  'gh issue comment 3 --body "The plan was approved yesterday"', 'git commit -m "Show approved listings"', 'npm run build', 'git diff kit/ > /tmp/d.txt',
]) test(`allowed: ${command}`, () => assert.equal(bash(command), 'go'));

test('on main, a bare push is stopped', () => { assert.equal(bash('git push', { branch: 'main' }), 'deny'); assert.equal(bash('git push'), 'go'); });
test('rule files: refused when nobody is there, asked when you are', () => {
  assert.equal(edit('/w/kit/config.json'), 'deny'); assert.equal(edit('/w/CLAUDE.md'), 'deny'); assert.equal(edit('/w/src/kit/a.js'), 'go'); assert.equal(edit('/w/src/app.js'), 'go');
  assert.equal(edit('/w/apps/web/tsconfig.json'), 'deny'); assert.equal(bash('rm -r kit'), 'deny');
  assert.equal(edit('/w/kit/config.json', { unattended: false }), 'ask'); assert.equal(bash('rm kit/x', { unattended: false }), 'ask');
});
test('.env files are never written, examples are fine', () => { assert.equal(edit('/w/.env'), 'deny'); assert.equal(edit('/w/app/.env.local'), 'deny'); assert.equal(edit('/w/.env.example'), 'go'); });
test('connected tools that merge, approve or write to main are stopped', () => {
  const tool = (tool_name, tool_input = {}) => decide({ tool_name, tool_input }, setting)?.permissionDecision ?? 'go';
  assert.equal(tool('mcp__github__merge_pull_request'), 'deny'); assert.equal(tool('mcp__github__push_files', { branch: 'main' }), 'deny');
  assert.equal(tool('mcp__github__issue_write', { labels: ['story', 'approved'] }), 'deny'); assert.equal(tool('mcp__github__pull_request_review_write', { event: 'APPROVE' }), 'deny');
  assert.equal(tool('mcp__github__issue_write', { labels: ['story'], body: 'The owner approved it' }), 'go'); assert.equal(tool('mcp__github__pull_request_review_write', { event: 'COMMENT' }), 'go');
  assert.equal(tool('mcp__github__push_files', { branch: 'claude/feature-1' }), 'go'); assert.equal(tool('mcp__github__get_file_contents', { branch: 'main' }), 'go');
});

function repo(run) {
  const root = mkdtempSync(join(tmpdir(), 'kit-hook-'));
  const sh = (command) => { const r = spawnSync('sh', ['-c', command], { cwd: root, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  mkdirSync(join(root, 'kit')); cpSync(join(HOOKS, '../../kit/check.mjs'), join(root, 'kit/check.mjs')); cpSync(join(HOOKS, '../../kit/lib.mjs'), join(root, 'kit/lib.mjs'));
  const limits = { turnsPerRun: 1, triesPerStory: 3, featuresWaitingForYou: 2, storiesPerFeature: 12, passLinesPerStory: 7, quietHours: 7 };
  writeFileSync(join(root, 'kit/config.json'), JSON.stringify({ checks: [{ name: 'tests', run: 'test ! -f broken' }], protected: ['kit/'], limits }));
  writeFileSync(join(root, '.gitignore'), '.kit-run/\n');
  sh('git init -q -b main . && git add -A && git -c user.name=t -c user.email=t@t commit -q -m a && git update-ref refs/remotes/origin/main HEAD');
  const stop = (active = false) => spawnSync(process.execPath, [join(HOOKS, 'check-before-stop.mjs')], { cwd: root, encoding: 'utf8', input: JSON.stringify({ session_id: 's', stop_hook_active: active, cwd: root }), env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
  try { run({ root, stop, sh }); } finally { rmSync(root, { recursive: true, force: true }); }
}
test('stopping is free when no code changed', () => repo(({ stop }) => assert.equal(stop().status, 0)));
test('red checks send Claude back three times, then let it stop', () => repo(({ root, stop }) => {
  writeFileSync(join(root, 'broken'), 'x');
  const first = stop(); assert.equal(first.status, 2); assert.match(first.stderr, /1 of 3[\s\S]*FAIL {2}tests/);
  assert.equal(stop(true).status, 2); assert.equal(stop(true).status, 2); assert.equal(stop(true).status, 0);
}));
test('green checks let it stop, and a later break is noticed', () => repo(({ root, stop, sh }) => {
  writeFileSync(join(root, 'new.js'), 'x'); assert.equal(stop().status, 0);
  sh('touch broken'); assert.equal(stop().status, 2);
}));
test('committed work counts as changed too', () => repo(({ stop, sh }) => {
  sh('touch broken && git add -A && git -c user.name=t -c user.email=t@t commit -q -m b'); assert.equal(stop().status, 2);
}));
test('the guard answers in the form Claude Code expects', () => repo(({ root }) => {
  const ask = (command) => spawnSync(process.execPath, [join(HOOKS, 'guard.mjs')], { cwd: root, encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: root }), env: { ...process.env, CLAUDE_PROJECT_DIR: root, GITHUB_ACTIONS: 'true' } });
  const answer = JSON.parse(ask('git push origin main').stdout);
  assert.equal(answer.hookSpecificOutput.hookEventName, 'PreToolUse'); assert.equal(answer.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(ask('git status').stdout, ''); assert.equal(ask('git status').status, 0);
}));
test('a guard that crashes does not wave the command through', () => {
  const broken = spawnSync(process.execPath, [join(HOOKS, 'guard.mjs')], { encoding: 'utf8', input: 'not json', env: { ...process.env, CLAUDE_PROJECT_DIR: '/nowhere' } });
  assert.notEqual(broken.status, 0); // settings.json says onFailure: block
});
