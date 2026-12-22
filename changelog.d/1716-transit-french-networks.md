- Add 112 French networks to the Transit layer, from Nice, Dijon, Angers,
  Brest, Le Mans, Metz, Amiens, Avignon and Valenciennes to small-town
  networks, the liO, Aléop and Rémi regional coaches, Réunion, Martinique and
  French Guiana. Each is the keyless vehicle feed of a transport.data.gouv.fr
  record under Licence Ouverte 2.0 or ODbL, recorded in the registry and
  DATA_SOURCES.md. Trams and boats take their own mode, feeds that publish
  km/h (Dijon, Le Mans, Bourg-en-Bresse, Blois, Montluçon) are converted to
  m/s, and internal route keys read as the line on the vehicle. Networks
  already in the layer are not added a second time (#1716).
- Add 138 more keyless feeds to the Transit layer from the open GTFS-Realtime
  catalogues, most of them United States agencies (Sacramento, Spokane,
  Cleveland, St. Louis, Madison, Louisville, Fresno, Broward County and many
  smaller systems), plus Zagreb, Bilbao's metro, Chișinău, Parma and a few
  Québec networks. Operators whose terms were read are credited as those
  terms ask, and every feed is recorded in DATA_SOURCES.md. Feeds whose
  terms need a key, registration or permission (New York City buses,
  Detroit, Pittsburgh and others) are left out (#1716).
- Add 49 Japanese bus networks to the Transit layer, the first in Toyama,
  Mie, Kumamoto, Kōchi, Aichi and Aomori prefectures, each recorded under
  CC0 1.0 or CC BY 4.0 with the operator credited in Japanese (#1716).
- Raise the Transit proxy's allowance from 40 to 120 upstream requests a
  minute across all feeds, so panning around a dense area such as Toyama no
  longer leaves some feeds rate-limited. The limit per feed stays at 8 (#1716).
- `get_transit_vehicles` finds a route by the line name riders see, takes an
  exact `route_id` and `feed_id` from an earlier answer, reads up to 12
  overlapping feeds instead of 3, and returns the licence link, source link and
  data date that some licences ask a credit to carry. A route no
  vehicle is on answers with the lines that are running (#1716).
- A tool answer too long for the typed chat now loses its last rows, not all
  of them, and a live count that could not read every feed in the area no
  longer stands in for a layer that is still loading (#1716).
