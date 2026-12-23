- `aircraft_in_area` counts a country, a state or province, or a named sea or
  natural region inside its outline, from the bundled Natural Earth packs,
  instead of over a box around it: "in the Natural Earth outline of Sweden",
  with `counted_over` `place_outline`. For the same aircraft its count now
  agrees with `analyst_query`'s count in that area. A place with no bundled
  outline, and a city that shares a name with its state or island, keeps the
  box and says so (German, @gekh, #2641).
