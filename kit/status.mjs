// Keeps one issue called "Status" true. It is written from GitHub's own data, not from what Claude says,
// and it also runs on a clock, so it still tells you when Claude has stopped.
//   node kit/status.mjs           update the Status issue
//   node kit/status.mjs --print   only show it here
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { LABEL, api, apiAll, comment, loadConfig, locksOnMain, readRun, repoName, runLink } from './lib.mjs';
import { featureStage, needsYou, nextItem, worthGoingOn } from './rules.mjs';
import { takeSnapshot } from './snapshot.mjs';

const NOTE = /<!-- kit-status (\{.*\}) -->/;
const STAGE = {
  'waiting-for-approval': 'Plan waits for your OK', 'approved-by-robot': 'Plan waits for your OK', 'plan-changed': 'Plan changed, waits for your OK',
  'no-stories': 'No stories yet', 'pr-closed': 'Pull request closed', 'pr-missing': 'Pull request missing', building: 'Being built', 'to-test': 'Final test is next',
  'test-stuck': 'Final test needs you', behind: 'Catching up with main', 'change-asked': 'Your change is next', waiting: 'Finished, waits for you to merge',
};
const KIND = { story: 'Build story', change: 'Make the change you asked for in', refresh: 'Bring up to date with main:', test: 'Test the whole feature:' };
const when = (time) => `${new Date(time).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

export function buildStatus({ snapshot, config, memory, merged = [], locked = true, now = new Date() }) {
  const next = nextItem(snapshot, config);
  const list = needsYou(snapshot, memory.builder ?? {});
  if (next.kind === 'none' || !memory.lastMoved) memory.lastMoved = now.toISOString(); // having nothing to do is not being stuck
  const quiet = (now - new Date(memory.lastMoved)) / 3_600_000;
  if (next.kind !== 'none' && quiet >= config.limits.quietHours) {
    list.push({ key: `quiet:${memory.lastMoved}`, what: `Nothing has moved for ${Math.floor(quiet)} hours`, action: 'Work is ready but the builder is not doing it. Open the last run.', url: memory.lastTurn?.url ?? '' });
  }
  if (locked) memory.locked = true;
  else if (memory.locked) list.push({ key: 'locks-gone', what: 'The locks on main are gone', action: 'Claude could change main without you. Check that GitHub Pro is still active, then run `node kit/setup.mjs`.', url: '' });
  const head = list.length === 0 ? '**Nothing needs you.**' : `**${list.length} thing${list.length > 1 ? 's' : ''} need${list.length > 1 ? '' : 's'} you.**`;
  const link = (text, url) => (url ? `[${text}](${url})` : text);
  const rows = snapshot.features.map((f) => {
    const done = f.stories.filter((s) => s.state === 'closed').length;
    return `| ${link(f.title.replace(/\|/g, '/'), f.html_url)} | ${done} of ${f.stories.length} | ${STAGE[featureStage(f)]} |`;
  });
  const parts = [
    head,
    ...(list.length ? [list.map((n, i) => `${i + 1}. ${link(n.what, n.url)}. ${n.action}`).join('\n')] : []),
    ...(locked || memory.locked ? [] : ['Main has no locks. That is fine for a trial, not for a real app.']),
    `### Next\n\n${next.kind === 'none' ? next.reason : `${KIND[next.kind]} "${next.title}" (#${next.number})`}`,
    `### Features\n\n${rows.length ? `| Feature | Stories done | Where it stands |\n|---|---|---|\n${rows.join('\n')}` : 'None open.'}${merged.length ? `\n\nMerged so far: ${merged.length}.` : ''}`,
    `### Builder\n\n${memory.lastTurn ? `Last turn: ${when(memory.lastTurn.at)}, ${link(memory.lastTurn.text, memory.lastTurn.url)}.` : 'Has not run yet.'}`,
    `Updated ${when(now)}.`,
  ];
  return { text: parts.join('\n\n'), list, next };
}

export function rememberTurn(memory, { job, stopped, url, now = new Date() }) {
  if (!job) return memory;
  const what = `${job.kind} #${job.number}`;
  memory.lastTurn = { at: now.toISOString(), text: stopped ? `${what} stopped: ${stopped.text}` : what, url };
  if (stopped) {
    const before = memory.builder; // empty again as soon as one turn goes well
    memory.builder = { cause: stopped.cause, text: stopped.text, url, stops: (before?.stops ?? 0) + (stopped.cause === 'limit' ? 0 : 1), since: before?.since ?? now.toISOString() };
  } else {
    memory.builder = null;
    memory.lastMoved = now.toISOString();
  }
  return memory;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const config = loadConfig();
  const print = process.argv.includes('--print');
  const snapshot = takeSnapshot();
  const merged = apiAll(`issues?state=closed&labels=${LABEL.feature}`).filter((i) => !i.pull_request && i.state_reason !== 'not_planned');
  const [issue] = apiAll(`issues?state=open&labels=${LABEL.status}`);
  const memory = JSON.parse(issue?.body?.match(NOTE)?.[1] ?? '{}');
  if (!print && process.env.TURN_TAKEN === 'true') {
    let stopped = existsSync('.kit-run/stopped.json') ? JSON.parse(readFileSync('.kit-run/stopped.json', 'utf8')) : null;
    if (process.env.SETTLED === 'failure') stopped = { cause: 'unknown', text: 'The result of a turn could not be recorded. Open the run to see why.' };
    rememberTurn(memory, { job: readRun('job.json'), stopped, url: runLink() });
    if (!worthGoingOn(memory.builder)) process.exitCode = 1; // red ends the run, and GitHub's clock tries again later
  }
  const locks = locksOnMain();
  const { text, list } = buildStatus({ snapshot, config, memory, merged, locked: locks.checks && locks.approval });
  if (print) { console.log(text); process.exit(0); }
  const fresh = list.filter((n) => !(memory.told ?? []).includes(n.key));
  memory.told = list.map((n) => n.key);
  const body = `${text}\n\n<!-- kit-status ${JSON.stringify(memory).replace(/-->/g, '')} -->`;
  const number = issue ? (api('PATCH', `issues/${issue.number}`, { body }), issue.number) : api('POST', 'issues', { title: 'Status', body, labels: [LABEL.status] }).number;
  if (fresh.length) comment(number, `@${config.notify || repoName().split('/')[0]}\n\n${fresh.map((n) => `- [${n.what}](${n.url}). ${n.action}`).join('\n')}`);
  console.log(text);
}
