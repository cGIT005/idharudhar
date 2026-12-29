---
name: kit-setup
description: Sets up a new product repository so Claude can build in it unattended, and proves that the locks hold. Run once per repository, with the owner present.
disable-model-invocation: true
---

# Set up the repository

Do this with the owner present. The goal is an almost empty app that already builds, passes its checks, runs at a test address and sits behind locks that were tried. Problems with accounts, keys and deploys show up here, while the app is ten lines long.

## 1. Learn what is being built

Read the product documents the owner points to. Ask only what changes the setup, a few questions at a time: which kind of app, where it runs, what it must connect to, and what it may cost per month. Propose the simplest set of tools that does the job, with one line of reason each, and wait for a yes. Write the choices in `docs/decisions.md`.

Fill `docs/app-rules.md` with at most 20 rules from the product and legal documents. Every rule must be something a test or a reader can check.

## 2. Try the risky parts first

List what could sink the plan: an outside service, a permission, a store policy, a price, a phone feature. Try each one for real with the smallest possible script and write down what happened. If one fails, stop and tell the owner before anything is built on it.

## 3. Build the empty app

Build the thinnest version that goes from screen to server to database and back. Add one real test of each kind the app will need, including one that opens the running app in a browser or an emulator. Fill in `kit/config.json`: `install`, `checks`, `start`, and make sure `protected` covers every file that decides what counts as a pass: the settings and ignore files of the test, type and lint tools. Use the tools' own commands in `checks`, not `package.json` scripts, because a script can be changed without anyone noticing.

If the checks need more than Node (Java, an emulator, a database), add the steps to `.github/workflows/checks.yml` and to the "Get the machine ready" step in `builder.yml`.

Break each check on purpose once and see it go red. A check that can't fail proves nothing. Let browser and phone tests give up after a few seconds: every new test fails once on purpose, and half a minute for each adds up.

## 4. Put it on GitHub

Commit and push to main, and wait for the "checks" run to be green. Then run `node kit/setup.mjs`. It lists what is missing. The owner does these two alone, because they involve a sign-in and a secret:

- install the Claude app on this repository: https://github.com/apps/claude
- run `claude setup-token`, and save the result as the secret `CLAUDE_CODE_OAUTH_TOKEN` under the repository's Settings, Secrets and variables, Actions

Never ask for the token in the chat. Then run `node kit/setup.mjs --apply`.

A private repository on GitHub's free plan gets no locks. For a trial with a throwaway app that is fine: tell the owner and skip step 5. Never start a real app without them.

## 5. Try to break the locks

Run `node kit/prove.mjs`. It pushes to main and opens a bad pull request to see GitHub refuse both. Show the owner the six lines. If one says BROKEN, fix it before going on.

## 6. Put the empty app at a test address

Deploy it to a test address, never to the public one, and open it there. Real deploys find problems that no local check can. Write the address and the deploy command in `docs/decisions.md`.

## Finish

Tell the owner in a few lines: the test address, the six results, what is still open, and that the next step is `/kit-plan` with the first feature. Leave `turnsPerRun` at 1 until one whole feature has been merged.
