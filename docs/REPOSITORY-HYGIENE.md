# Repository hygiene

What the repository keeps in Actions, Releases and Packages, what may be
deleted, and what must not be. Source history is never rewritten to reclaim
storage: a failed run is evidence about a commit, not debris.

Snapshot taken on 2026-12-03, before the cleanup below.

| Store           | Amount                                                          |
| --------------- | --------------------------------------------------------------- |
| Workflow runs   | 716, from 2026-10-22 to 2026-12-03 (43 days)                    |
| Run conclusions | 568 success, 124 failure, 18 cancelled, 6 running               |
| Artifacts       | 60 files, 25.9 MB, oldest 2026-11-23                            |
| Action caches   | 6 entries, 1.55 GB (three `node-cache`, three CodeQL trap)      |
| Releases        | `apk-latest`, `desktop-latest`; `ios-latest` does not exist yet |
| Packages        | not readable with the current token (`read:packages` missing)   |

## Retention

GitHub keeps a workflow run's logs and artifacts for the repository's
**artifact and log retention** period and then deletes them; the run itself
stays in the list. The setting lives in **Settings → Actions → General →
Artifact and log retention**, and it has no REST endpoint for a user-owned
repository: `/repos/{owner}/{repo}/actions/artifact-retention` and
`/repos/{owner}/{repo}/actions/permissions/artifacts` both answer 404 here
(they exist for organizations). Set it there rather than deleting runs by hand.

- Keep **90 days**. The whole history above is 43 days old, so a 90-day window
  keeps everything and nothing needs a manual delete today.
- The oldest artifact is 10 days old: no artifact is near expiry, and none is
  stale.
- Caches are ephemeral by design (they expire after 7 days without use); the
  six present were all read on 2026-12-03. Deleting them by hand only makes the
  next CI run slower.

## What may be deleted

- **Cancelled runs.** They carry no verdict and a newer run supersedes them.
  Nine cancelled runs older than 30 days (2026-10-27 to 2026-11-02) were
  deleted in this cleanup; the repository went from 716 to 707 runs.
- **A run older than the retention window**, once the window has passed.
- **A release**, only when it is a scratch release and none of the three rolling
  tags. There is no such release now: the two that exist are the rolling ones,
  and `ios-latest` is created by the first signed IPA.

## What must not be deleted

- **Failed runs.** `Analyze (…)` is red on every run because the CodeQL default
  setup analyses no language; that is a fact about the repository's health, not
  a run to hide. Deleting the run would delete the only record of it.
- **Successful release runs** inside the retention window: they record which
  commit produced the APK, the installer or the IPA that a user downloaded.
- **Tags and commits.** Nothing here rewrites Git history, and no cleanup step
  may `push --force`, reset `main`, or drop a tag to free space.
- **Caches in use.** They are the difference between a 3-minute CI job and a
  10-minute one.

## Checking it again

```bash
gh api repos/OWNER/REPO/actions/runs?per_page=1 -q .total_count
gh api repos/OWNER/REPO/actions/artifacts?per_page=100 -q '[.artifacts[]|.created_at[0:10]]|group_by(.)|map("\(.[0]) \(length)")'
gh api repos/OWNER/REPO/actions/caches?per_page=100 -q '.actions_caches[]|"\(.key) \(.size_in_bytes) last=\(.last_accessed_at)"'
gh release list --limit 100
```

To prune cancelled runs older than 30 days, list them first and read the list
before deleting anything:

```bash
gh api repos/OWNER/REPO/actions/runs?per_page=100 --paginate \
  -q '.workflow_runs[]|select(.conclusion=="cancelled" and .created_at < "YYYY-MM-DD")|"\(.id)\t\(.created_at[0:10])\t\(.name)"'
```

## Packages

The repository publishes no package of its own; the Packages page is worth a
look after a release in case a workflow uploaded one by accident. That read
needs the `read:packages` scope, which the local token does not have
(`gh auth refresh -s read:packages`), so this audit could not see it.
