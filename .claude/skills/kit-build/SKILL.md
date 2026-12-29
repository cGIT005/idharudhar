---
name: kit-build
description: Builds one story, makes one change the owner asked for, or brings a feature branch up to date with main. Started by the builder workflow.
disable-model-invocation: true
argument-hint: "story|change|refresh <number>"
---

# Build: $ARGUMENTS

A script picked this work, put you on the right branch and wrote what you need into `.kit-run/`. When you stop, a script takes what you pushed, runs every check on a clean copy, and gives the result to a second Claude that reads your diff against the story. So what counts is what is pushed, not what you say about it.

## Read first

- `.kit-run/job.json`: the kind of work, the branch, and whether main was merged in (`merge`)
- `.kit-run/story.md`: the story and every earlier comment. If an earlier try failed, the reasons are there. Start with them.
- `.kit-run/feature.md`, and `.kit-run/owner-said.md` if it exists. The owner's later words win over the story.
- `docs/app-rules.md`, `docs/decisions.md`, then the code you will touch

If `merge` is "has conflicts", solve them first, keeping what both sides meant, and commit. If that happened, or if `.kit-run/install-failed.txt` exists, run `node kit/check.mjs --install` and repair whatever stops it. Then run `node kit/check.mjs`. If something fails before you have changed anything, find out why first.

## A story

1. Take the "Passes when" lines one at a time. Write the test, see it fail for the right reason, then write the code, and see it pass. A test you never saw fail may be testing nothing.
2. Test through the outside of the app: what a user or a caller sees. Don't test a stand-in you wrote yourself.
3. Each time `node kit/check.mjs` passes, commit and push. A run can be cut off at any moment, and only pushed work survives.
4. If the feature has no pull request yet, open a draft from this branch to main with `gh pr create --draft`. Its text is written by a script later, so one line is enough.
5. Look at your own diff once, as a stranger. Take out leftovers, debug lines, and anything the story did not ask for.
6. Post one comment on the story, titled "Proof": for each "Passes when" line, the test's name and what it printed. If a line can only be seen in the running app, say so.

Leave the story open and its boxes unticked. The script does that when the work holds up.

## A change

Do what `.kit-run/owner-said.md` asks since the last test, with a test for each point. Commit and push. Then comment on the pull request, in plain words, what is different now.

## A refresh

Main has moved, and the merge is already on this branch. Get the checks green and push.

## When to stop and ask

Stop when going on would mean guessing at something the owner would care about:

- the story contradicts itself, an app rule, or how the app works now
- it needs money, an account, a key, a new outside service, or real people's data
- something would be hard to undo: deleting data, a public address, a message to real users
- one of the rules you work under is in the way, or a test looks wrong

Push what is good. Then post one comment on the story: what you found, two or three ways to go, which one you would take and why. End it with this line, which tells the script that you are waiting:

`<!-- kit-ask -->`

For anything smaller, choose, go on, and add a line to `docs/decisions.md`.

## Not allowed, and why

Changing, skipping or deleting a test to get to green, because then green means nothing. Editing the "Passes when" lines, because the owner approved them. Touching the files under `protected` in `kit/config.json`, because they are how the owner can trust the rest. All three are caught later and cost the story one of its tries.
