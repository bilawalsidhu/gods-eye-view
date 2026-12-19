- Eliminate Metro-zoom frame freezes on local infrastructure layers by enforcing
  a shared per-frame ground-sample budget (max 5 calls / 4 ms wall time) with
  selected and nearest visible pin priority in `localGeojsonCore.js`, converging
  deferred pins across consecutive frames without hitting the 2 s miss cooldown
  or exhausting retry arms, and time-slicing GeoJSONL parsing in ~4 ms chunks
  via `parseGeojsonLinesAsync` with clean cancellation on disable
  (bilawalsidhu, #2278).
