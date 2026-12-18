- A News marker, an OSM Places point or a cyclone point no longer goes missing,
  with its card or label, when its ground height cannot be read (terrain
  heights unreachable): it clamps to the drawn ground until the height
  arrives. An analyst follow-up shows its own unknown-value notes, not the
  previous query's. A query over several layers no longer counts the layers
  without the filtered field as unknown. With a Flights filter set, the card
  shows the unknown-value note in the page's language. The spoken answer says
  how many records a filtered value left uncounted because it is unknown.
  Bike share's controls, queries and selection are exported
  (`./layers/bikeshare/controls`, `/queries`, `/selection`), and
  `npm run i18n` fails on a catalog with two entries for one message (gekh,
  #2570).
