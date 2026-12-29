// Every decision the kit makes, with no GitHub calls, so each one can be tested.
import { LABEL, has, isProtected, isTestFile, passLines } from './lib.mjs';

// ---------- 1. Is this plan good enough to show you? ----------

const VAGUE = /\b(works|correctly|properly|as expected|user[- ]friendly|intuitive(ly)?|nicely|fast|quickly|seamless(ly)?|robust(ly)?|etc|tbd|appropriate(ly)?|handles? errors?|good performance)\b/i;
const CONCRETE = /\d|["“'`].+["”'`]/;

export function planProblems(plan, limits) {
  const problems = [];
  const feature = plan?.feature ?? {};
  const stories = plan?.stories ?? [];
  for (const field of ['title', 'what', 'why']) if (!feature[field]?.trim()) problems.push(`The feature has no "${field}".`);
  if (stories.length === 0) problems.push('The plan has no stories.');
  if (stories.length > limits.storiesPerFeature) {
    problems.push(`${stories.length} stories is too many for one feature (limit ${limits.storiesPerFeature}). Split the feature.`);
  }
  const keys = new Set();
  for (const story of stories) {
    const name = `Story "${story.title ?? story.key ?? '?'}"`;
    if (!story.key || keys.has(story.key)) problems.push(`${name} needs its own unique "key".`);
    keys.add(story.key);
    for (const field of ['title', 'story', 'proof']) if (!story[field]?.trim()) problems.push(`${name} has no "${field}".`);
    const lines = story.passes ?? [];
    if (lines.length === 0) problems.push(`${name} has no "passes" lines, so nobody can tell when it is done.`);
    if (lines.length > limits.passLinesPerStory) {
      problems.push(`${name} has ${lines.length} "passes" lines (limit ${limits.passLinesPerStory}). Split it.`);
    }
    for (const line of lines) {
      const word = line.match(VAGUE)?.[0];
      if (word && !CONCRETE.test(line)) problems.push(`${name}: "${line}" can't be checked ("${word}"). Say what someone would see.`);
    }
  }
  for (const story of stories) {
    for (const need of story.needs ?? []) {
      if (!keys.has(need)) problems.push(`Story "${story.title}" needs "${need}", which is not in the plan.`);
    }
  }
  const circle = findCircle(stories);
  if (circle) problems.push(`These stories wait for each other: ${circle.join(' → ')}.`);
  return problems;
}

function findCircle(stories) {
  const needs = new Map(stories.map((s) => [s.key, s.needs ?? []]));
  const done = new Set();
  const walk = (key, path) => {
    if (path.includes(key)) return [...path.slice(path.indexOf(key)), key];
    if (done.has(key)) return null;
    for (const next of needs.get(key) ?? []) {
      const found = walk(next, [...path, key]);
      if (found) return found;
    }
    done.add(key);
    return null;
  };
  for (const key of needs.keys()) {
    const found = walk(key, []);
    if (found) return found;
  }
  return null;
}

// ---------- 2. What happens next? ----------

export function featureStage(feature) {
  if (!feature.approval.ok) return feature.approval.reason; // waiting-for-approval, approved-by-robot, plan-changed
  if (feature.stories.length === 0) return 'no-stories';
  if (feature.pr?.state === 'closed' && !feature.pr.merged) return 'pr-closed';
  if (feature.stories.some((s) => s.state === 'open')) return 'building';
  if (!feature.pr) return 'pr-missing';
  if (feature.memory.testedSha && feature.pr.changeAsked) return 'change-asked';
  if (feature.pr.behind) return 'behind';
  if (feature.memory.testedSha !== feature.pr.headSha) return has(feature, LABEL.needsYou) ? 'test-stuck' : 'to-test';
  return 'waiting';
}

const isReady = (story) => story.state === 'open' && !has(story, LABEL.needsYou) && story.waitsFor.length === 0;

// The features that may be worked on now, oldest first. Enough finished ones hold back those that haven't started.
function lineUp(snapshot, config) {
  const staged = snapshot.features.map((feature) => ({ feature, stage: featureStage(feature) }));
  const waiting = staged.filter(({ stage }) => stage === 'waiting').length;
  const free = staged.filter(({ feature }) => feature.waitsFor.length === 0);
  const held = ({ feature, stage }) =>
    stage === 'building' && !feature.pr && feature.stories.every((s) => s.state !== 'closed') && waiting >= config.limits.featuresWaitingForYou;
  return { staged, waiting, heldBack: free.some(held), ready: free.filter((f) => !held(f)) };
}

export function nextItem(snapshot, config) {
  const none = (reason) => ({ kind: 'none', reason });
  if (config.checks.length === 0) return none('No checks are set up, so nothing could be proven. Run /kit-setup first.');
  if (snapshot.mainRed) return none('The checks on main are failing. Nothing new is built on top of that.');

  const { staged, waiting, heldBack, ready } = lineUp(snapshot, config);
  for (const { feature, stage } of ready) {
    const item = (kind, extra = {}) => ({ kind, feature: feature.number, number: feature.number, title: feature.title, ...extra });
    if (stage === 'change-asked') return item('change');
    if (stage === 'behind') return item('refresh');
    if (stage === 'to-test') return item('test');
    const story = stage === 'building' && feature.stories.find(isReady);
    if (story) return item('story', { number: story.number, title: story.title });
  }
  if (heldBack) return none(`${waiting} finished features wait for your OK, so no new one starts.`);
  if (staged.some(({ stage }) => stage === 'building')) return none('Every open story waits for an answer from you, or for a story that does.');
  return none('No approved work is left.');
}

// How many turns a run takes. GitHub wants the number before the run starts, and its clock can't be trusted to start the next one:
// it comes hours late, or not at all. So this counts generously. A turn that finds nothing left to do ends within a minute.
export function turnsAhead(snapshot, config) {
  if (nextItem(snapshot, config).kind === 'none') return 0;
  const turns = lineUp(snapshot, config).ready.map(({ feature, stage }) => {
    if (['change-asked', 'behind', 'to-test'].includes(stage)) return 4; // once more, a repair, and the test again
    if (stage !== 'building') return 0;
    return 2 * feature.stories.filter((s) => s.state === 'open' && !has(s, LABEL.needsYou)).length + 2; // a second try for each, and two final tests
  });
  return Math.min(config.limits.turnsPerRun, turns.reduce((sum, n) => sum + n, 0));
}

// ---------- 3. Is the story done? ----------

const LIMIT_REACHED = /(hit|reached) (your|the) .{0,20}limit|usage limit|rate_limit_error/i;
const SIGN_IN = /(oauth|setup|authentication|auth) (token|error).{0,60}(expired|revoked|invalid|failed)?|invalid api key|please run \/login/i;

// The run's log is a list of messages. Only the last one says how it ended: the rest is the app's own output, full of words like "auth error".
function lastWords(log) {
  try {
    const messages = JSON.parse(log);
    const end = (Array.isArray(messages) ? messages : [messages]).findLast((m) => m?.type === 'result');
    if (end) return JSON.stringify([end.result, end.errors, end.subtype, end.error]).slice(0, 4000);
  } catch { /* not a list of messages */ }
  return String(log).slice(-2000);
}

export function whyItStopped(fullLog) {
  const log = lastWords(fullLog ?? '');
  if (LIMIT_REACHED.test(log)) return { cause: 'limit', text: "Claude's plan limit was reached. Work goes on by itself at a later run." };
  if (SIGN_IN.test(log)) return { cause: 'sign-in', text: "Claude's sign-in for GitHub no longer works. Run `claude setup-token` and save the new token as the CLAUDE_CODE_OAUTH_TOKEN secret." };
  return { cause: 'unknown', text: 'The run stopped before it finished. Open the run to see why.' };
}

export function judgeStory({ lines, asked, buildFailed, pushed, verify, hasPr, review, log = '' }) {
  if (asked) return { outcome: 'ask', findings: [], unproven: [] };
  // Claude broke off without pushing anything this time. That says nothing about the story.
  if (!verify || (buildFailed && !pushed)) return { outcome: 'stopped', why: whyItStopped(log), findings: [], unproven: [] };
  const findings = [];
  if (!verify.hasWork) findings.push('Nothing was pushed for this story.');
  if (verify.touchedRules.length) findings.push(`It changed files that only you may change: ${verify.touchedRules.join(', ')}.`);
  for (const check of verify.checks.filter((c) => !c.ok)) findings.push(`The "${check.name}" check failed on a clean copy:\n\n\`\`\`\n${check.tail}\n\`\`\``);
  if (!hasPr) findings.push('No pull request is open for this feature.');
  if (findings.length) return { outcome: 'again', findings, unproven: [] };

  const verdicts = new Map((review?.lines ?? []).map((l) => [Number(l.line), l]));
  const missing = lines.map((_, i) => i + 1).filter((n) => !verdicts.has(n));
  if (!review || missing.length) {
    return { outcome: 'stopped', why: { cause: 'review', text: `The reviewer gave no verdict on ${review ? `line ${missing.join(', ')}` : 'this story'}.` }, findings, unproven: [] };
  }
  const unproven = [];
  lines.forEach((line, i) => {
    const { verdict, evidence } = verdicts.get(i + 1);
    if (verdict === 'not_met') findings.push(`Line ${i + 1} is not met: ${line}\n   ${evidence}`);
    else if (verdict !== 'met') unproven.push(i + 1);
  });
  for (const p of review.problems ?? []) findings.push(`${p.what} (${p.where}). ${p.why_it_matters}`);
  return { outcome: findings.length ? 'again' : 'done', findings, unproven };
}

// ---------- 4. Does the whole feature work? ----------

export function judgeFeature({ stories, verdict, headBefore, headAfter, log = '' }) {
  if (!verdict) return { outcome: 'stopped', why: whyItStopped(log), reopen: [], byHand: [], missing: [], small: [] };
  if (headBefore !== headAfter) {
    return { outcome: 'stopped', why: { cause: 'tester', text: 'The tester changed the code, so its result does not count.' }, reopen: [], byHand: [], missing: [], small: [] };
  }
  const key = (story, line) => `${story}/${line}`;
  const verdicts = new Map((verdict.lines ?? []).map((l) => [key(l.story, l.line), l]));
  const reopen = new Map();
  const add = (story, text) => reopen.set(story, [...(reopen.get(story) ?? []), text]);
  const missing = [];
  const byHand = [];
  for (const story of stories) {
    passLines(story.body).forEach((line, i) => {
      const found = verdicts.get(key(story.number, i + 1));
      if (!found) missing.push({ story: story.number, line: i + 1, text: line });
      else if (found.verdict === 'not_met') add(story.number, `Line ${i + 1} is not met: ${line}\n   ${found.evidence}`);
      else if (found.verdict !== 'met') byHand.push({ story: story.number, line: i + 1, text: line, why: found.evidence });
    });
  }
  // A good tester always finds one more thing, so only what matters holds a feature back. Without a clear "no", it matters.
  const problems = (verdict.problems ?? []).map((p) => ({ ...p, story: stories.some((s) => s.number === Number(p.story)) ? Number(p.story) : stories.at(-1).number }));
  const say = (p) => `${p.what} (${p.where}). ${p.why_it_matters}`;
  for (const p of problems.filter((x) => x.must_fix !== false)) add(p.story, say(p));
  const small = problems.filter((x) => x.must_fix === false);
  if (reopen.size) {
    // The work goes back anyway, so the small things go along instead of getting lost.
    for (const p of small) add(reopen.has(p.story) ? p.story : [...reopen.keys()][0], `Small: ${say(p)}`);
    return { outcome: 'again', reopen: [...reopen].map(([number, findings]) => ({ number, findings })), byHand, missing, small: [] };
  }
  if (missing.length) return { outcome: 'incomplete', reopen: [], byHand, missing, small };
  return { outcome: 'done', reopen: [], byHand, missing, small };
}

// A limit or a dead sign-in won't change by trying again, so the run ends there. Anything else gets one more try first.
export const worthGoingOn = (builder) => !builder || (!['limit', 'sign-in'].includes(builder.cause) && builder.stops < 2);

// ---------- 5. Did Claude change its own rules or switch off a test? ----------

const SWITCHED_OFF = /\b(it|test|describe|context|suite)\.(skip|only|todo|fixme)\b|\bx(it|describe|test)\s*\(|@(Disabled|Ignore)\b|pytest\.mark\.(skip|skipif|xfail)|\bt\.Skip(Now|f)?\(/;

export function prFindings(files, config) {
  const findings = [];
  const rules = files.flatMap((f) => [f.filename, f.previous_filename]).filter((name) => name && isProtected(name, config));
  if (rules.length) findings.push(`changes the build rules: ${[...new Set(rules)].join(', ')}`);
  const removed = files.filter((f) => f.status === 'removed' && isTestFile(f.filename, config)).map((f) => f.filename);
  if (removed.length) findings.push(`deletes tests: ${removed.join(', ')}`);
  const off = files
    .filter((f) => isTestFile(f.filename, config))
    .filter((f) => (f.patch ?? '').split('\n').some((line) => line.startsWith('+') && SWITCHED_OFF.test(line)))
    .map((f) => f.filename);
  if (off.length) findings.push(`switches tests off: ${off.join(', ')}`);
  const unseen = files.filter((f) => isTestFile(f.filename, config) && f.status !== 'removed' && f.changes > 0 && f.patch === undefined).map((f) => f.filename);
  if (unseen.length) findings.push(`has test changes too big to check: ${unseen.join(', ')}`);
  return findings;
}

// ---------- 6. What needs you? ----------

export function needsYou(snapshot, builder = {}) {
  const list = [];
  const tell = (key, what, action, url) => list.push({ key, what, action, url });
  for (const feature of snapshot.features) {
    const { number, title, html_url: url, pr, memory } = feature;
    const stage = featureStage(feature);
    if (stage === 'waiting-for-approval') tell(`plan:${number}`, `Plan ready: ${title}`, 'Read it. To start, add the label `approved`.', url);
    if (stage === 'approved-by-robot') tell(`robot:${number}`, `Plan not approved by you: ${title}`, 'A person did not add that label. Take it off, and add it yourself if you agree.', url);
    if (stage === 'plan-changed') tell(`changed:${number}:${memory.approvedAt}`, `Plan changed after your OK: ${title}`, 'Read it again. If it is fine, take off `approved` and add it back.', url);
    if (stage === 'no-stories') tell(`empty:${number}`, `No stories in: ${title}`, 'Run /kit-plan for it, or close it.', url);
    if (stage === 'pr-closed') tell(`closed:${pr.number}`, `You closed the pull request: ${title}`, 'Reopen it to go on, or close the feature.', pr.html_url);
    if (stage === 'pr-missing') tell(`missing:${number}`, `All stories are closed but there is no pull request: ${title}`, 'Reopen the last story to go on, or close the feature.', url);
    if (stage === 'test-stuck') tell(`test:${number}:${memory.askedAt}`, `The final test is stuck: ${title}`, 'Read the last comment and reply there.', url);
    if (stage === 'waiting') tell(`done:${pr.number}:${pr.headSha}`, `Finished: ${title}`, 'Try it. Then approve and merge, or comment what to change.', pr.html_url);
    for (const story of feature.stories.filter((s) => s.state === 'open' && has(s, LABEL.needsYou))) {
      tell(`story:${story.number}:${story.memory?.askedAt}`, `Question on: ${story.title}`, 'Reply on the story. Work goes on after your reply.', story.html_url);
    }
  }
  if (snapshot.mainRed) tell('main-red', 'The checks on main are failing', 'Building has stopped. Open the failed run.', snapshot.mainRed);
  if (builder && (builder.stops >= 3 || builder.cause === 'sign-in')) {
    tell(`builder:${builder.cause}:${builder.since}`, 'The builder keeps stopping', builder.text, builder.url);
  }
  return list;
}
