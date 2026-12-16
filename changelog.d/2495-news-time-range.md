- The News list can keep to a time range: it lists only the reports published
  in it, its head reads the span in UTC (with dates when it crosses midnight),
  map markers and country badges outside it dim, and picture cards stand only
  for the reports inside it. Turning News off drops the range. An application
  sets the range from a section of its own under the News filters
  (`addContextListSection` in `ui/context/card`), which gets the publication
  times the list draws on (Denis Groshev, @ZloyS, #2495).
