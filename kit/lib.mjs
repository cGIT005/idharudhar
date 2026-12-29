// Shared helpers: settings, GitHub calls, and reading the stories.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const LABEL = {
  feature: 'feature',
  story: 'story',
  approved: 'approved',
  building: 'building',
  needsYou: 'needs-you',
  status: 'status',
};
export const ROBOT = 'github-actions[bot]';
export const RUN_DIR = '.kit-run';

// ---------- settings ----------

export function loadConfig(path = join(HERE, 'config.json')) {
  const config = JSON.parse(readFileSync(path, 'utf8'));
  const problems = [];
  if (!Array.isArray(config.checks)) problems.push('"checks" must be a list');
  for (const check of config.checks ?? []) {
    if (!check.name || !check.run) problems.push('every check needs a "name" and a "run" command');
  }
  if (!Array.isArray(config.protected) || config.protected.length === 0) {
    problems.push('"protected" must list the files Claude may not change');
  }
  config.model ??= 'opus';
  if (!/^[\w.[\]-]+$/.test(config.model)) problems.push('"model" must name a Claude model, like "opus"');
  const limits = config.limits ?? {};
  for (const name of ['turnsPerRun', 'triesPerStory', 'featuresWaitingForYou', 'storiesPerFeature', 'passLinesPerStory', 'quietHours']) {
    if (!Number.isInteger(limits[name]) || limits[name] < 1) problems.push(`limits.${name} must be a whole number, 1 or more`);
  }
  if (problems.length) throw new Error(`kit/config.json: ${problems.join('; ')}`);
  return config;
}

const globToRegExp = (glob) =>
  new RegExp(
    `^${glob
      .split('**/').map((part) => part
        .split('/**').map((piece) => piece
          .split('*').map((bit) => bit.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*'))
        .join('/.*'))
      .join('(?:.*/)?')}$`,
  );

// An entry is a folder ("kit/"), a file ("CLAUDE.md") or a pattern ("**/tsconfig*.json").
export const isProtected = (file, config) =>
  config.protected.some((entry) => (entry.endsWith('/') ? file.startsWith(entry) || `${file}/` === entry : entry.includes('*') ? globToRegExp(entry).test(file) : file === entry));

export const isTestFile = (file, config) => (config.testFiles ?? []).some((glob) => globToRegExp(glob).test(file));

// ---------- running commands ----------

const MISSING_TOOL = {
  gh: 'GitHub\'s command line tool "gh" is not installed here. Get it from https://cli.github.com, open a new window, sign in with "gh auth login" (in Git Bash: "winpty gh auth login"), and run this again.',
  git: 'Git was not found in this window. On Windows, use the Git Bash window, or get Git from https://git-scm.com.',
};

export function run(command, args = [], options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.error?.code === 'ENOENT' && MISSING_TOOL[command]) { console.error(`\n${MISSING_TOOL[command]}`); process.exit(2); }
  if (result.error) throw result.error;
  return { code: result.status ?? 1, out: result.stdout ?? '', err: result.stderr ?? '' };
}

