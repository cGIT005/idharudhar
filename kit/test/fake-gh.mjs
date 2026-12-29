// A small stand-in for GitHub, so the whole loop can be tested without a network. State lives in one JSON file.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.env.FAKE_GH;
const db = JSON.parse(readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
const save = () => writeFileSync(file, JSON.stringify(db, null, 1));
const fail = (code, message) => { process.stderr.write(`gh: ${message} (HTTP ${code})\n`); process.exit(1); };
const reply = (value) => { save(); if (value !== undefined) process.stdout.write(JSON.stringify(value)); process.exit(0); };
const now = () => new Date(db.clock += 1000).toISOString();
const me = db.actors[process.env.FAKE_AS ?? 'actions'];

db.log ??= [];
if (args[0] === 'pr' && args[1] === 'ready') {
  if (db.readyRefused) fail(403, 'Resource not accessible by integration (markPullRequestReadyForReview)');
  db.pulls.find((p) => p.number === Number(args[2])).draft = false;
  db.log.push(`ready ${args[2]}`);
  reply();
}
const method = args[args.indexOf('-X') + 1];
const target = args[args.indexOf('-X') + 2];
const body = args.includes('--input') ? JSON.parse(readFileSync(0, 'utf8') || 'null') : null;
const [path, query = ''] = (target === 'user' ? '/user' : target.replace(/^repos\/[^/]+\/[^/]+\/?/, '')).split('?');
const q = new URLSearchParams(query);
const paged = (list) => reply(list.slice((Number(q.get('page') ?? 1) - 1) * Number(q.get('per_page') ?? 30)).slice(0, Number(q.get('per_page') ?? 30)));
const on = (verb, pattern, run) => { const m = path.match(pattern); if (method === verb && m) { db.log.push(`${verb} ${path}`); run(...m.slice(1)); } };
const issue = (n) => [...db.issues, ...db.pulls].find((i) => i.number === Number(n)) ?? fail(404, 'Not Found');
const nextNumber = () => (db.last += 1);
const touch = (i) => { i.updated_at = now(); return i; };

on('GET', /^$/, () => reply(db.repo));
on('GET', /^issues$/, () => paged([...db.issues].filter((i) => (q.get('state') ?? 'open') === 'all' || i.state === (q.get('state') ?? 'open')).filter((i) => !q.get('labels') || i.labels.some((l) => l.name === q.get('labels'))).sort((a, b) => a.number - b.number)));
on('POST', /^issues$/, () => {
  const made = { id: nextNumber() + 9000, number: db.last, title: body.title, body: body.body, state: 'open', state_reason: null, labels: (body.labels ?? []).map((name) => ({ name })), user: me, html_url: `https://github.test/issues/${db.last}`, created_at: now() };
  db.issues.push(touch(made)); reply(made);
});
on('GET', /^issues\/(\d+)$/, (n) => reply(issue(n)));
on('PATCH', /^issues\/(\d+)$/, (n) => reply(touch(Object.assign(issue(n), body))));
on('GET', /^issues\/(\d+)\/comments$/, (n) => paged(db.comments.filter((c) => c.on === Number(n))));
on('POST', /^issues\/(\d+)\/comments$/, (n) => { const made = { id: nextNumber() + 9000, on: Number(n), user: me, author_association: me.login === db.owner ? 'OWNER' : 'NONE', body: body.body, created_at: now() }; db.comments.push(made); touch(issue(n)); reply(made); });
on('PATCH', /^issues\/comments\/(\d+)$/, (id) => reply(Object.assign(db.comments.find((c) => c.id === Number(id)), body)));
on('POST', /^issues\/(\d+)\/labels$/, (n) => {
  for (const name of body.labels) {
    if (!issue(n).labels.some((l) => l.name === name)) issue(n).labels.push({ name });
    db.events.push({ on: Number(n), event: 'labeled', label: { name }, actor: me, created_at: now() });
  }
  touch(issue(n)); reply(issue(n).labels);
});
on('DELETE', /^issues\/(\d+)\/labels\/(.+)$/, (n, name) => {
  const i = issue(n); if (!i.labels.some((l) => l.name === decodeURIComponent(name))) fail(404, 'Label does not exist');
  i.labels = i.labels.filter((l) => l.name !== decodeURIComponent(name)); reply(touch(i).labels);
});
on('GET', /^issues\/(\d+)\/events$/, (n) => paged(db.events.filter((e) => e.on === Number(n))));
on('GET', /^issues\/(\d+)\/sub_issues$/, (n) => paged((db.children[n] ?? []).map((c) => issue(c))));
on('POST', /^issues\/(\d+)\/sub_issues$/, (n) => { (db.children[n] ??= []).push(db.issues.find((i) => i.id === body.sub_issue_id).number); reply(issue(n)); });
on('GET', /^issues\/(\d+)\/dependencies\/blocked_by$/, (n) => paged((db.blocked[n] ?? []).map((c) => issue(c))));
on('POST', /^issues\/(\d+)\/dependencies\/blocked_by$/, (n) => { (db.blocked[n] ??= []).push(db.issues.find((i) => i.id === body.issue_id).number); reply(issue(n)); });
on('GET', /^pulls$/, () => paged(db.pulls.filter((p) => !q.get('head') || `${db.owner}:${p.head.ref}` === q.get('head')).reverse()));
on('GET', /^pulls\/(\d+)$/, (n) => reply(issue(n)));
on('PATCH', /^pulls\/(\d+)$/, (n) => reply(touch(Object.assign(issue(n), body))));
on('GET', /^pulls\/(\d+)\/(comments|reviews|files|commits)$/, (n, what) => paged(issue(n)[what] ?? []));
on('GET', /^compare\/main\.\.\.(.+)$/, (branch) => reply({ behind_by: db.behind?.[decodeURIComponent(branch)] ?? 0 }));
on('GET', /^commits\/([^/]+)\/check-runs$/, (ref) => reply({ check_runs: db.checkRuns?.[ref] ?? [] }));
on('GET', /^\/user$/, () => reply({ id: 501, ...me }));
on('GET', /^actions\/secrets$/, () => (db.secrets ? reply({ secrets: db.secrets.map((name) => ({ name })) }) : fail(403, 'Access to this GitHub Actions path is not permitted.')));
on('GET', /^actions\/policies$/, () => reply({ total_count: (db.policies ?? []).length, policies: db.policies ?? [] }));
on('POST', /^actions\/policies$/, () => { (db.policies ??= []).push(body); reply(body); });
on('GET', /^labels$/, () => paged(db.labels ?? []));
on('POST', /^labels$/, () => { (db.labels ??= []).push(body); reply(body); });
on('GET', /^rulesets$/, () => (db.freePlan ? fail(403, 'Upgrade to GitHub Pro or make this repository public to enable this feature.') : reply(db.rulesets ?? [])));
on('POST', /^rulesets$/, () => { (db.rulesets ??= []).push(body); reply(body); });
on('GET', /^rules\/branches\/main$/, () => (db.freePlan ? fail(403, 'Upgrade to GitHub Pro or make this repository public to enable this feature.') : paged((db.rulesets ?? []).flatMap((r) => r.rules))));
on('GET', /^collaborators\/([^/]+)\/permission$/, (login) => reply({ permission: db.rights?.[login] ?? 'read' }));
on('GET', /^commits\/(\w+)\/status$/, (sha) => reply({ statuses: (db.statuses ?? []).filter((x) => x.sha === sha) }));
on('POST', /^pulls$/, () => {
  const sha = execFileSync('git', ['--git-dir', process.env.FAKE_ORIGIN, 'rev-parse', body.head], { encoding: 'utf8' }).trim();
  const made = { number: nextNumber(), title: body.title, state: 'open', labels: [], user: me, head: { ref: body.head, sha }, html_url: 'x' };
  db.pulls.push(made); (db.checkRuns ??= {})[sha] = [{ conclusion: db.checksOnPr ?? 'failure' }]; (db.statuses ??= []).push({ sha, context: 'rules-guard', state: 'failure' }); reply(made);
});
on('PUT', /^pulls\/(\d+)\/merge$/, () => (db.mergeSays ? fail(...db.mergeSays) : (db.rulesets ?? []).length ? fail(405, 'Repository rule violations found') : reply({ merged: true })));
on('POST', /^statuses\/(\w+)$/, (sha) => { (db.statuses ??= []).push({ sha, ...body }); reply(body); });
fail(404, `Not Found: ${method} ${path}`);
