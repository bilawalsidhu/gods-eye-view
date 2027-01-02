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

| Path                          | What it holds                                                                                                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `aircraft-views.webp`         | 4096 × 3968 px, lossless WebP: 64 px cells, 64 a row, 62 rows. Grey: every pixel's red, green and blue are equal.                                                        |
| `aircraft-views-half.webp`    | Its half-size copy (see [Half-size copies](#half-size-copies)): 2048 × 1984 px, 32 px cells.                                                                             |
| `src/data/aircraftViews.json` | The layout (`image`, `halfImage`, `cellPx`, `columns`, `rows`, `ringStepDeg`, `rings`, `fill`) and each subject's first cell, fleet model and bounding radius in metres. |

## Layout

Each subject owns 302 consecutive cells, row-major, from its `first` cell. A
subject with frames owns one such block per frame, one after another: its
manifest entry carries `frames: {count, fps, parts}`, the number of frames,
how many a second it steps through (`spriteFrame`, `src/data/spriteFrames.js`)
and the spin parts turned a step further in each. The subjects, in order, are
`airliner`, `widebody`, `quadjet`, `turboprop`, `light`, `glider`, `fastjet`,
`bizjet`, `uav`, `helicopter` (three rotor frames at 10 a second, its rotors
turned 15°, 45° and 75°: four blades repeat every 90°, so the loop is
seamless, and the middle frame is the still one) and `vehicle`.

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

## Half-size copies

Every sheet here ships with a half-size copy, `<sheet>-half.webp`, named by
its manifest's `halfImage`. A device short of memory (`isConstrainedMemoryClass`,
`src/render/cesium/memoryClass.js`: touch only, or 4 GB of memory or less)
draws the copy in place of the sheet (`viewSheetScale`,
`src/render/cesium/ports.js`), uploaded as it is with no mip levels: about a
fifth of the whole sheet's texture memory, and a quarter of its decoded
pixels. Every other device draws the whole sheet. The renderer never resizes
a sheet: an image of any other size than its manifest says fails to load, and
its icons keep their flat glyphs.

Each texel of a copy is its 2 × 2 block of the sheet: colour averaged by
alpha, alpha averaged plainly, rounded half up, and black where the block is
transparent. A plain average of colour would darken every edge texel by the
black of the transparent pixels around it. A grey sheet's copy is grey too.
The copy is lossless WebP that keeps the colour under alpha 0. To write the
copies of the sheets as they stand (every `public/sprites/*-views.webp`, or
those named):

```
node scripts/half-view-sheets.mjs [public/sprites/aircraft-views.webp ...]
```

`src/data/viewSheet.test.mjs` checks every copy against its sheet, texel for
texel. A sheet and its copy change together.

## Changing the sheet

The image and its manifest change together, as one pair: the manifest's layout
(cell size, columns, rows, rings and fill) must describe the image, which
`src/data/aircraftViews.test.mjs` checks, with each subject's block and the
fleet model it was drawn from. A rebake keeps the same frame directions
(`src/data/viewSheet.js`), so only the pixels and the measured sizes change.

To review a bake, write a contact sheet per subject (its rings as rows over a
dark sea, pale land and a mid satellite tone, plus a few frames at 40, 30 and
20 px in the fleet and military tints):

```
node scripts/qa-aircraft-view-sheet.mjs [--manifest src/data/aircraftViews.json] [--out qa-shots/aircraft-views]
```

---

# Vessel View Sheet

`vessel-views.webp` is the sheet of shaded sprites vessels are drawn with in
the vessel layer, on a renderer with the `viewSheets` capability. Its manifest
is [`src/data/vesselViews.json`](../../src/data/vesselViews.json), which
`src/data/vesselViews.js` builds `VESSEL_VIEWS` from. Like the aircraft sheet,
it is drawn from the project's procedural fleet models.

| Path                        | What it holds                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `vessel-views.webp`         | 4096 × 2496 px, lossless WebP: 64 px cells, 64 a row, 39 rows. Grey.                                                      |
| `vessel-views-half.webp`    | Its half-size copy: 2048 × 1248 px, 32 px cells.                                                                          |
| `src/data/vesselViews.json` | The layout and each subject's first cell, fleet model, bounding radius and model length in metres (`radiusM`, `lengthM`). |

Each subject owns 208 cells in 13 rings, 7.5° apart from straight above down
to the horizon: a ship is never seen from below. The subjects, in order, are
the kinds of `vesselKind` (`src/data/vesselTypes.js`): `cargo`, `tanker`,
`passenger`, `highspeed`, `fishing`, `tug`, `sailing`, `pleasure`,
`military` and `other`, then two hull shapes drawn within a kind, `dredger`
and `pilot` (`vesselShape`).

Vessels differ from aircraft in two ways:

- **Waterline.** A ship model's origin is its waterline. Each model is cut
  there before it is drawn, so no hull below the water shows, even from the
  horizon.
- **Paint.** The ship models are many colours (hull paint, decks,
  containers). The sheet makes every colour a light grey, black hull paint
  included, except the windows, which stay dark.

Hulls keep their true shape. Up close, a vessel's sprite grows to its true
length the way an aircraft's does: the subject's sphere over the sheet's fill,
scaled by the vessel's length over its model's (`vesselViewQuadDiameterM`).
`src/data/viewSheet.test.mjs` checks the image against its layout.

---

# Satellite View Sheet

`satellite-views.webp` is the sheet of shaded sprites drawn for tracked,
station, and nearby satellites on a renderer with the `viewSheets` capability.
Its manifest is [`src/data/satelliteViews.json`](../../src/data/satelliteViews.json),
which the app imports.

| Path                           | What it holds                                                                                                                                            |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `satellite-views.webp`         | 4096 × 1856 px, lossless WebP: 64 px cells, 64 a row, 29 rows. Grey: every pixel's red, green and blue are equal.                                        |
| `satellite-views-half.webp`    | Its half-size copy: 2048 × 928 px, 32 px cells, under the same `revision`.                                                                               |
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
| `transit-views-half.webp`    | Its half-size copy: 2048 × 1984 px, 32 px cells.                                                                                    |
| `src/data/transitViews.json` | The layout (`cellPx`, `columns`, `rows`, `ringStepDeg`, `rings`, `fill`) and each subject's first cell, bounding radius and length. |

## Layout

Each subject owns 208 consecutive cells across 13 rings, 7.5° apart from
straight above down to the horizon (a vehicle on the ground is never seen
from below). A subject is named after the fleet model it was drawn from
(`public/models/fleet/types.json`'s transit table): the 16 transit models
(`city_bus` to `high_speed`), then `fast_ferry`, cut at its waterline, `van`
and `car`, so every mode, GTFS route type and rail category has a view. Every
transit vehicle and Rail train with a course draws its view at icon size. A
train set of several cars is drawn as one of its cars (`CAR_VIEW_MODELS`,
`src/data/transitViews.js`): `metro`, `monorail`, `commuter_emu` and
`regional_dmu` as one car with a cab at each end, `intercity` as its
locomotive and `high_speed` as its leading end car, so the block's
`radiusM` and `lengthM` are that car's. A whole set would be under a pixel
wide at icon size; one car reads. Up close a view grows to its vehicle's true
size (`transitViewQuadDiameterM`), a train's to one car's length; only the 3D
model shows the whole train.

## Changing the sheet

The image and its manifest change together, as one pair: the manifest's layout
must describe the image, which `src/data/viewSheet.test.mjs` checks, and every
model the transit table names must have a block, which
`src/data/transitViews.test.mjs` checks. A rebake keeps the same frame
directions (`src/data/viewSheet.js`), so only the pixels and the sizes change;
new subjects go after the last one, so the others keep their cells.
