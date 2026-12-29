---
name: create-pr
description: "plainworks: Open a draft pull request using the repository template; only when explicitly asked."
---

# Create a pull request

Only when explicitly asked, and always as a draft.

1. Confirm the branch is committed and pushed (`git status --short` is clean). The base is `main`, or the parent branch for a stacked change.
2. Read `git diff <base>...HEAD` for its shape and check it against the [Definition of Done](../../engineering.md#definition-of-done). Run the [review](../review/SKILL.md) skill first if it may not hold.
3. Fill every section of the [PR template](../../PULL_REQUEST_TEMPLATE.md) in a body file, then:

   ```bash
   gh pr create --draft --base <base> --title "<conventional title>" --body-file <path>
   ```

## Acceptance

- A reviewer understands the change from the description: what changed and why, grouped by concern, not file by file or commit by commit.
- Testing and checklist boxes are ticked only for what actually ran and holds. Never fabricate output.
- Breaking changes say what was redesigned and removed; each changed package's [note](../../../.changeset/README.md) still fits.
- App-visible changes name the flows checked and what changed visually.
- Other repositories are linked by full URL. No reviewers or Copilot review unless asked. Report the PR URL.
