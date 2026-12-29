// After Claude stops: take what was pushed, on a clean copy, and see if it holds up.
// Runs from a copy of main, so the branch can't change how it is judged.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git, isProtected, loadConfig, output, readRun, saveRun } from './lib.mjs';
import { runAll, runCheck } from './check.mjs';

const config = loadConfig();
const job = readRun('job.json');
git(['fetch', '-q', 'origin']);
const pushed = git(['rev-parse', '--verify', '-q', `origin/${job.branch}`], { allowFail: true });
const head = pushed.code === 0 ? pushed.out.trim() : null;
const result = { head, hasWork: false, touchedRules: [], checks: [], behind: false };

if (head) {
  result.hasWork = job.kind === 'story' ? head !== job.baseSha : head !== git(['rev-parse', 'origin/main']);
  result.behind = git(['merge-base', '--is-ancestor', 'origin/main', head], { allowFail: true }).code !== 0;
  result.touchedRules = git(['diff', '--name-only', '--no-renames', `origin/main...${head}`]).split('\n').filter((f) => f && isProtected(f, config));

  const copy = mkdtempSync(join(tmpdir(), 'kit-clean-'));
  git(['clone', '-q', '--no-hardlinks', '.', copy]);
  git(['-C', copy, 'fetch', '-q', process.cwd(), head]);
  git(['-C', copy, 'checkout', '-q', '--detach', head]);
  const install = config.install ? runCheck({ name: 'install', run: config.install }, copy) : { ok: true };
  result.checks = install.ok ? runAll(config, copy) : [install];
  rmSync(copy, { recursive: true, force: true });

  // If main was merged in along the way, show only the branch's own commits, not everyone else's work.
  const range = `${job.baseSha}..${head}`;
  const merged = git(['rev-list', '--count', '--merges', range]) !== '0';
  const leaveOut = ['--', '.', ':(exclude)*.lock', ':(exclude)*package-lock.json'];
  saveRun('diff.txt', merged ? git(['log', '-p', '-U15', '--reverse', '--no-merges', '--first-parent', range, ...leaveOut]) : git(['diff', '-U15', range, ...leaveOut]));
  saveRun('checks.txt', result.checks.map((c) => `${c.ok ? 'PASS' : 'FAIL'} ${c.name} (${c.seconds}s)\n${c.tail}`).join('\n\n'));
}
result.checks = result.checks.map(({ text, ...rest }) => rest);
result.ok = result.hasWork && result.touchedRules.length === 0 && result.checks.length > 0 && result.checks.every((c) => c.ok);
saveRun('verify.json', result);
output({ ok: String(result.ok), result });
console.log(result.checks.map((c) => `${c.ok ? 'PASS' : 'FAIL'} ${c.name} (${c.seconds}s)`).join('\n') || 'Nothing was pushed.');
if (result.touchedRules.length) console.log(`Changed the build rules: ${result.touchedRules.join(', ')}`);
