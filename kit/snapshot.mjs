// Reads the whole state of the work from GitHub, in one shape that rules.mjs understands.
import { LABEL, api, apiAll, addLabel, branchOf, comment, dropLabel, has, isPerson, planHash, readState, repoName, speaksForOwner, writeState } from './lib.mjs';

const after = (a, b) => Boolean(a) && (!b || new Date(a) > new Date(b));
const newest = (times) => times.filter(Boolean).sort().at(-1) ?? null;

export function takeSnapshot({ write = false } = {}) {
  const issues = apiAll(`issues?state=open&labels=${LABEL.feature}&sort=created&direction=asc`).filter((i) => !i.pull_request);
  return { mainRed: mainRed(), features: issues.map((issue) => loadFeature(issue, write)) };
}

function mainRed() {
  const found = api('GET', 'commits/main/check-runs?check_name=checks&per_page=1', undefined, { allow: [404, 422] });
  const last = found?.check_runs?.[0];
  return last && ['failure', 'timed_out'].includes(last.conclusion) ? last.html_url : null;
}

const openBlockers = (number) =>
  apiAll(`issues/${number}/dependencies/blocked_by`).filter((i) => i.state === 'open').map((i) => i.number);

export function loadFeature(issue, write = false) {
  const memory = readState(apiAll(`issues/${issue.number}/comments`));
  const stories = apiAll(`issues/${issue.number}/sub_issues`).map((story) => loadStory(story, write));
  const feature = { ...issue, memory, stories, waitsFor: openBlockers(issue.number) };
  feature.approval = approvalOf(feature, write);
  feature.pr = loadPr(feature);
  if (write && has(feature, LABEL.needsYou) && memory.askedAt && replyAfter(issue.number, memory.askedAt)) {
    dropLabel(issue.number, LABEL.needsYou);
    feature.labels = feature.labels.filter((l) => l.name !== LABEL.needsYou);
    Object.assign(memory, { askedAt: null, testTries: 0 });
    writeState(issue.number, memory, 'Your reply is in. Work goes on.');
  }
  return feature;
}

function loadStory(story, write) {
  if (story.state !== 'open') return { ...story, waitsFor: [], memory: {} };
  const loaded = { ...story, waitsFor: openBlockers(story.number), memory: {} };
  if (!has(story, LABEL.needsYou)) return loaded;
  loaded.memory = readState(apiAll(`issues/${story.number}/comments`));
  if (write && replyAfter(story.number, loaded.memory.askedAt)) {
    dropLabel(story.number, LABEL.needsYou);
    loaded.labels = story.labels.filter((l) => l.name !== LABEL.needsYou);
    Object.assign(loaded.memory, { askedAt: null, tries: 0 });
    writeState(story.number, loaded.memory, 'Your reply is in. This story is back in the queue.');
  }
  return loaded;
}

const replyAfter = (number, time) =>
  apiAll(`issues/${number}/comments`).some((c) => speaksForOwner(c) && after(c.created_at, time));

// An approval counts only if a person added the label, and only for the plan as it was at that moment.
function approvalOf(feature, write) {
  if (!has(feature, LABEL.approved)) return { ok: false, reason: 'waiting-for-approval' };
  const added = apiAll(`issues/${feature.number}/events`)
    .filter((e) => e.event === 'labeled' && e.label?.name === LABEL.approved)
    .at(-1);
  if (!isPerson(added?.actor, added?.performed_via_github_app)) return { ok: false, reason: 'approved-by-robot' };
  const hash = planHash(feature, feature.stories);
  if (feature.memory.approvedAt !== added.created_at) {
    Object.assign(feature.memory, { approvedAt: added.created_at, approvedHash: hash, approvedBy: added.actor.login });
    if (write) writeState(feature.number, feature.memory, `Plan approved by ${added.actor.login}. If the plan changes from here on, building stops until it is approved again.`);
  }
  return feature.memory.approvedHash === hash ? { ok: true, by: added.actor.login } : { ok: false, reason: 'plan-changed' };
}

function loadPr(feature) {
  const owner = repoName().split('/')[0];
  const branch = branchOf(feature.number);
  const [pr] = api('GET', `pulls?head=${owner}:${branch}&state=all&sort=created&direction=desc&per_page=1`);
  if (!pr) return null;
  const loaded = {
    number: pr.number, state: pr.state, merged: Boolean(pr.merged_at), draft: pr.draft, headSha: pr.head.sha,
    labels: pr.labels, html_url: pr.html_url, updated_at: pr.updated_at, behind: false, changeAsked: null,
  };
  if (pr.state === 'open') loaded.behind = (api('GET', `compare/main...${encodeURIComponent(branch)}`).behind_by ?? 0) > 0;
  if (pr.state === 'open' && feature.memory.testedSha) {
    const since = newest([feature.memory.testedAt, feature.memory.changeTakenAt]);
    const said = [
      ...apiAll(`issues/${pr.number}/comments`),
      ...apiAll(`pulls/${pr.number}/comments`),
      ...apiAll(`pulls/${pr.number}/reviews`).filter((r) => r.body?.trim() && r.state !== 'APPROVED').map((r) => ({ ...r, created_at: r.submitted_at })),
    ].filter((c) => speaksForOwner(c) && after(c.created_at, since));
    loaded.changeAsked = newest(said.map((c) => c.created_at));
  }
  return loaded;
}

export function askYou(number, memory, text) {
  memory.askedAt = comment(number, text).created_at; // GitHub's own time, so a clock that is off can't hide your reply
  addLabel(number, LABEL.needsYou);
}
