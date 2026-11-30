- Fix three unit tests that failed at random on loaded CI runners: the traffic
  navigation test waits on the requested tile rather than a fixed count of
  timer turns, the layer panel contract holds the wall clock still so a retry
  countdown cannot repaint a row mid-test, and the analyst engine's 250k-row
  timing budget moves to `npm run test:perf` (samehkhamis, #2039).
