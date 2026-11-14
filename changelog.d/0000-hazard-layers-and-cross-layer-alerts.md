- New **Cross-Layer Alerts** layer in the Utilities group. It fetches nothing:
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
  inside a restriction may be authorised. Share token `04` (eric, #0000).

- New **Airspace TFRs (US)** layer in the Movement group: FAA temporary flight
  restrictions drawn as 3D volumes from floor to ceiling, coloured by category,
  on a new keyless `/api/airspace` route. Restrictions in effect are solid;
  those starting within a day are faint. Adds the `get_flight_restrictions`
  query tool and `analyst_query` fields. Daily schedules inside a published
  period are not modelled. Not for navigation. Share token `03` (eric, #0000).

- New **Volcanoes (US)** layer in the Events group: the USGS Volcano Hazards
  Program catalogue (170 volcanoes) joined with current notices, coloured by
  alert level, with labels on anything above normal. Keyless. Adds the
  `get_volcanoes` query tool and `analyst_query` fields. A volcano without an
  assigned status is shown as unassigned, never as normal. Share token `09`
  (eric, #0000).

- New **Flood Gauges (US)** layer in the Events group: NOAA river gauges at or
  above action stage, coloured by NWS flood category, with labels on gauges in
  flood. Keyless. Adds the `get_flood_gauges` query tool and `analyst_query`
  fields. Observed stages only; forecasts are not shown. Share token `05`
  (eric, #0000).

- New **Tsunami Bulletins** layer in the Events group, on a new keyless
  `/api/tsunami` route: each US tsunami warning centre's latest bulletin at the
  epicentre, coloured by level. Old bulletins are listed but not drawn. Adds
  the `get_tsunami_bulletins` query tool. Share token `08` (eric, #0000).

- New **Power Outages (US)** layer in the Infrastructure group: customers
  without power by county from ORNL ODIN, sized and coloured by count. Keyless.
  Covers participating utilities only. Adds the `get_power_outages` query
  tool. Share token `07` (eric, #0000).

- New **Night Lights** layer in the Cameras group: NASA Black Marble city
  lights draped on the globe or the photoreal tiles, with a chip to switch
  from the 2016 composite to the real VIIRS night band from two nights ago.
  Share token `06` (eric, #0000).

- New `next_imaging_overpass` query tool: when Sentinel-2A/B/C and Landsat 8/9
  will next pass with a location inside their swath in daylight, from the
  CelesTrak `resource` group. An orbit prediction, not a tasking schedule: it
  knows nothing about cloud or whether the pass is recorded (eric, #0000).

- Flight records now carry the transponder `squawk` code from both aircraft
  feeds, exposed to `analyst_query` on the Flights layer (eric, #0000).

- CCTV gains two keyless US packs: Colorado (COtrip, ~1,040 cameras, stills
  pinned to `cocam.carsprogram.org`) and Alaska (Alaska 511, one camera per
  site view, frames built on `511.alaska.gov/map/Cctv/`). Each has a kill
  switch and cap (`CCTV_COLORADO_ENABLED`, `CCTV_COLORADO_MAX_SOURCES`,
  `CCTV_ALASKA_ENABLED`, `CCTV_ALASKA_MAX_SOURCES`). The Alaska list is the
  undocumented one the public 511 site loads, because the documented API needs
  a key (eric, #0000).

- New `CCTV_HOME_ANCHORS` setting: semicolon-separated `lat,lon` pairs for
  places you care about. Every camera pack keeps cameras within 25 km of one
  ahead of its downtown anchors, so a per-pack or catalog-wide cap no longer
  drops your own neighbourhood first (eric, #0000).

- CCTV markers from road-agency feeds (every DOT and road-authority pack) are
  now traffic-cone orange (`#ff6700`); municipal webcams and operator-configured
  sources keep the cyan marker. A selected camera brightens toward yellow
  (eric, #0000).
