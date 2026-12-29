- `aircraft_in_area` counts a place named in another language inside its
  outline, as it does for the English name: "Sverige" gave every aircraft in
  a box around Sweden, "Sweden" the ones inside its outline. The place the
  geocoder found decides, by its English name for it ("Bayern" is Bavaria,
  "Östersjön" the Baltic Sea) or by the country's code when it answers in the
  page's language alone. `analyst_query` gives such a country or
  state the same `area_id`. A town and a name the geocoder puts elsewhere
  keep the box and say so (German, @gekh, #2708).
