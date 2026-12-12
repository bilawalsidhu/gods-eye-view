- Smart Layers now reaches the street. Cameras come on at City height (below
  about 40 km) where a camera is within 40 km, and stay on through Metro. Data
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
- Display quality now sets how many layers can be active and how soon
  they arrive after a zoom. Auto adjusts to sustained rendering costs.
  Public Transit can appear at Regional from Balanced up. Reversing a
  desktop zoom during a fade brings the layer back smoothly. Phones
  release distant local layers sooner. Street Traffic skips distant stretches
  of open ocean. Automatic cameras group more widely on approach, and the
  camera panel avoids rebuilding the entire catalog during loading (Bilawal Sidhu, @bilawalsidhu, #2247).
