- Between label solves, with vessels on, detection no longer places, tests and
  sizes every aircraft so vessel labels can avoid them. Only the aircraft that
  could be drawn where a vessel label is tested are measured, once a paint,
  each found from a bound of where it can be drawn
  (`src/data/detectionAirBound.js`). On a globe of about 13,500 aircraft with
  vessel labels showing, detection goes from 10.4–11.3 to 6.9–7.8 ms a frame;
  the frames drawn are the same (samehkhamis, #2586).
