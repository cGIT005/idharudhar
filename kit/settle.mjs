// Records what one turn achieved. Claude never marks its own work as done: this script does,
// and only from the clean-copy checks and a second Claude's line-by-line verdict.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { LABEL, api, apiAll, comment, dropLabel, gh, git, has, isRobot, loadConfig, readRun, readState, repoName, runLink, tickAll, writeState } from './lib.mjs';
import { judgeFeature, judgeStory, whyItStopped } from './rules.mjs';
import { askYou, loadFeature } from './snapshot.mjs';

const config = loadConfig();
const job = readRun('job.json');
const verify = readRun('verify.json');
const link = runLink();
const seeRun = link ? `\n\n[Open the run](${link})` : '';
const answer = (name) => { try { return JSON.parse(process.env[name] || 'null'); } catch { return null; } };
const log = existsSync(process.env.CLAUDE_LOG ?? '') ? readFileSync(process.env.CLAUDE_LOG, 'utf8') : '';
const bullets = (list) => list.map((f) => `- ${f}`).join('\n');
const { triesPerStory } = config.limits;

const feature = loadFeature(api('GET', `issues/${job.feature}`));
let stopped = null;

if (job.kind === 'story') settleStory();
if (job.kind === 'change' || job.kind === 'refresh') settleBranch();
if (job.kind === 'test') settleTest();

if (stopped) {
  // A run that broke down says nothing about the story, so it does not use up one of its tries.
  // Whether the next turn still starts is up to status.mjs, which remembers how often this happened in a row.
  console.log(`::warning title=The builder stopped::${stopped.text}`);
  writeFileSync('.kit-run/stopped.json', JSON.stringify({ ...stopped, url: link }));
}

function settleStory() {
  const issue = api('GET', `issues/${job.number}`);
  const comments = apiAll(`issues/${job.number}/comments`);
  const memory = readState(comments);
  const asked = comments.findLast((c) => c.id > job.lastComment && isRobot(c) && /<!-- kit-ask -->/.test(c.body));
  const result = judgeStory({
    lines: job.lines, asked: Boolean(asked), buildFailed: process.env.BUILD_OUTCOME === 'failure',
    pushed: Boolean(verify?.head) && verify.head !== job.headAtStart, verify,
    hasPr: feature.pr?.state === 'open', review: answer('REVIEW'), log,
  });
  dropLabel(job.number, LABEL.building);

  if (result.outcome === 'stopped') { stopped = result.why; return; }
  if (result.outcome === 'ask') {
    memory.askedAt = asked.created_at;
    writeState(job.number, memory, 'Waiting for your reply.');
    api('POST', `issues/${job.number}/labels`, { labels: [LABEL.needsYou] });
    return;
  }
  if (result.outcome === 'done') {
    Object.assign(memory, { doneSha: verify.head, unproven: result.unproven, tries: 0 });
    writeState(job.number, memory, 'Done.');
    api('PATCH', `issues/${job.number}`, { body: tickAll(issue.body), state: 'closed', state_reason: 'completed' });
    const later = result.unproven.length ? `\n\nLine ${result.unproven.join(', ')} can only be seen in the running app. The final test covers it.` : '';
    comment(job.number, `Done at ${verify.head.slice(0, 7)}. All checks passed on a clean copy, and the reviewer found every line met.${later}${seeRun}`);
    updatePr();
    return;
  }
  const tries = (memory.tries ?? 0) + 1;
  memory.tries = tries;
  if (tries >= triesPerStory) {
    askYou(job.number, memory, `**This needs you.** ${tries} tries did not get this story done. What is still wrong:\n\n${bullets(result.findings)}\n\nReply with what to do: change the story, leave a line out, or how to solve it.${seeRun}`);
  } else {
    comment(job.number, `Try ${tries} of ${triesPerStory} is not done yet:\n\n${bullets(result.findings)}${seeRun}`);
  }
  writeState(job.number, memory, `Tries so far: ${tries}.`);
}

function settleBranch() {
  const failed = process.env.BUILD_OUTCOME === 'failure';
  const { memory } = feature;
  if (!verify || (failed && !verify.ok)) { stopped = whyItStopped(log); return; }
  const problems = [
    ...(verify.behind ? ['The branch still misses changes from main.'] : []),
    ...verify.touchedRules.map((f) => `It changed a file only you may change: ${f}`),
    ...verify.checks.filter((c) => !c.ok).map((c) => `The "${c.name}" check failed:\n\n\`\`\`\n${c.tail}\n\`\`\``),
    ...(job.kind === 'change' && verify.head === job.headAtStart ? ['Nothing was changed.'] : []),
  ];
  if (problems.length === 0) {
    memory.testTries = 0;
    if (job.kind === 'change') memory.changeTakenAt = job.changeAsked;
    writeState(job.feature, memory, job.kind === 'change' ? 'Your change is in. The whole feature is tested again next.' : 'Brought up to date with main. The feature is tested again next.');
    if (has(feature.pr, LABEL.needsYou)) dropLabel(feature.pr.number, LABEL.needsYou);
    updatePr();
    return;
  }
  tryAgainOrAsk(memory, problems, job.kind === 'change' ? 'The change you asked for is not in yet' : 'The branch is not up to date with main yet');
}

