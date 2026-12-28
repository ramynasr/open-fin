# Open Fin agent workflow

Apply these project rules to planning, builds, independent reviews and final verification.
Include them in autoship policies and delegated briefs, including on resume.

## Local checks and CI

- Use the repository's pnpm scripts, one command at a time per checkout. Keep the default
  worker counts. Run typecheck and lint, plus `pnpm db:check` for schema or migration changes.
- Run only the affected tests once locally. Select specific files with `pnpm test:quick <file>`
  or `pnpm test <file>`. For UI changes, use `pnpm e2e <spec> --project=desktop` or the affected
  device. Expand a check only to investigate a specific failure.
- Reviewers use the builder's results and CI. Run a focused check only to resolve a review
  question. Leave full suites to GitHub Actions throughout the run, including preflight and
  final verification, unless the user explicitly requests a local full run.
- Require independent approval and green CI `gates` at the PR head before merging. Verify the
  merged commit using CI on `main`. A missing, cancelled or failed result cannot establish
  success. Tag only a verified commit when tagging is in scope.

## Review and scope

1. Review the whole change once. Send all blocking findings together for one correction pass.
2. Review the corrections and their effects. If any blocker remains or a new one appears,
   stop that PR and escalate to the owner with the evidence, unresolved risk and smallest
   proposed fix. Leave it unmerged and continue independent work. Changing reviewer,
   rebasing or opening a replacement PR does not reset the two-round limit.
3. Record unrelated findings and nonblocking improvements in the run's follow-up notes.
   Include the location, impact, reproduction or evidence, and any existing issue link.
   Summarize them at handoff for a separate run. Do not start another round or expand
   the current PR for them. A regression caused by this change stays in scope.
