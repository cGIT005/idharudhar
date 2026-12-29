// Runs when Claude wants to stop. If it changed code and the checks fail, it is sent back to fix them, up to three times.
// After that it may stop: the clean-copy check and GitHub still refuse the work.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const input = JSON.parse(readFileSync(0, 'utf8'));
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout ?? '';
const memoryFile = join(root, '.kit-run', 'stop-hook.json');
const memory = existsSync(memoryFile) ? JSON.parse(readFileSync(memoryFile, 'utf8')) : {};
const remember = (more) => { mkdirSync(join(root, '.kit-run'), { recursive: true }); writeFileSync(memoryFile, JSON.stringify({ ...memory, ...more })); };

const config = JSON.parse(readFileSync(join(root, 'kit/config.json'), 'utf8'));
const code = git('status', '--porcelain', '--untracked-files=all') + git('diff', 'HEAD');
const base = git('merge-base', 'HEAD', 'origin/main').trim();
const changed = code.trim() || (base && git('diff', '--name-only', base, 'HEAD').trim());
const state = createHash('sha256').update(git('rev-parse', 'HEAD') + code).digest('hex');
if (config.checks.length === 0 || !changed || memory.green === state) process.exit(0);

const tries = memory.session === input.session_id ? memory.tries ?? 0 : 0;
if (input.stop_hook_active && tries >= 3) process.exit(0);

const result = spawnSync(process.execPath, [join(root, 'kit/check.mjs')], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
if (result.status === 0) { remember({ green: state, session: input.session_id, tries: 0 }); process.exit(0); }
remember({ session: input.session_id, tries: tries + 1 });
process.stderr.write(`The checks fail, so this is not done (${tries + 1} of 3). Fix the cause. Do not weaken a test.\n\n${result.stdout.slice(-6000)}`);
process.exit(2);
