- The **250k-row ranking budget counts CPU time** instead of wall clock. The
  scan yields between slices with `setTimeout`, whose Windows floor is one
  ~15 ms timer tick, so the old 400 ms wall deadline measured suite scheduling
  pressure: it failed at 440 ms beside the rest of the suite while the ranking
  itself stayed under 160 ms of CPU. The CPU ceiling is 750 ms, the yield and
  `CANCELLED` assertions are unchanged, and a ranker that re-sorts per row still
  blows past it by three orders of magnitude (Neo690, #14).
