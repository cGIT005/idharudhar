// Gets the GitHub side ready. Run it as yourself: only the repository's owner can do this.
//   node kit/setup.mjs           show what is ready and what is missing
//   node kit/setup.mjs --apply   create the labels and the locks on main
import { pathToFileURL } from 'node:url';
import { LABEL, api, apiAll, loadConfig, repoName } from './lib.mjs';

const LABELS = {
  [LABEL.feature]: ['1d76db', 'Something a user gets. You approve it and merge it'],
  [LABEL.story]: ['c5def5', 'One small step of a feature'],
  [LABEL.approved]: ['0e8a16', 'You add this to start building. Only counts when a person adds it'],
  [LABEL.building]: ['fbca04', 'Claude is on it now'],
  [LABEL.needsYou]: ['d93f0b', 'Waits for your reply or your merge'],
  [LABEL.status]: ['ededed', 'The one page that shows where everything stands'],
};
// In a public repository GitHub doesn't start a "pull_request_target" workflow unless the owner allows it (since December 2026).
// The guard needs that event, because then a pull request can't change the guard. It only reads the pull request, and never runs its code.
export const GUARD_MAY_START = {
  name: 'The guard on the rules may start', enforcement: 'active',
  conditions: { workflow_path: { include: ['.github/workflows/rules-guard.yml'], exclude: [] } },
  rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['pull_request_target'] } }],
};
export const LOCKS = ['main: checks must pass', 'main: needs your OK'];

export function locks({ ownerId, actionsAppId }) {
  const onMain = { conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } }, target: 'branch', enforcement: 'active' };
  const check = (context) => ({ context, ...(actionsAppId ? { integration_id: actionsAppId } : {}) });
  const pullRequest = (approvals) => ({
    type: 'pull_request',
    parameters: { required_approving_review_count: approvals, dismiss_stale_reviews_on_push: true, require_code_owner_review: false, require_last_push_approval: false, required_review_thread_resolution: false },
  });
  const mustPass = (context, strict) => ({ type: 'required_status_checks', parameters: { strict_required_status_checks_policy: strict, required_status_checks: [check(context)] } });
  return [
    // Nobody can go around this one, you included.
    { name: LOCKS[0], ...onMain, bypass_actors: [], rules: [{ type: 'deletion' }, { type: 'non_fast_forward' }, pullRequest(0), mustPass('checks', true)] },
    // You can go around this one, on a pull request, for changes you made yourself. Claude can't.
    { name: LOCKS[1], ...onMain, bypass_actors: [{ actor_id: ownerId, actor_type: 'User', bypass_mode: 'pull_request' }], rules: [pullRequest(1), mustPass('rules-guard', false)] },
  ];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const apply = process.argv.includes('--apply');
  const rows = [];
  const report = (ok, what, todo = '') => rows.push(`${ok ? 'READY  ' : 'MISSING'}  ${what}${ok || !todo ? '' : `. ${todo}`}`);

  const repo = api('GET', `/repos/${repoName()}`);
  const me = api('GET', '/user');
  report(repo.permissions?.admin, 'You own this repository', 'Run this with the account that owns it.');
  report(repo.default_branch === 'main', 'The main branch is called "main"', `It is called "${repo.default_branch}". Rename it on GitHub.`);
  if (repo.private) report(true, 'The repository is private');
  else rows.push('NOTE     The repository is public. That is fine for a trial, where the locks are free. Use a private one for a real app.');

  const config = loadConfig();
  report(config.checks.length > 0, 'The checks are filled in', 'Fill in "install", "checks" and "start" in kit/config.json.');

  const secrets = api('GET', 'actions/secrets?per_page=100', undefined, { allow: [403, 404] });
  const saveIt = 'Run `claude setup-token` and save the result yourself as CLAUDE_CODE_OAUTH_TOKEN in the repository settings.';
  if (secrets.failed) rows.push(`NOTE     I can't see from here whether the Claude sign-in is saved as a secret. ${saveIt}`);
  else report(secrets.secrets.some((s) => s.name === 'CLAUDE_CODE_OAUTH_TOKEN'), 'The Claude sign-in is saved as a secret', saveIt);

  const runs = api('GET', 'commits/main/check-runs?check_name=checks', undefined, { allow: [404, 422] });
  const last = runs.check_runs?.[0];
  report(last?.conclusion === 'success', 'The checks have passed once on main', 'Push to main and wait for the "checks" run to be green.');

  const labels = new Set(apiAll('labels').map((l) => l.name));
  for (const [name, [color, description]] of Object.entries(LABELS)) {
    if (!labels.has(name) && apply) { api('POST', 'labels', { name, color, description }); labels.add(name); }
  }
  report(Object.keys(LABELS).every((l) => labels.has(l)), 'The labels exist', 'Run with --apply.');

  if (!repo.private) {
    const options = { allow: [403, 404, 422], version: '2026-03-10' };
    const allowed = () => api('GET', 'actions/policies', undefined, options).policies?.some((p) => p.name === GUARD_MAY_START.name && p.enforcement === 'active');
    const made = !allowed() && apply ? api('POST', 'actions/policies', GUARD_MAY_START, options) : null;
    report(allowed(), 'The guard on the rules may start in a public repository', made?.failed ? `GitHub said: ${made.message}` : 'Run with --apply.');
  }

  let rules = api('GET', 'rulesets', undefined, { allow: [403, 404] });
  if (rules.failed) {
    report(false, 'The locks on main', 'GitHub only offers them for a private repository on a paid plan (GitHub Pro or higher). A trial can do without, a real app should not.');
  } else {
    const missing = locks({ ownerId: me.id, actionsAppId: last?.app?.id }).filter((l) => !rules.some((r) => r.name === l.name && r.enforcement === 'active'));
    if (missing.length && apply && last?.conclusion === 'success') {
      for (const lock of missing) {
        const made = api('POST', 'rulesets', lock, { allow: [403, 422] });
        if (made.failed) report(false, `Lock "${lock.name}"`, `GitHub said: ${made.message}`);
      }
      rules = api('GET', 'rulesets');
    }
    for (const name of LOCKS) report(rules.some((r) => r.name === name && r.enforcement === 'active'), `Lock "${name}"`, last?.conclusion === 'success' ? 'Run with --apply.' : 'Get the checks green on main first, then run with --apply.');
  }
  console.log(rows.join('\n'));
  console.log('\nNot checked from here: that the Claude app is installed on this repository (github.com/apps/claude). The first run shows it.');
  process.exit(rows.some((r) => r.startsWith('MISSING')) ? 1 : 0);
}
