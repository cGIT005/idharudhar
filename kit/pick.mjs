// Chooses the next piece of work. No Claude involved: the same facts always give the same answer.
//   node kit/pick.mjs --look   how many turns this run should take (also reads your replies)
//   node kit/pick.mjs          the next piece of work, for one turn
import { LABEL, ROBOT, api, apiAll, branchOf, dropLabel, git, isOurs, loadConfig, output, passLines, readState, repoName, saveRun, section, speaksForOwner, writeState } from './lib.mjs';
import { nextItem } from './rules.mjs';
import { takeSnapshot } from './snapshot.mjs';

const config = loadConfig();
const look = process.argv.includes('--look');
const snapshot = takeSnapshot({ write: true });
const item = nextItem(snapshot, config);

if (look) {
  const turns = item.kind === 'none' ? [] : Array.from({ length: config.limits.turnsPerRun }, (_, i) => i + 1);
  output({ turns });
  console.log(item.kind === 'none' ? `Nothing to do: ${item.reason}` : `Next: ${item.kind} #${item.number} ${item.title}. Turns this run: ${turns.length}.`);
  process.exit(0);
}

output({ kind: item.kind, number: String(item.number ?? ''), feature: String(item.feature ?? ''), branch: item.feature ? branchOf(item.feature) : '' });
if (item.kind === 'none') {
  console.log(`Nothing to do: ${item.reason}`);
  process.exit(0);
}

// Only one builder runs at a time, so a story still marked as building was left behind by a run that died.
for (const left of apiAll(`issues?state=open&labels=${LABEL.building}`)) dropLabel(left.number, LABEL.building);

const branch = branchOf(item.feature);
git(['fetch', '-q', 'origin']);
const exists = git(['rev-parse', '--verify', '-q', `origin/${branch}`], { allowFail: true }).code === 0;
git(['checkout', '-q', '-B', branch, exists ? `origin/${branch}` : 'origin/main']);

const feature = snapshot.features.find((f) => f.number === item.feature);
const target = item.kind === 'story' ? feature.stories.find((s) => s.number === item.number) : feature;
const memory = item.kind === 'story' ? readState(apiAll(`issues/${item.number}/comments`)) : feature.memory;
if (item.kind === 'story') {
  // Without a branch nothing was ever pushed, so the story starts from main as it is now, not as it was at an earlier try.
  if (!memory.baseSha || !exists) {
    memory.baseSha = git(['rev-parse', 'HEAD']);
    writeState(item.number, memory, 'Building has started.');
  }
  api('POST', `issues/${item.number}/labels`, { labels: [LABEL.building] });
}

let merge = 'not needed';
if (item.kind !== 'test' && exists && git(['rev-list', '--count', `HEAD..origin/main`]) !== '0') {
  git(['config', 'user.name', 'claude[bot]']);
  git(['config', 'user.email', '41898282+claude[bot]@users.noreply.github.com']);
  merge = git(['merge', '--no-edit', 'origin/main'], { allowFail: true }).code === 0 ? 'done' : 'has conflicts';
}

const job = {
  ...item, branch, merge, lastComment: Math.max(0, ...apiAll(`issues/${item.number}/comments`).map((c) => c.id)),
  headAtStart: git(['rev-parse', 'HEAD']),
  baseSha: item.kind === 'story' ? memory.baseSha : git(['merge-base', 'HEAD', 'origin/main']),
  lines: passLines(target.body), pr: feature.pr?.number ?? null, changeAsked: feature.pr?.changeAsked ?? null,
  stories: feature.stories.map((s) => ({ number: s.number, title: s.title, state: s.state, lines: passLines(s.body) })),
};
saveRun('job.json', job);
// What Claude did can hold things the app keeps secret, so the full log is only written where nobody else can read it.
output({ job, merge, model: config.model, fullLog: String(api('GET', `/repos/${repoName()}`).private === true) });
saveRun('feature.md', `# ${feature.title} (#${feature.number})\n\n${feature.body}\n`);
saveRun('stories.md', feature.stories.map((s) => `# ${s.title} (#${s.number}, ${s.state})\n\n${s.body}\n`).join('\n---\n\n'));
if (item.kind === 'story') saveRun('story.md', `# ${target.title} (#${target.number})\n\n${target.body}\n\n## Earlier comments\n\n${talk(item.number)}\n`);
if (item.kind === 'test') {
  const before = feature.stories.flatMap((s) => apiAll(`issues/${s.number}/comments`).filter((c) => c.user?.login === ROBOT && c.body.startsWith('The final test found this:')).map((c) => `## ${s.title} (#${s.number}), ${c.created_at}\n\n${c.body}`));
  if (before.length) saveRun('found-before.md', `# What earlier tests of this feature found\n\n${before.join('\n\n')}\n`);
}
if (feature.pr) saveRun('owner-said.md', `# What the owner said on the pull request\n\nLater words win over the stories.\n\n${ownerSaid(feature.pr) || 'Nothing yet.'}\n`);
console.log(`${item.kind} #${item.number} "${item.title}" on ${branch}. Merge with main: ${merge}. Story: ${section(target.body, 'Story').split('\n')[0]}`);

function talk(number) {
  const words = apiAll(`issues/${number}/comments`).filter(isOurs).map((c) => `**${c.user.login}** (${c.created_at}):\n${c.body.replace(/<!--[\s\S]*?-->/g, '').trim()}`);
  return words.join('\n\n') || 'None.';
}

function ownerSaid(pr) {
  const all = [...apiAll(`issues/${pr.number}/comments`), ...apiAll(`pulls/${pr.number}/comments`), ...apiAll(`pulls/${pr.number}/reviews`).map((r) => ({ ...r, created_at: r.submitted_at }))];
  return all
    .filter((c) => speaksForOwner(c) && c.body?.trim())
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((c) => `- ${c.created_at}${c.path ? ` (on ${c.path})` : ''}: ${c.body.trim()}`)
    .join('\n');
}
