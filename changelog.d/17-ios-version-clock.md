- The **iOS version is stamped from the build clock** — `MARKETING_VERSION`
  `1.<days since 2026-01-01 UTC>.<minutes into that day>`, and
  `CURRENT_PROJECT_VERSION` the same instant counted in whole minutes — instead
  of `1.0.<run_number>` and `<run_number>`. The run counter starts at 1 for
  every repository and only moves when the CI runs, so a locally built IPA
  could carry a number above the published one for weeks: the phone then
  refuses the newer build as a downgrade, which is the same failure the
  desktop and Android shells had. `scripts/build-clock.mjs` holds the scheme
  once, the workflow reads it instead of `github.run_number`, and
  `qa:platform-contracts` fails if either number goes back to the counter.
