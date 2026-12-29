---
name: fix-reviews
description: "plainworks: Evaluate PR review comments and fix valid patterns across the affected change; only when asked."
---

# Fix reviews

Only when explicitly asked. Treat each comment as a sample of a class of problem and fix every instance.

1. **Gather** reviews, inline comments, and unresolved threads for the PR:

   ```bash
   gh pr view <n> --json number,url,reviews,comments
   gh api repos/{owner}/{repo}/pulls/<n>/comments --paginate
   gh api graphql -f query='query($owner:String!,$repo:String!,$pr:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$pr){reviewThreads(first:100){nodes{id isResolved comments(first:20){nodes{path body}}}}}}}' -F owner=<owner> -F repo=<repo> -F pr=<n>
   ```

2. **Judge** each against the [engineering standard](../../engineering.md), not the reviewer. Reject a suggestion that conflicts with it, and say why in your report.
3. **Sweep** the change set for the whole pattern (a missing timeout, an unchecked `as`, a reinvented `std` owner), including pre-existing instances in the touched files and their close callers. Fix root causes; change behavior test-first.
4. **Validate** with the [validate](../validate/SKILL.md) skill, usually `bun run verify --filter='...[origin/main]'`.
5. **Publish only when authorized:** [commit](../commit/SKILL.md), push, then resolve the fixed threads with `resolveReviewThread`. Never post replies under the maintainer's name.

## Acceptance

Every valid pattern is fixed and validated; rejected or undecided threads stay open and are reported; a thread is resolved only after its fix is on the remote.
