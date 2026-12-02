- Satellites catalogued since July 2026 now appear. CelesTrak serves catalog
  numbers above 99999 only as OMM, never as TLE, so the CelesTrak proxy now
  fetches OMM JSON and gzips it for the browser; TLE caches written before the
  switch still load as stale fallbacks. Satellite classes, the server layer
  count and the Cockpit's element-set epoch and COSPAR ID read either format
  (Marco Scheffler, @marco-scheffler, #1191).
