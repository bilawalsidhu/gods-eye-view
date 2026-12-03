- The **250k-row ranking budget counts CPU time** instead of wall clock. The
  scan yields between slices with `setTimeout`, whose Windows floor is one
  ~15 ms timer tick, so the old 400 ms wall deadline measured suite scheduling
  pressure: it failed at 440 ms beside the rest of the suite while the ranking
  itself was a fraction of that. Re-measured beside the rest of its file, the
  scan costs 140-250 ms of CPU, and 235-374 ms with six processes saturating the
  machine, so the 750 ms ceiling keeps a factor of two on the slowest run. The
  yield and `CANCELLED` assertions are unchanged, and the regression the budget
  exists for stays caught by orders of magnitude: a ranker that re-sorts the
  candidate set per row costs 800 ms of CPU at 8,000 rows and about thirteen
  minutes at 250,000 (Neo690, #14).
