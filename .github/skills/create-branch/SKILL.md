---
name: create-branch
description: "plainworks: Create a change-named kbukum/ branch from an up-to-date main when starting new work."
---

# Create a branch

1. Check `git status`. Uncommitted edits follow you onto the new branch, so confirm they belong to it.
2. Branch from an up-to-date base:

   ```bash
   git fetch origin --prune
   git switch -c kbukum/<change> origin/main
   ```

   Only when the request says to stack on another branch, use `origin/<base-branch>` instead.
3. Name the change, not the process: a short kebab-case outcome such as `kbukum/channel-sse-reconnect`. No plan, step, batch, or session names.

## Acceptance

The branch exists on a fresh base, and nothing is committed, pushed, or opened as a PR by this skill.
