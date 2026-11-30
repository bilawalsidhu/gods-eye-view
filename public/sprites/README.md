# Aircraft View Sheet

`aircraft-views.webp` is the sheet of shaded sprites far-away aircraft are
drawn with in Flights, Military Flights and Local ADS-B, on a renderer with the
`viewSheets` capability. Each aircraft class is rendered from a sphere of
camera angles. The renderer chooses the frame for the camera's direction.
Its manifest is [`src/data/aircraftViews.json`](../../src/data/aircraftViews.json),
which the app imports.

The sprites are rendered from the project's own procedural fleet models
([`../models/fleet/`](../models/README.md)), so, like them, they contain no
third-party artwork and are covered by the repository's
[MIT license](../../LICENSE).

| Path                          | What it holds                                                                                                                                      |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `aircraft-views.webp`         | 4096 × 3648 px, lossless WebP: 64 px cells, 64 a row, 57 rows. Grey: every pixel's red, green and blue are equal.                                  |
| `src/data/aircraftViews.json` | The layout (`cellPx`, `columns`, `rows`, `ringStepDeg`, `rings`, `fill`) and each subject's first cell, fleet model and bounding radius in metres. |

## Layout

Each subject owns 302 consecutive cells, row-major: subject `i` starts at
cell `i × 302`. The subjects, in order, are `airliner`, `widebody`, `quadjet`,
`turboprop`, `light`, `glider`, `fastjet`, `bizjet`, `uav`, and `helicopter0`
to `helicopter2` (the helicopter's three rotor frames, with angles set in `src/data/aircraftIcons.js`).

Each frame is an orthographic view centred on the model's origin. Its bounding
sphere spans 0.92 of the cell. The bake script's constants are the one source
of the layout: it writes them into the manifest, and `AIRCRAFT_VIEWS` in
`src/data/aircraftViews.js` is built from the manifest. `src/data/viewSheet.js`
describes the frame maths. Each class is baked from the fleet model it is
drawn with up close (`CLASS_MODELS` in `src/data/fleetModels.js`), which
`src/data/aircraftViews.test.mjs` checks. The airliner, which has no class
model, uses the A320.

The sprites are neutral (white paint, grey shading, dark glass, a dark edge)
so each layer's tint multiplies them, as it does the flat glyphs. They are
exactly grey: the renderer keeps the sheet as grey and
alpha, reading its red channel, which halves its memory. The bake refuses a
frame that is not grey. The thin
glider, UAV, light aircraft and helicopter are thickened a little before
their edge so they still read 20 to 30 px wide. Every cell keeps its outer
2 px transparent, so the renderer's mipmaps never pull in a neighbour.

## Rebuilding

```
npm run build:aircraft-views               # about 7 minutes
npm run build:aircraft-views -- --only glider,uav --out /tmp/views
```

This needs Blender 5.2 or newer (`$BLENDER`, else `blender` on the `PATH`, else
`/Applications/Blender.app`). It runs `scripts/build-aircraft-view-sheet.py`
headless, which renders every frame with Cycles and refuses a frame whose
pixels reach within 2 px of its cell's edge, then
`scripts/build-aircraft-views.mjs` writes the PNG as lossless WebP here and
the manifest to `src/data/aircraftViews.json`. With `--out`, both go into that
directory. With `--only`, the other subjects' cells are left empty, so the build
refuses an `--out` inside `public/sprites` and a manifest at
`src/data/aircraftViews.json`. Give `--out` a separate directory.

`npm test` never starts Blender. The bake's tests that need the real Blender
run with `npm run test:blender`.

To review a bake, write a contact sheet per subject (its rings as rows over a
dark sea, pale land and a mid satellite tone, plus a few frames at 40, 30 and
20 px in the fleet and military tints):

```
node scripts/qa-aircraft-view-sheet.mjs [--manifest src/data/aircraftViews.json] [--out qa-shots/aircraft-views]
```

---

# Satellite View Sheet

`satellite-views.webp` is the sheet of shaded sprites drawn for tracked,
station, and nearby satellites on a renderer with the `viewSheets` capability.
Its manifest is [`src/data/satelliteViews.json`](../../src/data/satelliteViews.json),
which the app imports.

| Path                           | What it holds                                                                                                                                            |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `satellite-views.webp`         | 4096 × 1856 px, lossless WebP: 64 px cells, 64 a row, 29 rows. Grey: every pixel's red, green and blue are equal.                                        |
| `src/data/satelliteViews.json` | The layout (`cellPx`, `columns`, `rows`, `ringStepDeg`, `rings`, `fill`) and each subject's first cell, nominal span, bounding radius and render radius. |

## Layout

Each subject owns 226 consecutive cells across 18 rings (0° to 170° in 10°
steps, covering orbital views from above and ground/Cockpit views looking up).
The subjects, in order, are `iss`, `tiangong`, `imaging`, `telecom`,
`starlink`, `probes`, `debrisRB`, and `debrisFrag`. `iss` and `tiangong` are
drawn from [`../models/iss.glb`](../models/README.md) and `tiangong.glb` in
LVLH orientation, the ISS with its arrays turned 65° so its wings read from
every side; each of the other six classes is one representative spacecraft
model, centred in its cells. A subject's `spanM` is the real size the layer
draws it at up close. Every cell keeps a 4 px transparent
border so mipmaps down to 16 CSS px never bleed across neighbours, and uses a
2.4 cell px dark outline for legibility over sunlit clouds.

## Changing the sheet

The image and its manifest change together, as one pair: the manifest's layout
must describe the image, which `src/data/satelliteViews.test.mjs` checks. A
new sheet keeps the frame directions (`src/data/viewSheet.js`) and the subject
order.

# Transit View Sheet

`transit-views.webp` is the sheet of shaded sprites transit vehicles draw on a
renderer with the `viewSheets` capability. Its manifest is
[`src/data/transitViews.json`](../../src/data/transitViews.json), which the app
imports.

| Path                         | What it holds                                                                                                                       |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `transit-views.webp`         | 4096 × 3968 px, lossless WebP: 64 px cells, 64 a row, 62 rows. Grey: every pixel's red, green and blue are equal.                   |
| `src/data/transitViews.json` | The layout (`cellPx`, `columns`, `rows`, `ringStepDeg`, `rings`, `fill`) and each subject's first cell, bounding radius and length. |

## Layout

Each subject owns 208 consecutive cells across 13 rings, 7.5° apart from
straight above down to the horizon (a vehicle on the ground is never seen
from below). A subject is named after the fleet model it was drawn from
(`public/models/fleet/types.json`'s transit table): the 16 transit models
(`city_bus` to `high_speed`, a long train as one view of its whole set), then
`fast_ferry`, cut at its waterline, `van` and `car`, so every mode, GTFS route
type and rail category has a view. At the icon's 20 px only road vehicles,
ferries and gondolas draw their view (`ICON_VIEW_MODELS`,
`src/data/transitViews.js`): anything on rails is many times longer than wide
and would be under a pixel wide, so trams, metros and trains keep their flat
icon until their 3D model takes over.

## Changing the sheet

The image and its manifest change together, as one pair: the manifest's layout
must describe the image, which `src/data/viewSheet.test.mjs` checks, and every
model the transit table names must have a block, which
`src/data/transitViews.test.mjs` checks. A rebake keeps the same frame
directions (`src/data/viewSheet.js`), so only the pixels and the sizes change;
new subjects go after the last one, so the others keep their cells.