// On GitHub's machine these scripts give git the workflow's own key, for one command at a time. It is never saved in the
// repository's settings, where it would also be used for Claude's pushes, or be found by the app's own code.
const withKey = () => {
  if (process.env.GITHUB_ACTIONS !== 'true' || !process.env.GH_TOKEN) return process.env;
  const basic = Buffer.from(`x-access-token:${process.env.GH_TOKEN}`).toString('base64');
  return { ...process.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}` };
};

export function git(args, options = {}) {
  const result = run('git', args, { env: withKey(), ...options });
  if (result.code !== 0 && !options.allowFail) {
    throw new Error(`git ${args.join(' ')} failed: ${(result.err || result.out).trim()}`);
  }
  return options.allowFail ? result : result.out.trim();
}

// ---------- GitHub ----------
// Uses `gh api` (REST) only. Claude's own cloud sessions refuse the GraphQL calls behind `gh issue` and `gh pr`.

const GH = process.env.KIT_GH ? JSON.parse(process.env.KIT_GH) : ['gh'];

export function repoName() {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  const url = git(['remote', 'get-url', 'origin']);
  const match = url.match(/[/:]([^/:]+\/[^/]+?)(?:\.git)?\/?$/);
  if (!match) throw new Error(`Can't tell the GitHub repository from "${url}"`);
  return match[1];
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function api(method, path, body, { allow = [], version = '' } = {}) {
  const full = path.startsWith('/') ? path.slice(1) : `repos/${repoName()}/${path}`;
  const args = [...GH.slice(1), 'api', '-X', method, full, '-H', 'Accept: application/vnd.github+json', ...(version ? ['-H', `X-GitHub-Api-Version: ${version}`] : [])];
  if (body !== undefined) args.push('--input', '-');
  for (let attempt = 1; ; attempt += 1) {
    const result = run(GH[0], args, { input: body === undefined ? undefined : JSON.stringify(body) });
    if (result.code === 0) return result.out.trim() ? JSON.parse(result.out) : null;
    const status = Number((result.err.match(/HTTP (\d{3})/) ?? [])[1] ?? 0);
    if (allow.includes(status)) return { failed: status, message: result.err.trim() };
    const worthRetrying = status >= 500 || /secondary rate limit/i.test(result.err);
    if (!worthRetrying || attempt === 4) {
      throw Object.assign(new Error(`GitHub said no to ${method} ${full}: ${result.err.trim()}`), { status });
    }
    pause(Number(process.env.KIT_RETRY_MS ?? 5000) * attempt);
  }
}

export function apiAll(path) {
  const all = [];
  for (let page = 1; ; page += 1) {
    const batch = api('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) return all;
  }
}

// What GitHub itself asks for before something reaches main. A private repository on a free plan gets no locks.
export function locksOnMain() {
  const found = api('GET', 'rules/branches/main?per_page=100', undefined, { allow: [403, 404] });
  const rules = found.failed ? [] : found;
  const checks = rules.filter((r) => r.type === 'required_status_checks').flatMap((r) => r.parameters.required_status_checks.map((c) => c.context));
  return {
    offered: !found.failed,
    checks: checks.includes('checks') && checks.includes('rules-guard'),
    approval: rules.some((r) => r.type === 'pull_request' && r.parameters.required_approving_review_count >= 1),
  };
}

export function output(values) {
  const file = process.env.GITHUB_OUTPUT;
  for (const [key, value] of Object.entries(values)) {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (file) appendFileSync(file, `${key}<<KIT_END\n${text}\nKIT_END\n`);
  }
}

export function saveRun(name, value) {
  mkdirSync(RUN_DIR, { recursive: true });
  writeFileSync(join(RUN_DIR, name), typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
}

// Between steps, facts travel as step outputs (KIT_JOB, KIT_VERIFY), which a Claude session can't edit. The files are for reading.
export function readRun(name) {
  const passed = process.env[`KIT_${name.replace('.json', '').toUpperCase()}`];
  if (passed) return JSON.parse(passed);
  const file = join(RUN_DIR, name);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

export const gh = (args) => run(GH[0], [...GH.slice(1), ...args]);

// ---------- reading a story ----------

const clean = (text) => (text ?? '').replace(/\r\n/g, '\n');

export function section(body, title) {
  const lines = clean(body).split('\n');
  const start = lines.findIndex((line) => /^#{2,3} /.test(line) && line.replace(/^#+ /, '').trim().toLowerCase() === title.toLowerCase());
  if (start === -1) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,3} /.test(line));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();
}

export const passLines = (body) =>
  section(body, 'Passes when')
    .split('\n')
    .map((line) => line.match(/^\s*(?:[-*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/)?.[1]?.trim())
    .filter(Boolean);

export const tickAll = (body) => {
  const block = section(body, 'Passes when');
  return block ? clean(body).replace(block, block.replace(/\[ \]/g, '[x]')) : body;
};

// Ticking a box is progress, not a change of plan, so ticks don't count here.
const settled = (body) => clean(body).replace(/\[[xX]\]/g, '[ ]').replace(/[ \t]+$/gm, '').trim();

export function planHash(feature, stories) {
  const parts = [feature, ...stories].map((issue) => `${issue.number}\n${issue.title.trim()}\n${settled(issue.body)}`);
  return createHash('sha256').update(parts.join('\n---\n')).digest('hex').slice(0, 16);
}

// ---------- what the scripts remember, kept in one comment per issue ----------

const NOTE = /<!-- kit-state (\{.*\}) -->/;

export function readState(comments) {
  const note = comments.findLast((c) => c.user?.login === ROBOT && NOTE.test(c.body ?? ''));
  return note ? { id: note.id, ...JSON.parse(note.body.match(NOTE)[1]) } : {};
}

export function writeState(issueNumber, state, text) {
  const { id, ...data } = state;
  const body = `${text}\n\n<!-- kit-state ${JSON.stringify(data)} -->`;
  if (id) api('PATCH', `issues/comments/${id}`, { body });
  else state.id = api('POST', `issues/${issueNumber}/comments`, { body }).id;
  return state;
}

export const has = (issue, label) => (issue.labels ?? []).some((l) => (l.name ?? l) === label);
export const addLabel = (number, label) => api('POST', `issues/${number}/labels`, { labels: [label] });
export const dropLabel = (number, label) => api('DELETE', `issues/${number}/labels/${encodeURIComponent(label)}`, undefined, { allow: [404] });
export const comment = (number, body) => api('POST', `issues/${number}/comments`, { body });

// A person, not a bot, and not Claude acting through the Claude app with a person's sign-in.
export const isPerson = (user, app) => user?.type === 'User' && !/^claude/i.test(app?.slug ?? '');

// In a public repository anyone can comment. Only people who may change the repository are listened to.
const rights = new Map();
function mayChange(login) {
  if (!rights.has(login)) {
    const found = api('GET', `collaborators/${encodeURIComponent(login)}/permission`, undefined, { allow: [404] });
    rights.set(login, ['admin', 'write'].includes(found.permission));
  }
  return rights.get(login);
}
const hasSay = (c) => c.author_association === 'OWNER' || (c.user?.type === 'User' && mayChange(c.user.login));
export const isRobot = (c) => c.user?.type === 'Bot'; // only robots that were installed on the repository can comment there
export const speaksForOwner = (c) => isPerson(c.user, c.performed_via_github_app) && hasSay(c);
export const isOurs = (c) => isRobot(c) || hasSay(c);

export const branchOf = (featureNumber) => `claude/feature-${featureNumber}`;

export function runLink() {
  const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: id } = process.env;
  return server && repo && id ? `${server}/${repo}/actions/runs/${id}` : '';
}