function settleTest() {
  const { memory } = feature;
  git(['fetch', '-q', 'origin', job.branch]);
  const result = judgeFeature({
    stories: feature.stories.filter((s) => s.state_reason !== 'not_planned'), verdict: answer('TEST'),
    headBefore: job.headAtStart, headAfter: git(['rev-parse', 'FETCH_HEAD']), log,
  });
  if (result.outcome === 'stopped') { stopped = result.why; return; }
  if (result.outcome === 'again') {
    for (const { number, findings } of result.reopen) {
      comment(number, `The final test found this:\n\n${bullets(findings)}${seeRun}`);
      api('PATCH', `issues/${number}`, { state: 'open' });
      const memory = readState(apiAll(`issues/${number}/comments`));
      writeState(number, Object.assign(memory, { baseSha: null, tries: 0 }), 'Reopened by the final test.');
    }
    tryAgainOrAsk(memory, result.reopen.map(({ number, findings }) => `#${number}: ${findings.length} thing${findings.length > 1 ? 's' : ''} to fix`), 'The final test did not pass');
    return;
  }
  if (result.outcome === 'incomplete') {
    tryAgainOrAsk(memory, result.missing.map((m) => `#${m.story} line ${m.line} was not tested: ${m.text}`), 'The final test skipped something');
    return;
  }
  updatePr(result, answer('TEST'));
  const stillDraft = feature.pr.draft && gh(['pr', 'ready', String(feature.pr.number), '--repo', repoName()]).code !== 0;
  const told = comment(feature.pr.number, `The whole feature passed its final test. Try it, then approve and merge. Or comment here what to change.${stillDraft ? '\n\nGitHub still calls it a draft, so press "Ready for review" before you merge.' : ''}`);
  Object.assign(memory, { testedSha: job.headAtStart, testedAt: told.created_at, testTries: 0 });
  writeState(job.feature, memory, 'The whole feature passed its final test.');
  api('POST', `issues/${feature.pr.number}/labels`, { labels: [LABEL.needsYou] });
}

function tryAgainOrAsk(memory, problems, headline) {
  memory.testTries = (memory.testTries ?? 0) + 1;
  if (memory.testTries >= triesPerStory) {
    askYou(job.feature, memory, `**This needs you.** ${headline}, after ${memory.testTries} tries:\n\n${bullets(problems)}\n\nReply here with what to do.${seeRun}`);
  } else {
    comment(job.feature, `${headline} (try ${memory.testTries} of ${triesPerStory}):\n\n${bullets(problems)}${seeRun}`);
  }
  writeState(job.feature, memory, `${headline}. Tries so far: ${memory.testTries}.`);
}

// The pull request text is written from the recorded results, not by the builder.
function updatePr({ byHand = [], small = [] } = {}, tested = null) {
  if (!feature.pr) return;
  const proof = new Map((tested?.lines ?? []).map((l) => [`${l.story}/${l.line}`, l]));
  const now = apiAll(`issues/${job.feature}/sub_issues`);
  const rows = now.map((s) => `- [${s.state === 'closed' ? 'x' : ' '}] ${s.title} (#${s.number})`);
  const seen = now.flatMap((s) => (job.stories.find((j) => j.number === s.number)?.lines ?? []).map((line, i) => {
    const p = proof.get(`${s.number}/${i + 1}`);
    return p ? `- **${line}** ${p.verdict === 'met' ? '' : 'Check this by hand. '}${p.evidence}` : null;
  }).filter(Boolean));
  const body = [
    `Closes #${job.feature}`, `## What you get\n\n${rows.join('\n')}`,
    ...(byHand.length ? [`## Check these yourself before you merge\n\n${bullets(byHand.map((b) => `${b.text} (#${b.story}). ${b.why}`))}`] : []),
    ...(small.length ? [`## Small things the test noticed\n\n${bullets(small.map((p) => `${p.what} (${p.where})`))}\n\nThey don't hold this back. Comment here if you want one changed.`] : []),
    `## State\n\n${tested ? 'Finished. The whole feature was tested as a user would use it.' : 'Being built. Not ready to merge.'}${seeRun}`,
    ...(seen.length ? [`<details><summary>What the tester did, line by line</summary>\n\n${seen.join('\n')}\n\nThe screenshots are at the bottom of the run, under Artifacts.\n\n</details>`] : []),
  ].join('\n\n');
  api('PATCH', `pulls/${feature.pr.number}`, { body });
}
