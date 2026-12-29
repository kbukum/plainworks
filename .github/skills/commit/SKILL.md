---
name: commit
description: "plainworks: Commit the authorized staged change with a concise Conventional Commit message; only when asked."
---

# Commit

1. Check `git status --short` and `git diff --cached`. Stage deliberately (`git add <paths>`); leave out unrelated edits, generated output, secrets, and `tmp/`.
2. Write one [Conventional Commit](https://www.conventionalcommits.org/en/v1.0.0/) subject (`feat`, `fix`, `docs`, `refactor`, `test`, `build`, `chore`, `ci`), imperative, under about 72 characters, scoped to the package when one fits: `feat(channel): add SSE reconnect with jittered backoff`. Add a short body only when the why is not obvious.
3. Keep one commit per branch: amend for follow-ups (`git commit --amend --no-edit`) unless told otherwise or the history is already shared.

## Acceptance

- The message describes the change as it now stands: no history, review or plan narration, step or PR numbers, or tool and session references, and no `Co-authored-by` or other trailers.
- Hooks pass. Never skip them or force-push; push only when authorized.
