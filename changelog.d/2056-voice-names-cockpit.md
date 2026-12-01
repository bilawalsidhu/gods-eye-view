- Voice tools report what they found so the model can choose the next step: a
  named place found only far from the view comes back with its full name and
  distance (flyTo places it), a failed arrow or route says nothing was
  measured, an outline with no source says the mark stays a point, Cockpit
  entry with nothing tracked lists the nearest loaded aircraft (or says the
  layer is off) and can name the aircraft to ride, also while already in the
  Cockpit, an empty in-view question counts the matches outside the view, and
  pausing a radio that is not playing succeeds; applications can supply
  annotations' outline lookup (Sameh Khamis, #2056).
- Voice prompt, tool and follow-up text describes what tools and results mean
  instead of scripting when to call them: a question on a layer that is off
  names `enableLayers: true`, which turns the layer on and waits for its first
  data in the same call; a count beyond the view on the flights or vessels
  layer names the `aircraft_in_area` or `vessels_in_area` call for that area,
  and both are offered to voice; place names in route, weather and nearby
  lookups are looked up near the current view (Sameh Khamis, #2056).
