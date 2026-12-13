- A Data Library dataset without `display.rank` now spreads its markers over a
  zoomed-out view. Its features carried no importance, so the level of detail
  kept the ones nearest the camera, bunched under one point, and kept them
  after the camera moved. Feed order is now their importance, so the view
  shows the features that come first, as `docs/DATA-LIBRARY.md` says
  (daikaginza, #2190).
