// Runs before Claude uses a tool. Stops the few actions that must never happen by accident.
// This is the first lock, not the only one: GitHub's own rules on main are the ones that hold if a command slips past.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isProtected } from '../../kit/lib.mjs';

const MAIN = '(?:main|master)';
const RULES = [
  [/\bgh\s+pr\s+(merge|review\b.*--approve)|\/pulls\/\d+\/(merge|reviews)\b|\/merges\b|mergePullRequest|enablePullRequestAutoMerge/i, 'Merging and approving are for the owner. Leave the pull request open and stop there.'],
  [new RegExp(`\\bgit\\b[^|;&]*\\bpush\\b[^|;&]*[\\s:/+]${MAIN}(?=[\\s'"]|$)`), 'Never push to main. Push the feature branch.'],
  [/\bgit\b[^|;&]*\bpush\b[^|;&]*(\s--force(-with-lease)?\b|\s-[a-z]*f\b|\s\+\S)/, 'No forced pushes. If the branch moved, merge it in.'],
  [/\bgit\b[^|;&]*\bpush\b[^|;&]*(\s--delete\b|\s-d\b|\s:\S)/, 'Do not delete branches on GitHub.'],
  [/--no-verify\b|\bcore\.hooksPath\b|\bHUSKY=0\b/, 'Do not skip the checks. Fix what they found.'],
  [/\bapproved\b[^|;&]*\blabels?\b|\blabels?\b[^|;&]*\bapproved\b/i, 'Only the owner approves a plan. Ask them to add the label on GitHub.'],
  [/\bgh\s+api\b(?=[^|;&]*(\s-X\s*(POST|PUT|PATCH|DELETE)|\s--method[\s=](POST|PUT|PATCH|DELETE)|\s-[fF]\b|\s--(raw-)?field\b|\s--input\b))[^|;&]*(\/rulesets|\/protection)\b|\bgh\s+(repo\s+(delete|edit|archive|rename)|ruleset\s+(?!list|view|check))\b/i, 'The locks and the repository settings are for the owner. Only `node kit/setup.mjs`, run with the owner present, touches them.'],
  [/(^|[\s'"=/])\.env(\.(?!example|sample|template)\w+)?(?=[\s'";|&)]|$)/, 'Do not read or write .env files. Ask the owner to set secrets.'],
  [/\brm\s+-[a-z]*[rf][a-z]*\s+(-\S+\s+)*(["']?)(\/|~|\.|\.git|\$HOME|\.\.)\/?\2(?=\s|$)/, 'Too much would be deleted. Name the exact folder.'],
];
const WRITES = /(>{1,2}|\btee\b|\bsed\s+(-\S+\s+)*-i|\brm\b|\bmv\b|\bcp\b|\btruncate\b|\bgit\s+(checkout|restore|rm)\b)/;

export function decide(input, { protectedPaths = [], branch = '', unattended = false } = {}) {
  const { tool_name: tool = '', tool_input: args = {} } = input;
  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const own = (path) => isProtected(path, { protected: protectedPaths });

  if (/^mcp__/.test(tool)) {
    if (/merge|approve/i.test(tool) || args.event === 'APPROVE' || [args.labels, args.label].flat().includes('approved')) return no('Merging and approving are for the owner.');
    if (/(create|update|push|delete).*(file|branch|ref)/i.test(tool) && /^(main|master)$/.test(args.branch ?? '')) return no('Never write to main. Use the feature branch.');
    return null;
  }
  if (/^(Edit|Write|NotebookEdit)$/.test(tool)) {
    const path = relative(root, args.file_path ?? args.notebook_path ?? '').replaceAll('\\', '/');
    if (/(^|\/)\.env(\.(?!example|sample|template)\w+)?$/.test(path)) return no('Do not write .env files. Ask the owner to set secrets.');
    if (own(path)) return unattended ? no(`${path} holds the rules for this work, so only the owner changes it. If a rule is wrong, say so in your report.`) : ask(`${path} is one of the rules Claude works under. Allow this change?`);
    return null;
  }
  const command = String(args.command ?? '');
  for (const [pattern, reason] of RULES) if (pattern.test(command)) return no(reason);
  if (/^(main|master)$/.test(branch) && /\bgit\b[^|;&]*\bpush\b/.test(command) && !/refs\/heads\/|HEAD:|claude\//.test(command)) return no('You are on main. Make a branch first.');
  const words = command.split(/[\s'"=]+/).map((w) => w.replace(/^\.\//, ''));
  if (WRITES.test(command) && words.some((w, i) => own(w) && (/>{1,2}$/.test(words[i - 1] ?? '') || !/>/.test(command)))) {
    return unattended ? no('That would change the rules for this work. Only the owner does that.') : ask('This changes the rules Claude works under. Allow it?');
  }
  return null;
}
const no = (reason) => ({ permissionDecision: 'deny', permissionDecisionReason: reason });
const ask = (reason) => ({ permissionDecision: 'ask', permissionDecisionReason: reason });

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const { protected: protectedPaths } = JSON.parse(readFileSync(join(root, 'kit/config.json'), 'utf8'));
  const branch = spawnSync('git', ['branch', '--show-current'], { cwd: input.cwd || root, encoding: 'utf8' }).stdout?.trim() ?? '';
  const unattended = process.env.GITHUB_ACTIONS === 'true' || process.env.CLAUDE_CODE_REMOTE === 'true';
  const decision = decide(input, { protectedPaths, branch, unattended });
  if (decision) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...decision } }));
}
