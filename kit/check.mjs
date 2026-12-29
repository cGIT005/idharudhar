// Runs the project's checks. The commands come from kit/config.json next to this script.
//   node kit/check.mjs              all checks
//   node kit/check.mjs tests        one check
//   node kit/check.mjs --install    get the machine ready
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { RUN_DIR, loadConfig, saveRun } from './lib.mjs';

const MINUTES = 60_000;

// The app's own code runs here, so it gets none of the keys that the workflow works with.
const withoutKeys = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(GH_TOKEN|GITHUB_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|KIT_\w+|GITHUB_OUTPUT|GITHUB_ENV)$/.test(name)));

export function runCheck({ name, run }, cwd = process.cwd()) {
  const started = Date.now();
  const result = spawnSync(run, { cwd, shell: true, encoding: 'utf8', timeout: 15 * MINUTES, maxBuffer: 64 * 1024 * 1024, env: { ...withoutKeys(), CI: 'true' } });
  const text = `${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? `\n${result.error.message}` : ''}`.trim();
  return { name, ok: result.status === 0, seconds: Math.round((Date.now() - started) / 1000), tail: text.split('\n').slice(-40).join('\n').slice(-4000), text };
}

export function runAll(config, cwd = process.cwd(), only = null) {
  // No checks means nothing was proven, so it must never count as a pass.
  if (config.checks.length === 0) return [{ name: 'setup', ok: false, seconds: 0, tail: 'No checks are set up in kit/config.json.', text: '' }];
  const wanted = only ? config.checks.filter((c) => c.name === only) : config.checks;
  if (wanted.length === 0) return [{ name: only, ok: false, seconds: 0, tail: `There is no check called "${only}".`, text: '' }];
  const results = wanted.map((check) => runCheck(check, cwd));
  // The setup proof turns the checks red on purpose with this file, to see GitHub refuse the merge.
  if (existsSync(`${cwd}/.kit-red-on-purpose`)) results.push({ name: 'red on purpose', ok: false, seconds: 0, tail: 'The file .kit-red-on-purpose is here.', text: '' });
  return results;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const config = loadConfig();
  const arg = process.argv[2];
  if (arg === '--install') {
    if (!config.install) { console.log('Nothing to install.'); process.exit(0); }
    const done = runCheck({ name: 'install', run: config.install });
    console.log(done.text);
    // If the branch itself broke the install, Claude has to see it, or nobody would ever repair it.
    if (done.ok) rmSync(`${RUN_DIR}/install-failed.txt`, { force: true });
    else saveRun('install-failed.txt', done.tail);
    process.exit(done.ok ? 0 : 1);
  }
  const results = runAll(config, process.cwd(), arg);
  for (const r of results) {
    if (!r.ok) console.log(`\n--- ${r.name} ---\n${r.tail}\n`);
  }
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  (${r.seconds}s)`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
