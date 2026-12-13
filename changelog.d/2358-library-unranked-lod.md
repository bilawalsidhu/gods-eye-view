- A Data Library dataset without `display.rank` now spreads its markers over a
  zoomed-out view when it is opened there. Its features carried no importance,
  so the level of detail kept the ones nearest the camera, bunched under one
  point. Feed order is now their importance, so the view shows the features
  that come first, as `docs/DATA-LIBRARY.md` says. After zooming out from a
  close view, some of the features that view drew can still keep a place
  (daikaginza, #2358).
