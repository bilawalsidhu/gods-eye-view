- Keep the Context tracking radius ring and the 250 km awareness range ring
  frame-locked to selected civil and military aircraft on every rendered frame
  during timeline scrubbing and playback, reusing ring vertices in place via
  `getTrackedDrawnPosition` and `upsert` with zero lag and zero held-frame
  writes (bilawalsidhu, #2236).
