- Smart Layers now reaches the street. Cameras come on at City height (below
  about 40 km) 1.3 s after the view settles, instead of only below 7 km after
  2.6 s, where a camera is within 40 km, and stay on through Metro. Data
  Centers come on by themselves at Metro and City heights over land, and stay
  on in replay. Camera hover previews open up to 45 km (was 35 km) and Street
  Traffic is drawn up to 8.96 km (was 8 km), so neither layer is on with
  nothing to show. A Cameras check that a camera move interrupted, or that
  finished after its 8 s, no longer leaves Cameras off for the rest of the
  page load, and cold camera ground-height lookups now time out at 2 s (was 8 s)
  with heights applied when they arrive so cold City arrivals do not stall.
  Concurrent light or warm Smart Layer arrivals now stagger across frames (90 ms
  apart after the first layer) instead of starting in the same frame while tiles
  stream. Cameras that arrive this way open no camera by themselves: no
  monitor plane, view cone or camera name appears until you pick one, and a
  selected camera's name is no longer shown twice. Mapped ALPR Cameras stay a
  layer you switch on yourself (Bilawal Sidhu, @bilawalsidhu, #2247).
