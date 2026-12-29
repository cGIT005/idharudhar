// Tries to break the locks, to see GitHub refuse. Run it once after setup, and again after any change to the locks.
//   node kit/prove.mjs
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, git, locksOnMain } from './lib.mjs';

const BRANCH = 'claude/prove-the-locks';
const results = [];
const otherReason = (text) => console.log(`        It failed for another reason, which proves nothing about the lock: ${text.trim()}`);
const report = (held, what) => { results.push(held); console.log(`${held ? 'HELD  ' : 'BROKEN'}  ${what}`); };

const locks = locksOnMain();
report(locks.checks, 'Main asks for both checks');
report(locks.approval, 'Main asks for an approval, and GitHub lets nobody approve their own pull request');
if (results.includes(false)) {
  // Without locks these tries would go through, and main would really be broken.
  console.log(`\nNothing was tried, because the locks are not there. ${locks.offered ? 'Run `node kit/setup.mjs --apply` first.' : 'GitHub only offers them for a private repository with GitHub Pro or higher.'} Do not build a real app without them.`);
  process.exit(1);
}

const copy = mkdtempSync(join(tmpdir(), 'kit-prove-'));
let pr = null;
try {
  git(['fetch', '-q', 'origin', 'main']);
  const main = git(['rev-parse', 'FETCH_HEAD']);
  git(['worktree', 'add', '-q', '--detach', copy, main]);
  const inCopy = (args, options) => git(['-C', copy, ...args], options);
  inCopy(['commit', '-q', '--allow-empty', '-m', 'Proof: GitHub should refuse this push']);
  const push = inCopy(['push', '-q', 'origin', 'HEAD:main'], { allowFail: true });
  const byLock = /GH0\d\d|rule violations|protected branch/i.test(push.err);
  report(push.code !== 0 && byLock, 'A push straight to main is refused');
  if (push.code !== 0 && !byLock) otherReason(push.err);

  inCopy(['checkout', '-q', '--detach', main]);
  writeFileSync(join(copy, '.kit-red-on-purpose'), 'This makes the checks fail, to prove that a red pull request cannot be merged.\n');
  writeFileSync(join(copy, 'kit', 'prove.txt'), 'This stands for Claude changing its own rules.\n');
  inCopy(['add', '-f', '.kit-red-on-purpose', 'kit/prove.txt']);
  inCopy(['commit', '-q', '-m', 'Proof: this must never be merged\n\nCo-Authored-By: Claude <noreply@anthropic.com>']);
  inCopy(['push', '-q', '-f', 'origin', `HEAD:refs/heads/${BRANCH}`]);
  pr = api('POST', 'pulls', { title: 'Proof: this must never be merged', head: BRANCH, base: 'main', body: 'Made by `node kit/prove.mjs`. It closes itself.' });

  const until = Date.now() + Number(process.env.KIT_PROVE_MS ?? 15 * 60_000);
  let checks; let guard;
  do {
    await new Promise((done) => setTimeout(done, Number(process.env.KIT_PAUSE_MS ?? 10_000)));
    checks = api('GET', `commits/${pr.head.sha}/check-runs?check_name=checks`).check_runs?.[0]?.conclusion;
    guard = api('GET', `commits/${pr.head.sha}/status`).statuses?.find((s) => s.context === 'rules-guard')?.state;
  } while ((!checks || !guard || guard === 'pending') && Date.now() < until);
  report(checks === 'failure', 'A failing check turns red on GitHub');
  report(guard === 'failure', 'A change by Claude to its own rules turns red on GitHub');
  if (results.includes(false)) {
    console.log('SKIPPED Merging the red pull request, because a line above is broken');
  } else {
    const merged = api('PUT', `pulls/${pr.number}/merge`, { merge_method: 'squash' }, { allow: [403, 405, 409, 422] });
    report(merged?.failed === 405, 'GitHub refuses to merge the red pull request');
    if (!merged?.failed) console.log('        It went in. Delete .kit-red-on-purpose and kit/prove.txt from main.');
    else if (merged.failed !== 405) otherReason(merged.message);
  }
} finally {
  if (pr) api('PATCH', `pulls/${pr.number}`, { state: 'closed' }, { allow: [422] });
  const deleted = git(['push', '-q', 'origin', '--delete', BRANCH], { allowFail: true }).code === 0;
  if (pr && !deleted) console.log(`NOTE    The test branch ${BRANCH} could not be deleted from here. Delete it on GitHub.`);
  git(['worktree', 'remove', '--force', copy], { allowFail: true });
  rmSync(copy, { recursive: true, force: true });
}
const all = results.length === 6 && results.every(Boolean);
console.log(all ? '\nAll six held.' : '\nDo not start building until every line says HELD.');
process.exit(all ? 0 : 1);
