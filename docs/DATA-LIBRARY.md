# Data Library

DATA LAYERS is the curated set of core layers. The Data Library holds
everything else: regional sources, niche themes and community contributions.
A viewer opens it from **DATA LAYERS ▸ Browse data library**, adds what they
want, and the entry appears in the panel under **Library**. Nothing in the
library is on until someone adds it.

Runtime behaviour is described in [CURRENT-STATE.md](CURRENT-STATE.md#data-library).
This page is the authoring guide.

## The one rule: live sources only

A library entry points at data its provider hosts. That can be a query API, a
static file at a stable URL the provider controls, or a tile endpoint. The
data is never copied into this repository. If the upstream goes away, the
entry goes stale; this project never becomes the host of record. That is what
lets every self-hosted instance serve the whole library with no data of its
own.

It also keeps the existing rule in [CONTRIBUTING.md](../CONTRIBUTING.md): do
not add data you have no right to redistribute. A live source still needs a
licence that allows this use, and the manifest must say what it is.

## Kinds

| Kind | What it is | Renders through |
| --- | --- | --- |
| `dataset` | Vector features: `geojson`, `geojsonl`, `csv` (lat/lon columns), `json` (a record list with lat/lon fields), `arcgis` (a FeatureServer or MapServer layer, paged) or `geoparquet` (one file, or a partitioned set on S3); or a `grid` of values (`[lon, lat, value]` records on a regular lattice, see [Grids](#grids)) | The GeoJSON layer Datacenters and Dams use; view-bounded and GeoParquet sets draw as ground-clamped dots and polygons; a grid drapes as one image on the active map's imagery host |
| `tiles` | Raster tiles: `xyz` with a `{z}/{x}/{y}` template (`{reverseY}` for TMS rows), or `bbox` with a `{bbox-epsg-3857}` template (WMS GetMap, ArcGIS `export`/`exportImage`) | The active map's imagery host (globe or Google 3D tiles) |
| `pack` | A source pack an existing host layer already loads (today: CCTV) | The host layer, switched on by its own environment variable |

A `dataset` or `tiles` entry needs no JavaScript. A `pack` documents a host
layer's opt-in source so viewers can see it and operators know the switch; the
host layer owns its code. Provider entries (code implementing a family
contract, such as a Street Level provider) are not supported yet and are
refused by the validator.

## Add an entry

1. Create `src/library/entries/<id>.json`. The id is 3–48 lowercase letters,
   digits or dashes and is permanent.
2. Add one import line for it in `src/library/catalog.js` (keep the list in
   file-name order).
3. For a `dataset` or `tiles` entry, run `npm run library:next -- <id>` and
   append `["<id>", "<token>"]` to `src/library/ledger.json`. Tokens are
   permanent: never change or reuse a row, even when an entry is removed.
   Packs take no token.
4. Run `npm run library:docs` to regenerate the DATA_SOURCES.md table.
5. Run `npm run library:check -- --base-ref origin/main`,
   `npm run library:probe`, `npm test` and `npm run qa:data-library`.
6. Open a pull request with a `changelog.d/` fragment.

Start new entries at `"status": "community"`. Maintainers move an entry to
`verified` after reviewing its licence and seeing it stay healthy; `stale` and
`archived` mark entries whose upstream has stopped answering. Archived entries
are hidden from Browse unless a viewer already added them.

## Manifest reference

```json
{
  "id": "eia-power-plants",
  "kind": "dataset",
  "family": "infrastructure",
  "title": "US power plants, 100 MW and up (EIA)",
  "provider": "EIA",
  "description": "Operating US power plants with at least 100 MW of capacity.",
  "icon": "ϟ",
  "maintainer": "github:your-handle",
  "coverage": { "countries": ["US"], "bbox": [-180, 13, -64, 72] },
  "source": {
    "format": "arcgis",
    "url": "https://services2.arcgis.com/…/Power_Plants_in_the_US/FeatureServer/0",
    "query": { "where": "Total_MW >= 100", "outFields": "Plant_Name,PrimSource,Total_MW" },
    "fetch": "browser-direct",
    "cacheSeconds": 86400,
    "maxFeatures": 4000,
    "maxPages": 3
  },
  "display": {
    "color": "#ffc23d",
    "label": "Plant_Name",
    "fields": ["PrimSource", "Total_MW"],
    "rank": { "field": "Total_MW", "order": "desc" }
  },
  "licence": { "name": "EIA data: public domain", "url": "https://www.eia.gov/about/copyrights_reuse.php" },
  "attribution": { "text": "U.S. Energy Information Administration", "url": "https://atlas.eia.gov/" },
  "status": "community",
  "reviewed": "2026-10-21"
}
```

Unknown fields are errors, so a typo cannot silently drop a cap or a licence.

| Field | Required | Notes |
| --- | --- | --- |
| `id`, `kind`, `family`, `title` (≤ 60), `provider` (≤ 32), `description` (≤ 240), `maintainer`, `status` | yes | `family` is one of movement, cameras, infrastructure, events, weather, environment, imagery. `provider` is the short name the panel row shows. |
| `coverage` | yes | `global: true`, ISO 3166-1 alpha-2 `countries`, and/or a `bbox` `[west, south, east, north]`. |
| `source.url` | yes | https, a real hostname, no credentials or fragment. |
| `source.format` | yes | Datasets: `geojson`, `geojsonl`, `csv`, `json`, `arcgis`, `geoparquet`, `grid`. Tiles: `xyz` (`{z}`, `{x}` and `{y}` or `{reverseY}`) or `bbox` (one `{bbox-epsg-3857}`, filled with the tile's Web Mercator bounds in metres, as MapLibre does). Packs: `host`. |
| `source.records` | no | JSON and grid only: the property path to the record list, such as `stations` for `{ "stations": [ … ] }`. Omit when the response is the list itself. |
| `source.cellDegrees` | no | Grid only: the lattice's cell size in degrees on both axes, above 0.01 and at most 10. Without it, each axis takes the gap most common between its distinct positions; a grid whose size so found is outside those bounds, or fewer than half of whose records sit on that lattice, is refused, and a grid of one row or one column needs it. |
| `source.maxCells` | no | Grid only: the most `[lon, lat, value]` records it reads, default 262,144, at most 1,048,576. More, or a box of more than four times as many cells, is refused rather than cut; so is a box more than four times the cells with a value. |
| `source.fetch` | datasets, tiles | `browser-direct` when the upstream sends CORS headers and needs no key; otherwise `proxied`. |
| `source.query` | no | Query parameters added to the URL. For `arcgis`, `where` and `outFields`; geometry is always WGS84 GeoJSON. Not for grids. |
| `source.columns` | no | CSV or JSON: `{ "lat": "…", "lon": "…" }` when the fields are not lat/latitude/y and lon/lng/longitude/x. Field names may use any script's letters and marks (`ubicación`, `स्थान`). |
| `source.csv` | no | CSV only: `{ "delimiter": ";", "decimal": "," }` for files that separate fields with `;` and write decimal commas (`-34,6230642`). Defaults `,` and `.`. A coordinate cell must be wholly a number, so a decimal comma read without `decimal: ","` drops the row instead of truncating it to whole degrees. |
| `source.cacheSeconds` | no | 60–86,400, default 3,600. How long the proxy keeps a response. |
| `source.maxBytes` | no | Body cap, default 16 MiB, at most 32 MiB. |
| `source.maxFeatures` | no | Feature cap, default 10,000, at most 20,000. A capped dataset reads PARTIAL. Grids take `source.maxCells` instead. |
| `source.maxPages` | no | ArcGIS pages to follow, default 5, at most 10. |
| `source.view` | no | `{ "maxAltitudeM": 300–50000, "sample": [w, s, e, n] }`. Makes a huge ArcGIS layer view-bounded: below that camera height it loads what is in view, one page at a time; above it the row asks the viewer to zoom in. Needs `arcgis` or `geoparquet`, and `browser-direct`. `sample` is where Zoom to layer lands and what `library:probe` queries. |
| `source.partitions` | no | GeoParquet only: `{ "listUrl": "<S3 ListObjectsV2 URL with prefix>", "keyBase": "<URL keys are relative to>" }`, both on the source host. Needs `source.view`. The library indexes each file by its footer bbox and reads only the files in view. |
| `source.minZoom`, `source.maxZoom` | no | Tiles only, 0–22. |
| `source.encoding` | no | Tiles (`xyz`): `terrarium` when the pixels are elevation as terrain-RGB (height = R × 256 + G + B / 256 − 32768 m). The browser draws them as shaded relief: one orange ramp in six elevation classes (legend in metres), lit from the north-west; sea (exactly 0 m) is transparent. |
| `source.tileSize` | no | Tiles: 256 (default) or 512 px. |
| `source.bounded` | no | Tiles with `coverage.bbox`: `true` requests tiles inside the bbox only. Required for aerial imagery, whose servers paint a fill (white, a flat ocean, a coarse world mosaic) everywhere they have no photos. A 4xx tile answer is treated as "no imagery here", never retried or counted as an error. |
| `source.key` | no | `{ "id": "<key registry id>", "in": "query" \| "header", "name": "…" }`. The id must exist in `src/keySetupCore.mjs`. A keyed entry must be `proxied`, so the key never reaches the browser. |
| `display.color`, `display.label`, `display.fields` (≤ 4, two shown) | no | Datasets other than grids. |
| `display.rank` | no | `{ "field": "…", "order": "desc" \| "asc" }`. Keeps the most important features when capped and lets the map prefer them at global zoom. Numbers or ISO dates. Without it, a zoomed-out view shows whichever features come first, so a feed sorted by region shows its first region at global zoom; `display.rank` is the remedy. |
| `display.colorBy` | no | Datasets other than grids: `{ "field": "…", "colors": { "<value>": "#rrggbb" }, "labels": { "<value>": "…" } }`, up to 32 values in 12 legend groups. Colours each feature by value; the row legend lists each label with the count in view. |
| `display.legend` | no | `[{ "label": "…", "color": "#rrggbb" }]`, up to 16: a static legend, such as a tile layer's colour scale. Take the colours from the provider's own legend or colour map. Not for grids: their legend is the ramp stops that carry a label. |
| `display.threshold` | grids | The lowest value drawn. Cells without a value stay transparent, and so do cells below it, except where the smoothing towards a neighbour at or above it colours part of one (see [Grids](#grids)). |
| `display.ramp` | grids | 2–16 stops `{ "value": …, "color": "#rrggbb", "opacity": …, "label": "…" }`, values strictly ascending. `opacity` is above 0 and at most 1, default 1, so every cell drawn shows; `label` (≤ 40) puts the stop in the row legend. |
| `display.outline` | no | Tiles: `countries` outlines every part of each covered country, `coverage` only the parts inside `coverage.bbox`, `bbox` the bbox rectangle itself (a state, county or city inside a country). Use it for aerial imagery so its edge shows. |
| `display.aerial` | no | Tiles: `true` for aerial or satellite photography. It drapes above every other imagery layer, including core overlays, and stays there when another layer is switched on. Pair it with `source.bounded`. |
| `display.noDataColor` | no | Tiles: `#rrggbb` of the provider's no-imagery fill, drawn transparent (within a small tolerance for JPEG noise along its edge). Measure it from a tile outside the coverage; do not guess. Globe maps only: Google 3D tiles ignore it. |
| `display.opacity` | no | Tiles and grids: (0, 1]. A grid multiplies each stop's opacity by it. |
| `imagery` | no | Tiles: what a photo layer is. `type` (`ortho`, `satellite-mosaic`, `oblique`, `historic`), `resolution` as the provider publishes it ("10 cm (plains) / 25 cm (Alps)"), `resolutionM` (the finest, in metres), `trueOrtho`, and optional `vintage` ("2021–present"), `updateCycle`, `orthoQuality` and `registry` (an https link to where the metadata came from). Browse shows it as a spec list on the card. |
| `pack` | packs | `{ "host": "cctv", "env": "CCTV_EXAMPLE_ENABLED" }`. Packs are always `licence.operatorOptIn: true`. |
| `licence` | yes | `name`, an https `url`, and `operatorOptIn: true` when the terms need the operator's own agreement or consent. |
| `attribution` | yes | `text` and an optional https `url`; shown in the Data attribution popover while the entry is in use. |
| `regionsServed` | no | ISO codes, when the upstream only answers from some countries. |
| `reviewed` | no | `YYYY-MM-DD` of the last licence and endpoint review. |

## Grids

A `grid` dataset is a field of numbers on a regular lattice, such as a
model's value at every whole degree, drawn as one coloured image rather than
as points. The upstream sends JSON: a list of `[lon, lat, value]` records,
the body itself or the list at `source.records` (the shape of NOAA SWPC's
OVATION aurora forecast).

```json
"source": {
  "format": "grid",
  "url": "https://data.example.org/forecast.json",
  "fetch": "browser-direct",
  "records": "coordinates",
  "cellDegrees": 1,
  "maxCells": 100000,
  "cacheSeconds": 600,
  "maxBytes": 4194304
},
"display": {
  "threshold": 3,
  "ramp": [
    { "value": 3, "color": "#2bd94f", "opacity": 0.15, "label": "Low" },
    { "value": 50, "color": "#f2e94e", "opacity": 0.6 },
    { "value": 90, "color": "#e8453c", "opacity": 0.8, "label": "High" }
  ],
  "opacity": 0.9
}
```

- Longitudes wrap into −180…180, so a grid published on 0–359 reads as a
  ±180 one. A record starts with three numbers, `[lon, lat, value]` (more
  elements are ignored). One that does not, has a latitude beyond ±90, or
  sits off the lattice the other records share (or nearest a lattice point
  beyond ±90 or ±180) is skipped and counted; a later record for a cell
  replaces an earlier one.
- More records than `source.maxCells`, a box of more than four times as
  many cells, or a box more than four times the cells with a value (a few
  scattered points are not a field) is refused, never cut short.
  `source.maxBytes` caps the body as for any dataset.
- Each pixel takes the value at its centre, bilinear between the four nearest
  cells (the nearest cell's beside a gap), so a 1° field reads smooth: up to
  eight pixels a cell side, at most 4,096 pixels a side and 4,194,304 in
  all. Values at or above `display.threshold` take the ramp's colour and
  opacity, interpolated between stops (the first stop's below it, the last
  stop's above it), times `display.opacity`. Every cell at or above the
  threshold shows, however faint the ramp: where the field dips below it
  inside such a cell, it takes the threshold's colour. The smoothing also
  colours part of a cell below the threshold next to one above it; a cell
  without a value stays clear.
- The image drapes on the active map's imagery host, the globe or Google 3D
  tiles, above Active Fires' heat and the air-quality field and under wind,
  clouds, radar, lightning and aerial photos. Every refresh
  (`cacheSeconds`) paints a new image; a failed one keeps the last. While
  the map source has nowhere to drape, nothing downloads; a load that fell
  due meanwhile runs when a surface is back.
- A grid whose columns go once round the world drapes over the whole world
  and wraps at the antimeridian, so no seam shows. A regional grid whose
  values sit closer together round the antimeridian than across their box
  (one across ±180, or touching 180°, which wraps to −180) becomes
  world-wide too, mostly empty; how sparse it is counts from its narrowest
  box round the antimeridian. Across ±180, choose a cell size that divides
  360°: on any other, the records past it fall off the lattice and are
  skipped.
- The row counts the cells at or above the threshold ("270 cells"), says
  when there are none, and lists the ramp stops that carry a label as its
  legend.
- A `proxied` grid is read on the server and sent as one dense grid
  (`{ "type": "grid", west, south, east, north, width, height, cellDegrees,
  values, cells, above, skipped }`, `values` row by row from the north-west,
  `null` where there is no value); the page checks it against its own
  manifest before drawing it.
- `library:probe` reports a grid's cells, those at or above the threshold
  and the records skipped, and fails a grid with nothing at or above its
  threshold (`empty`), or a body that is not a grid, with its HTTP status
  and why.

## Aerial imagery from the Open Imagery Register

The aerial photo entries came from the [Open Imagery Register](https://imagery-registry.netlify.app/)
on 2026-10-23: every register source with a map preview, less the ones that
fail the library's rules. Each entry keeps the register's resolution, product
type, true-ortho flag, years flown and refresh cycle in `imagery`. Before an
entry was written, a tile inside its coverage was fetched in a browser from
the app's origin: it had to be a real photo (not a blank fill), and the
provider had to send CORS headers (or the entry would be `proxied`). The
fill a provider paints at its coverage corners became `display.noDataColor`.

Left out, with the reason:

| Register source | Why |
| --- | --- |
| NASA GIBS true colour | Already in core (Recent imagery). |
| Sentinel-2 cloudless (EOX) | CC BY-NC-SA: non-commercial. |
| SWISSIMAGE Bern and Marion County PMTiles | Extracts hosted by the register, not the provider. |
| Cabarrus County NC, Hawaii, Nashville, Sioux Falls | Credit a commercial imagery vendor (EagleView, Maxar WorldView, Pictometry, Nearmap). |
| DVRPC, Missouri, Washington | The preview serves a blank white tile across the coverage centre. |
| Sarasota County FL | The service now requires a token. |

Entries whose register licence reads "see publisher terms" or "verify portal
terms" are `licence.operatorOptIn: true`: an operator reads the publisher's
terms and lists the id in `GEV_LIBRARY_ENABLE`. Re-check an entry's terms and
drop the opt-in when its publisher states an open licence.

## Choosing a fetch mode

Use `browser-direct` when the upstream answers a browser on another origin
(`Access-Control-Allow-Origin`) and needs no key. Tile servers must send CORS
headers for WebGL to use them; without them, use `proxied`.

Use `proxied` otherwise. The proxy is generic: there is no per-entry server
code. It reaches only the manifest's host, refuses redirects, caps bodies,
caches per `cacheSeconds` and never returns upstream error text. The browser
names an entry id, never a URL, so the proxy cannot be pointed anywhere else.

## Serving the library from another server

The proxy is also a fetch handler, `createLibraryHandler` from
`gods-eye-view/sources/library` (`src/library/proxy.js`): a `Request` in, a
`Response` out, for a server other than the dev server (a Worker, say). Its
options decide what the server offers:

- `listed(entry)` false hides an entry: `/catalog` marks it `listed: false`,
  Browse leaves it out entirely, and no route serves it.
- `proxied(entry)` true routes a `browser-direct` entry through the handler:
  `/catalog` marks it `fetch: "proxied"` and the browser asks the server for
  its tiles and data. A view-bounded entry then asks `/data/<id>?bbox=…` for
  the camera's box snapped out to a power-of-two grid (`libraryViewBox`), so
  nearby views share one answer; any other box is refused.
- `keep: false` keeps nothing in the process's memory, for a server with a
  shared cache in front. Answers carry `Cache-Control: public,
  max-age=<cacheSeconds>` (`private` for a keyed entry).
- `partitionCache` is the map of decoded GeoParquet partitions (at most four
  are kept); pass one map per process to cap them there.
- `fetchIndex(entry)` reads a partitioned entry's index, for example the
  handler's own `/index/<id>` through a shared cache. A `/data` request never
  builds an index itself: without a complete or partial one it answers 503
  `index_unavailable`.
- `subrequestLimit` caps the upstream requests one request may make (a host's
  per-request limit); a request that would need more answers 503
  `subrequest_limit` instead.

Every resource has one spelling: tile paths are `/tile/<id>/<z>/<x>/<y>` with
integers without leading zeros, `x` and `y` below `2^z` and `z` within the
entry's zoom range; a path with an empty segment or a trailing slash is
refused; a view box is accepted only in `libraryViewBox`'s exact spelling. A
shared cache keyed on the path (and a `/data` request's `bbox`) therefore
holds each answer once.

Same-site gates and rate limits stay with the server that mounts it. An
application can also fetch the library's tiles and proxied datasets itself,
to keep them in its own cache: `createApplicationTools({ library: { fetchTile,
fetchData } })`. `fetchTile` is the imagery spec's tile fetch, told which
entry asks; `fetchData` answers a proxied dataset URL.

`library: { requireCatalog: true }` makes the server's `/catalog` an
allowlist: the library offers only what it names, and while it does not
answer (an error status, a timeout, a page that is not the catalog) it offers
nothing at all, rather than every entry the browser could fetch itself. It is
asked again after 30 seconds, then at doubling intervals up to ten minutes,
and the viewer's saved entries come back once it answers.

## Operator switches

| Variable | Effect |
| --- | --- |
| `GEV_LIBRARY_ENABLE` | Comma-separated ids of `operatorOptIn` datasets and tiles to serve. |
| `GEV_LIBRARY_DISABLE` | Comma-separated ids to remove from this instance. |
| A pack's own variable | For example `CCTV_NYC_ENABLED=1`; Browse then shows the pack as switched on. |

## When an entry belongs in core instead

A library entry can be proposed for DATA LAYERS when it has global or
near-global coverage, is keyless or uses a key the registry already has, has
stayed `verified` with no stale period for about six months, and a core
maintainer will own it. Promotion and demotion are maintainer decisions.
