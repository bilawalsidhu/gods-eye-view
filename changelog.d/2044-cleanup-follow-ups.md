- Follow-ups to the whole-project cleanup: the `./sources/live` package
  subpath exports `normalizeReadsbAircraft`, `normalizeOpenSkyAircraft` and
  `normalizeVesselObservation` again, `TIANGONG_VEHICLE_NODES` is exported
  again, the adsbdb proxy releases the response body on a 404 or an upstream
  failure, and the range ring band paints a word per pixel again (gekh,
  #2044).
