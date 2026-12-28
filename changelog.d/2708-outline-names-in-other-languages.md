- `aircraft_in_area` counts a place named in another language inside its
  outline, as it does for the English name: "Sverige" gave every aircraft in
  a box around Sweden, "Sweden" the ones inside its outline. The place the
  geocoder found decides, by its own name for it or by the country's code when
  it answers in the page's language. `analyst_query` gives such a country or
  state the same `area_id`. A town, a partial match and a name the geocoder
  puts elsewhere keep the box and say so (German, @gekh, #2708).
