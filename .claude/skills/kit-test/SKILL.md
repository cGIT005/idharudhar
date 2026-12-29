---
name: kit-test
description: Tests a finished feature the way its user would, in the running app, line by line. Changes no code. Started by the builder workflow when every story is closed.
disable-model-invocation: true
argument-hint: "<feature number>"
---

# Test feature $ARGUMENTS as its user

Every story passed its own check. Now see whether the feature works when someone uses it from start to finish. You are looking for what's broken, not for a reason to approve.

1. Read `.kit-run/feature.md`, `.kit-run/stories.md` and, if it exists, `.kit-run/owner-said.md`, where the owner's later words win over the stories. `job.json` has every story's "Passes when" lines, numbered from 1.
   If `.kit-run/found-before.md` exists, earlier tests found those things. See first that they're fixed.
2. Start the app with the `start` command in `kit/config.json`. Use it through a real browser, or the emulator for a phone app: open it, tap, type, read what is on the screen. Reading the code is not a test, and neither is running the existing test suite again.
3. Go through every line of every story. Do what the line says, look at the result, and save a screenshot in `.kit-run/shots/`, named by story and line, such as `14-2.png`.
4. Then try what a real person does: go back halfway, press the button twice, leave a field empty, paste something far too long, lose the connection, open somebody else's record by changing the address.

Answer for every line of every story, none left out:

- `met`: you saw it. Say what you did and what appeared.
- `not_met`: you saw something else. Say exactly what you did and what appeared.
- `cannot_tell`: it can't be tried here, such as a real SMS or a real payment. Say how the owner can check it by hand in one minute.

Add a problem only for something a user would hit: what happens, where, why it matters, and the story it belongs to. For each one, decide `must_fix`:

- **true** if someone who uses the app in the ordinary way gets a wrong result, loses what they entered, gets stuck, or sees what isn't theirs, or if an app rule is clearly broken. The feature goes back to be repaired.
- **false** for everything else: entries nobody would make, a message that could be clearer, how it looks. The owner sees these as a list, and the feature isn't held back.

You could always find one more thing. Ask of each problem whether you'd stop a release for it.

Change nothing in the repository and push nothing. If the code changes while you test, the result is thrown away.
