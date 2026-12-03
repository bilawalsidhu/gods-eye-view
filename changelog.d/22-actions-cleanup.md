- A daily **Actions cleanup** workflow deletes cancelled runs older than 30 days
  and lists, in its job summary, the runs it keeps that are older than 90 days.
  Failed runs are never deleted, so an old failure is reported rather than
  swept, and releases, their assets and caches are never touched. Deleting a run
  frees its logs and artifacts only: on this repository that is 0 bytes today
  (no artifact on the cancelled runs), against 7.22 GB of caches and 831.8 MiB
  of release assets that stay in place.
