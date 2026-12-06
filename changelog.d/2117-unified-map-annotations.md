- Unify 3D map annotation visuals, selection, and lifecycle across manual Draw,
  search outlines, and voice annotations: consolidate the five annotation hues
  into one optical palette with dark 2-pass casings and calm translucent fills,
  align callout pills with the tactical detection label family across Normal,
  FLIR/Thermal, Night-Vision, Retro, and Noir themes with zero-allocation
  detection-label collision avoidance, make draped world geometry unpickable so
  entities and open ground inside polygons remain clickable, add pill
  click-to-select and click-away deselect without moving the camera, guard
  orbital ground-height framing against sub-crustal chord depths, deduplicate
  manual route distance labels, and add a zero-chrome annotation status pill
  offering one-click Keep and instant Clear with a five-second Undo (#2117).
