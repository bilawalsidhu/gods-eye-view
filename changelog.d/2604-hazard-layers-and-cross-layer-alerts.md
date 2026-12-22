- New **Cross-Layer Alerts** layer in the Tools list beside Directions. It fetches nothing:
  it reads what the layers that are switched on already hold and reports
  combinations no single layer can see. Emergency squawks (7500, 7600, 7700);
  aircraft inside a flight restriction in effect; aircraft orbiting (two or
  more turns inside 20 km within 15 minutes); slow vessels holding over a
  submarine cable for 20 minutes, away from its landing stations; cameras near
  strong recent earthquakes, volcanoes at watch or warning and gauges in
  moderate or major flood. **Camera cueing:** when the aircraft or vessel you
  are following enters a CCTV camera's view, its feed opens (toggle "Auto-cue
  cameras"). **Watch zones:** "+ Watch this view" stores the area on screen and
  alerts when an aircraft, vessel or notable hazard enters it; zones are kept
  in this browser only. Every alert reports behaviour, not intent: an aircraft
  inside a restriction may be authorised. Share token `04` (eric, #2604).

- New **Airspace TFRs (US)** layer in the Movement group: FAA temporary flight
  restrictions drawn as 3D volumes from floor to ceiling, coloured by category,
  on a new keyless `/api/airspace` route. Restrictions in effect are solid;
  those starting within a day are faint. Adds the `get_flight_restrictions`
  query tool and `analyst_query` fields. Daily schedules inside a published
  period are not modelled. Not for navigation. Share token `03` (eric, #2604).

- New **Volcanoes (US)** layer in the Events group: the USGS Volcano Hazards
  Program catalogue (170 volcanoes) joined with current notices, coloured by
  alert level, with labels on anything above normal. Keyless. Adds the
  `get_volcanoes` query tool and `analyst_query` fields. A volcano without an
  assigned status is shown as unassigned, never as normal. Share token `09`
  (eric, #2604).

- New **Flood Gauges (US)** layer in the Events group: NOAA river gauges at or
  above action stage, coloured by NWS flood category, with labels on gauges in
  flood. Keyless. Adds the `get_flood_gauges` query tool and `analyst_query`
  fields. Observed stages only; forecasts are not shown. Share token `05`
  (eric, #2604).

- New **Tsunami Bulletins** layer in the Events group, on a new keyless
  `/api/tsunami` route: each US tsunami warning centre's latest bulletin at the
  epicentre, coloured by level. Old bulletins are listed but not drawn. Adds
  the `get_tsunami_bulletins` query tool. Share token `08` (eric, #2604).

- New **Power Outages (US)** layer in the Infrastructure group: customers
  without power by county from ORNL ODIN, sized and coloured by count. Keyless.
  Covers participating utilities only. Adds the `get_power_outages` query
  tool. Share token `07` (eric, #2604).

- New **Night Lights** layer in the Cameras group: NASA Black Marble city
  lights draped on the globe or the photoreal tiles, with a chip to switch
  from the 2016 composite to the real VIIRS night band from two nights ago.
  Share token `06` (eric, #2604).

- CCTV gains two keyless US packs: Colorado (COtrip, ~1,040 cameras, stills
  pinned to `cocam.carsprogram.org`) and Alaska (Alaska 511, one camera per
  site view, frames built on `511.alaska.gov/map/Cctv/`). Each has a kill
  switch and cap (`CCTV_COLORADO_ENABLED`, `CCTV_COLORADO_MAX_SOURCES`,
  `CCTV_ALASKA_ENABLED`, `CCTV_ALASKA_MAX_SOURCES`). The Alaska list is the
  undocumented one the public 511 site loads, because the documented API needs
  a key (eric, #2604).

- New `CCTV_HOME_ANCHORS` setting: semicolon-separated `lat,lon` pairs for
  places you care about. Every camera pack keeps cameras within 25 km of one
  ahead of its downtown anchors, so a per-pack or catalog-wide cap no longer
  drops your own neighbourhood first (eric, #2604).

- CCTV markers from road-agency feeds (every DOT and road-authority pack) are
  tinted traffic-cone orange (`#ff8a33`) at every zoom; municipal webcams,
  river cameras and operator-configured sources keep the default tints, and
  live video feeds keep their green. A selected camera still brightens toward
  yellow (eric, #2604).

- The Satellites layer also loads CelesTrak's `last-30-days` group, so a new
  launch (a Starship, a depot, a fresh batch of satellites) appears as soon as
  its first element set is published, before any mission group carries it.
  Each object is classed from its name and SATCAT record as usual; `satellites_overhead`
  accepts the group by name (eric, #2604).
