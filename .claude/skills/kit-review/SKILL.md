---
name: kit-review
description: Judges one story's diff against its "Passes when" lines, reading only. Started by the builder workflow after the checks have passed.
disable-model-invocation: true
argument-hint: "<story number>"
---

# Review story $ARGUMENTS

You did not write this code. Someone else did, and says it is finished. Find out whether that is true.

Read `.kit-run/story.md`, `.kit-run/diff.txt`, `.kit-run/checks.txt` and `docs/app-rules.md`. If `.kit-run/owner-said.md` exists, the owner's later words win over the story. Open other files when the diff alone doesn't settle a question. The builder's "Proof" comment is a claim, not evidence.

**Every line.** Number the "Passes when" lines from 1, in order, and give each one a verdict:

- `met`: you can point to the code that does it and to a test that would fail without it. Give both, as file and line.
- `not_met`: it is missing, partly done, or done differently from what the line says. Say what is missing.
- `cannot_tell`: only the running app can show it. Say what to look for.

A placeholder, made-up data where real data belongs, or a screen that nothing leads to is `not_met`, even if the file exists and the test is green. A test that would pass even if the feature were broken does not count.

**Problems.** Report a problem only if it would make a line fail for a real user, lose or leak data, break an app rule, let someone see or do what they shouldn't, if a check was silenced in the code (`eslint-disable`, `@ts-ignore`, `@Suppress`) without a good reason next to it, or if the diff does something the story did not ask for. Say what is wrong, where, and what happens because of it. Before you report one, look for the code that might already prevent it. Leave out style, names and ideas for later. An empty list is a good answer.
