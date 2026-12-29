---
name: kit-learn
description: Turns mistakes that came back into checks, so they can't happen again, and removes rules that no longer earn their place. Run after a feature is merged, with the owner present.
disable-model-invocation: true
argument-hint: "[feature number]"
---

# Learn from feature $ARGUMENTS

Read the feature, its stories and their comments on GitHub: failed tries, final-test findings, questions to the owner, and what the owner asked to change. Look for what came up twice, or cost a whole try once.

For each one, take the strongest fix that is cheap enough, in this order:

1. a check that fails by itself: a test, a lint rule, a type
2. a better plan: a kind of "Passes when" line that was missing, added to `/kit-plan`
3. one line in `docs/app-rules.md`, `docs/decisions.md` or `CLAUDE.md`

Then look the other way. Which rule, check or instruction caught nothing and only cost time? Propose taking it out. `CLAUDE.md` stays under 40 lines.

Show the owner a short list: what kept going wrong, the fix, the file. Make the ones they agree with on a branch and open a pull request. It changes the rules, so the "rules-guard" check will be red, and only the owner can let it through.

If the last feature went from approval to merge with no more than one failed try, suggest raising `turnsPerRun` in `kit/config.json`: 1, then 3, then 8. If one went badly, suggest going back down.
