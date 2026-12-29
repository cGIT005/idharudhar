// Turns a plan file into one feature and its stories on GitHub.
//   node kit/plan.mjs plan.json          check the plan and show it
//   node kit/plan.mjs plan.json --file   check it, then create the issues (safe to run again after a break)
import { readFileSync, writeFileSync } from 'node:fs';
import { LABEL, api, loadConfig } from './lib.mjs';
import { planProblems } from './rules.mjs';

const file = process.argv[2];
if (!file) { console.error('Give me the plan file: node kit/plan.mjs plan.json'); process.exit(2); }
const plan = JSON.parse(readFileSync(file, 'utf8'));
const problems = planProblems(plan, loadConfig().limits);
if (problems.length) {
  console.error(`This plan is not ready:\n${problems.map((p) => `- ${p}`).join('\n')}`);
  process.exit(1);
}
const { feature, stories } = plan;
const list = (items, none) => (items?.length ? items.map((i) => `- ${i}`).join('\n') : none);
const featureBody = [
  `### What you get\n\n${feature.what}`, `### Why\n\n${feature.why}`,
  `### Not in this feature\n\n${list(feature.notIn, 'Nothing was left out on purpose.')}`,
  `### Choices made for you\n\n${list(feature.choices, 'None.')}`,
].join('\n\n');
const storyBody = (s) => [
  `### Story\n\n${s.story}`, `### Passes when\n\n${s.passes.map((p) => `- [ ] ${p}`).join('\n')}`,
  `### Not in this story\n\n${list(s.notIn, 'Nothing was left out on purpose.')}`, `### Proof\n\n${s.proof}`,
].join('\n\n');

console.log(`${feature.title}: ${stories.length} stories`);
stories.forEach((s, i) => console.log(`${i + 1}. ${s.title}${s.needs?.length ? ` (after ${s.needs.join(', ')})` : ''}\n${s.passes.map((p) => `   - ${p}`).join('\n')}`));
if (!process.argv.includes('--file')) process.exit(0);

const wait = () => new Promise((done) => setTimeout(done, Number(process.env.KIT_PAUSE_MS ?? 1000)));
const save = () => writeFileSync(file, `${JSON.stringify(plan, null, 2)}\n`);
async function create(thing, body, label) {
  if (thing.number) return;
  const made = api('POST', 'issues', { title: thing.title, body, labels: [label] });
  Object.assign(thing, { number: made.number, id: made.id });
  save(); // so that a second run goes on from here instead of making doubles
  await wait();
}
await create(feature, featureBody, LABEL.feature);
for (const story of stories) {
  await create(story, storyBody(story), LABEL.story);
  if (!story.linked) {
    api('POST', `issues/${feature.number}/sub_issues`, { sub_issue_id: story.id });
    story.linked = true; save();
  }
}
for (const story of stories) {
  story.waits ??= [];
  for (const need of (story.needs ?? []).filter((n) => !story.waits.includes(n))) {
    api('POST', `issues/${story.number}/dependencies/blocked_by`, { issue_id: stories.find((s) => s.key === need).id });
    story.waits.push(need); save();
  }
}
console.log(`\nFiled as #${feature.number}. Building starts when you add the label "${LABEL.approved}" to it on GitHub.`);
