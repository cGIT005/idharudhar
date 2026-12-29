# Build kit for Claude Code

Scripts pick the work and judge it. Claude plans, builds, reviews and tests. You approve plans and merge.

## Start

1. Make an empty private repository on GitHub and clone it.
2. Copy everything from this kit into it, including the folders that start with a dot.
3. Open the folder in Claude Code and type `/kit-setup`.

Your computer needs Node 18 or newer and the GitHub command line tool, signed in (`gh auth login`). The locks on main need GitHub Pro or higher when the repository is private. A trial with a throwaway app can do without them. A public repository has them for free.

## Who starts what

| You type | What it does |
|---|---|
| `/kit-setup` | Once per repository: an empty app that builds, passes its checks and runs, plus the locks |
| `/kit-plan <feature>` | One feature into small stories, checked and filed on GitHub |
| `/kit-learn <feature>` | After a merge: turns what went wrong into a check |

`/kit-build`, `/kit-review` and `/kit-test` are started by `.github/workflows/builder.yml`.

## What you press on GitHub

- Add the label `approved` to a feature: building starts.
- Reply where the label `needs-you` is: work goes on.
- Approve and merge a finished pull request, or comment what to change.

The issue called "Status" shows where everything stands and mentions you when something new needs you. To start a run by hand, open Actions, builder, Run workflow.

## The dials, in `kit/config.json`

| Setting | Means | Starts at |
|---|---|---|
| `model` | Which Claude builds, reviews and tests. Without it, GitHub's runs would get a smaller one than your own sessions | `opus` |
| `turnsPerRun` | The most pieces of work in one run. A run plans for all approved work, so one start carries a whole feature through. With 1, you can look at each piece before the next one starts, but GitHub's clock is often hours late with it | 24 |
| `triesPerStory` | Failed tries before it asks you | 3 |
| `featuresWaitingForYou` | Finished features that may wait before no new one starts | 2 |
| `quietHours` | Hours without progress before the Status page says so | 24 |

## Checking the kit itself

`node --test kit/test/*.test.mjs` plays the whole loop against a stand-in for GitHub. Run it after any change to the kit.
`node kit/prove.mjs` tries to break the locks on the real repository. It tries nothing when they are not there.

## Where the ideas come from

Written from scratch, with ideas from Anthropic's Claude Code documentation and its write-ups on long-running agents, [Superpowers](https://github.com/obra/superpowers), [Matt Pocock's skills](https://github.com/mattpocock/skills), [CCPM](https://github.com/automazeio/ccpm), [ECC](https://github.com/affaan-m/everything-claude-code), GSD, [Spec Kit](https://github.com/github/spec-kit) and [Autonomous Delivery](https://github.com/Mgabr90/autonomous-delivery).
