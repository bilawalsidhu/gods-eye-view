# Repository hygiene

What the repository keeps in Actions, Releases and Packages, what may be
deleted, and what must not be. Source history is never rewritten to reclaim
storage: a failed run is evidence about a commit, not debris.

Snapshot taken on 2026-12-03 at 22:10 UTC.

| Store           | Amount                                                                    |
| --------------- | ------------------------------------------------------------------------- |
| Workflow runs   | 794, from 2026-10-22 to 2026-12-03 (42 days)                              |
| Run conclusions | 615 success, 149 failure, 21 cancelled, 9 running                          |
| Artifacts       | 99 files, 34.1 MiB, oldest 2026-11-23                                     |
| Action caches   | 32 entries, 10.09 GiB (29 CodeQL trap caches, 3 `node-cache`)              |
| Releases        | `apk-latest` (1 asset, 21.4 MiB), `desktop-latest` (3 assets, 394.5 MiB), 415.9 MiB in total; `ios-latest` does not exist yet |
| Packages        | not readable with the current token (`read:packages` missing)              |

## Retention

GitHub keeps a workflow run's logs and artifacts for the repository's
**artifact and log retention** period and then deletes them; the run itself
stays in the list. The setting lives in **Settings → Actions → General →
Artifact and log retention**, and it has no REST endpoint for a user-owned
repository: `/repos/{owner}/{repo}/actions/artifact-retention` and
`/repos/{owner}/{repo}/actions/permissions/artifacts` both answer 404 here
(they exist for organizations). Set it there rather than deleting runs by hand.

- Keep **90 days**. The whole history above is 42 days old, so a 90-day window
  keeps everything and nothing needs to expire today.
- The oldest artifact is from 2026-11-23, ten days old: none is near expiry.
- Caches are ephemeral by design (they expire after 7 days without use); the 32
  present were last read on 2026-12-03, and 29 of them are CodeQL trap caches
  rather than build output. Deleting them by hand only makes the next CI run
  slower.

## What may be deleted

- **Cancelled runs older than 30 days.** They carry no verdict and a newer run
  supersedes them. This is now done by `.github/workflows/actions-cleanup.yml`
  rather than by hand — see below. There are 21 cancelled runs today, of which
  one is older than 30 days (the `iOS app` run of 2026-11-03); two artifacts
  belong to cancelled runs, 1.6 KB together.
- **A run older than the retention window**, once the window has passed.
- **A release**, only when it is a scratch release and none of the rolling tags.
  There is no such release now: the two that exist are the rolling ones, and
  `ios-latest` is created by the first signed IPA.

## What must not be deleted

- **Failed runs.** A failure is the only record of what a commit did: the
  `Compile the iOS shell` job fails whenever no macOS runner picks the job up,
  and that is a fact about the repository's health, not a run to hide.
- **Successful release runs** inside the retention window: they record which
  commit produced the APK, the installer or the IPA that a user downloaded.
- **Tags and commits.** Nothing here rewrites Git history, and no cleanup step
  may `push --force`, reset `main`, or drop a tag to free space.
- **Caches in use.** They are the difference between a 3-minute CI job and a
  10-minute one.

## Pruning cancelled runs

`.github/workflows/actions-cleanup.yml` is the procedure. It runs daily at
06:37 UTC (`cron: '37 6 * * *'`) and can be dispatched by hand. It deletes
cancelled runs older than 30 days, reports the runs it keeps that are older
than 90 days, and never deletes a failed run, a release, its assets or a cache;
a single run deletes at most 500 runs. The work is done by
`scripts/prune-cancelled-runs.mjs`, covered by
`scripts/pruneCancelledRuns.test.mjs`.

The manual dispatch has a dry run, which prints what would be deleted and
deletes nothing:

```bash
gh workflow run actions-cleanup.yml -f dry-run=true
gh run list --workflow actions-cleanup.yml --limit 1
```

The run's summary carries the counts (deleted, kept, reported), so a scheduled
run can be read after the fact without the log.

## Checking it again

```bash
gh api repos/OWNER/REPO/actions/runs?per_page=1 -q .total_count
gh api repos/OWNER/REPO/actions/artifacts?per_page=100 -q '[.artifacts[]|.created_at[0:10]]|group_by(.)|map("\(.[0]) \(length)")'
gh api repos/OWNER/REPO/actions/caches?per_page=100 -q '.actions_caches[]|"\(.key) \(.size_in_bytes) last=\(.last_accessed_at)"'
gh release list --limit 100
```

## Packages

The repository publishes no package of its own; the Packages page is worth a
look after a release in case a workflow uploaded one by accident. That read
needs the `read:packages` scope, which the local token does not have
(`gh auth refresh -s read:packages`), so this audit could not see it.
