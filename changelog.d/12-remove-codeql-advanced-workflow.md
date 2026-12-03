- **The advanced CodeQL workflow is gone.** `.github/workflows/codeql.yml` was an
  advanced setup in a repository whose default setup is enabled, and GitHub
  refuses to process those analyses: every `Analyze (…)` job failed with
  "CodeQL analyses from advanced configurations cannot be processed when the
  default setup is enabled", a red check on every pull request that never
  described a finding. The default setup is configured with **no languages**, so
  the repository now uploads no CodeQL analysis at all — the checks disappear
  rather than pass. `docs/CURRENT-STATE.md` records the state and the steps that
  turn JavaScript/TypeScript, Java/Kotlin, Swift and Actions scanning back on,
  so the lost coverage is a decision rather than an accident (Neo690, #12).
- The iOS workflow's `push` filter named `ios-shell`, a branch nothing publishes
  from; it goes with the same cleanup (Neo690, #12).
