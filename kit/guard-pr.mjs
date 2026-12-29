// Runs for every pull request, always from main, so a pull request can't change this check.
// If Claude touched its own rules, deleted a test or switched one off, only you can let it through.
import { api, apiAll, loadConfig } from './lib.mjs';
import { prFindings } from './rules.mjs';

const config = loadConfig();
const pr = api('GET', `pulls/${process.env.PR}`);
const commits = apiAll(`pulls/${pr.number}/commits`);
const byClaude = pr.user.type === 'Bot'
  || commits.some((c) => [c.author, c.committer].some((u) => u?.type === 'Bot')
    || /noreply@anthropic\.com|Claude-Session:/i.test(`${c.commit.message} ${c.commit.author?.email} ${c.commit.committer?.email}`));
const findings = byClaude ? prFindings(apiAll(`pulls/${pr.number}/files`), config) : [];
const text = findings.length ? `This pull request ${findings.join('; and ')}` : byClaude ? 'No rule or test was weakened' : 'Not made by Claude';
api('POST', `statuses/${pr.head.sha}`, { state: findings.length ? 'failure' : 'success', context: 'rules-guard', description: text.slice(0, 139) });
console.log(text);
