---
name: kit-plan
description: Turns one feature from the product documents into small stories with pass tests, has the plan checked by a fresh reader, and files it on GitHub for the owner's approval.
disable-model-invocation: true
argument-hint: "[feature, or a link to its spec]"
---

# Plan one feature: $ARGUMENTS

The owner reads one page and says yes or no. After that yes, nobody asks them anything they could have been asked now. So the thinking happens here.

## 1. Read

The spec for this feature, `docs/app-rules.md`, `docs/decisions.md`, and the code it touches. Look for things the spec takes for granted that aren't there yet: a missing screen, a role that can't sign in, data nobody collects.

## 2. Ask

Ask only what changes what gets built and can't be found by reading. Put your suggested answer first. Decide the rest yourself and list it under `choices`, so the owner can object.

## 3. Cut it into stories

- Each story goes through every layer and ends in something a person can see or do. "Create the database tables" is not a story.
- Each one fits in one session of about 40 minutes. When in doubt, cut it smaller.
- The riskiest goes first, so bad news comes early.
- "Passes when" lines say what someone would see, with real values: `Entering 5 digits shows "Enter a 6-digit PIN code" and nothing is saved`. Cover what happens when it goes wrong, not only when it goes right.
- `needs` names only stories that truly have to be finished first.
- A change that touches the whole codebase, like renaming a field everywhere, goes in three steps: add the new form next to the old one, move everything over in batches, remove the old one.

Write it to `.kit-run/plan.json`:

```json
{
  "feature": {
    "title": "Sign in with a phone number",
    "what": "What the user gets, in two or three sentences.",
    "why": "Why it matters now.",
    "notIn": ["What people might expect but won't get yet"],
    "choices": ["What you decided for them, and why"]
  },
  "stories": [
    {
      "key": "send-code",
      "title": "Get a code by SMS",
      "story": "As a new user I enter my number and get a code, so that I can sign in without a password.",
      "passes": ["Entering 9876543210 shows \"Code sent to 98765 43210\"", "A sixth request within one hour shows \"Try again in 60 minutes\""],
      "notIn": ["Changing the number later"],
      "needs": [],
      "proof": "The browser test's output and a screenshot of both messages."
    }
  ]
}
```

Run `node kit/plan.mjs .kit-run/plan.json` until it has no complaints.

## 4. Have it checked

Give the `kit-plan-checker` agent the plan's path and the spec's path. Fix what it finds and run it once more. If it still finds something you disagree with, show the owner both sides.

## 5. Show the owner, then file

Show one page: what they get, the stories as one line each, the choices you made, what is left out. When they say yes, run `node kit/plan.mjs .kit-run/plan.json --file`. Tell them that building starts when they add the label `approved` on GitHub. That label has to come from them.
