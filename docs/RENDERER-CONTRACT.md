# Renderer contract

The renderer contract is what the application asks of a 3D renderer. The
Cesium renderer draws the application through it, and the stub renderer
stands in for it in tests. The contract is version `0`. Today the application
still drives Cesium directly; later work moves the layers onto the contract
one family at a time.

The package exports these modules:

| Export                               | What it is                                                                             |
| ------------------------------------ | -------------------------------------------------------------------------------------- |
| `gods-eye-view/render/contract`      | The types, one `.d.ts` per port, plus the run-time member list and shape check         |
| `gods-eye-view/render/stub`          | A renderer that draws nothing, for tests                                               |
| `gods-eye-view/render/camera/events` | The camera port's events: `changed` per listener, `moveStart`/`moveEnd`, command hooks |
| `gods-eye-view/render/conformance`   | The conformance suite, reference scenes and visual comparison                          |

The pieces that do not depend on Cesium are exported too, each with its
own `.d.ts`:

- `gods-eye-view/render/input/router`: the input port's leases and routing;
- `gods-eye-view/render/camera/anchoredZoom`: the wheel zoom on the selected
  thing (`controls.zoomAnchor`): when a gesture anchors, its stop short of
  the thing and its steps, for a camera controller to zoom by the same rule;
- `gods-eye-view/render/stub/camera`, `.../stub/viewRectangle` and
  `.../stub/harness`: the stub's camera, its view rectangle and its
  conformance harness;
- `gods-eye-view/render/motion`: where a moving icon is drawn at a time;
- `gods-eye-view/render/iconSegment`: icon motion segments;
- `gods-eye-view/render/iconTrueSize`: true-size icon smooth-max, handoff
  thresholds, wall-clock dissolve and far-zoom glyph/view cross-fade maths;
- `gods-eye-view/render/recession`: how a set that recedes shrinks and
  fades its items toward the limb;
- `gods-eye-view/render/windStreamlines`: the wind field's streamlines;
- `gods-eye-view/geo/screenCluster`: screen-space clustering;
- `gods-eye-view/fleet`: fleet contacts as the Flights and Vessels layers
  draw them: the fleet model set and its loader, which model and size an
  aircraft or a vessel takes, the distances a contact's icon hands over to
  its model at, how a model is lit, tinted and posed, and the vessel hull
  sprites.

`src/render/neutralExports.test.mjs` checks that each is declared, that its
names match what it exports, that it type-checks under strict TypeScript and
that it imports no Cesium.

A camera controller takes the camera events from `render/camera/events`
and the geodesy it needs (`geodesicAt`, `horizonFrom` and the rest) from
`gods-eye-view/geo`, so it measures and fires exactly as the stub does. `CameraControllerFactory`
(`camera.d.ts`) types such a controller: what it is given (`NativeCamera`)
and what it gives back (the camera port and its two frame steps).

## Ports

A renderer is created by a `RendererPlugin` (`{ id, create(options) }`). It
exposes nine ports, each typed in its own file in `src/render/contract/`:

| Port      | File           | Covers                                                                  |
| --------- | -------------- | ----------------------------------------------------------------------- |
| `frame`   | `frame.d.ts`   | The render-on-demand loop, frame phases, continuous holds, scene time   |
| `globe`   | `globe.d.ts`   | Base (photoreal, terrain, vector, imagery), imagery layers, split, sky  |
| `draw`    | `draw.d.ts`    | Draw sets: icons, points, lines, shapes, models, quads, meshes, fields  |
| `camera`  | `camera.d.ts`  | Pose, views, flights, `lookAt`, follow, user controls, events, matrices |
| `query`   | `query.d.ts`   | Picks, projection, rays, heights                                        |
| `input`   | `input.d.ts`   | Pointer events with their pick made, leases, stock behaviours           |
| `effects` | `effects.d.ts` | Screen styles, bloom, sharpen, screen modulation                        |
| `credits` | `credits.d.ts` | Data credits owed                                                       |
| `quality` | `quality.d.ts` | Quality knobs, device facts, frame signals                              |

Version `0` is still being shaped, and not only by additions. Members
were removed or replaced (among them `camera.move`, `look`,
`rotateAround` and `zoom`, now step views placed with `setView`;
`query.sampleHeightNowMany`; `input.ctrlWheelZoom`, now the `ctrlWheel`
zoom input), `depthFailColor` and `depthFailDash` became one `depthFail`
style, and quality settings became detail only. The Cesium port and the
stub follow those changes.

Some members and options were added to version `0` later. Each is
optional:

- `globe.isGlobeVisible()` (capability `globeVisibility`) reads back whether
  the globe surface is shown, for code that holds only the scene.
- `camera.followFrame()` (capability `followFrame`) reads the frame the eye
  is placed in, as a column-major 4×4 matrix to ECEF: a follow's own frame
  (east-north-up, or the orbit frame `autodetect` chose), a `lookAt`
  target's east-north-up frame, or the identity. `setView` keeps that frame
  while it places a world pose. A share link's follow offset is
  re-expressed in it, satellites included.
- `camera.followLift` (capability `followLift`) is how far above the canvas's
  middle a follow shows its target, as a share of the canvas's height (0, the
  middle, to under 0.5). The view turns down from the user's own eye, and only
  where that would take it past straight down does the eye move too
  (`render/camera/followLift.js`). `followOffset` stays the user's eye, which
  looks at the target, and gestures act on it: the Cesium port gives it back
  to the camera before each frame's input and shows the lifted one from the
  end of the frame's updates. The application sets it above a phone's open
  sheet (`src/ui/followAboveSheet.js`).
- `camera.visiblePoints(points, horizonMarginM)` (capability `pointVisibility`)
  is whether any of the points may be on screen: `false` only when their
  bounding sphere is outside the view or all of them are below the horizon
  of the WGS84 ellipsoid shrunk by `horizonMarginM` metres; `null` when it
  cannot tell (not a 3D scene, an empty point set, or a non-finite point or
  camera vector), and callers count that as visible. Supply a finite,
  nonnegative margin smaller than the shortest WGS84 radius.
- `camera.eyeHeight()` (capability `eyeHeight`) is the eye's height above
  the ellipsoid in metres, `pose().height`, read without making a pose of
  the caller's own: a check on every drawn frame allocates nothing while the
  camera stands.
- `globe.surfaceVersion()` (capability `surfaceIdentity`) is a number that
  changes whenever what surface heights answer against changes (base,
  terrain or photoreal route swapped, the globe shown or hidden) and never
  otherwise (not on camera moves or tile loads), so the application can key cached
  heights by it. `isSettled('surface')` says whether that surface has
  loaded what is in view; a renderer without it answers `surface` as `base`.
- `SurfaceShading` is `hillshade`: view-lit shading of the drawn terrain's
  own relief (the ellipsoid's curvature where terrain has no normals) that
  only darkens, at most `strength` opacity. The Cesium port draws it as a
  globe material it takes only while no one else holds the globe's
  material.
- Fields: `windStreamlines` takes `alpha` (changed without a rebuild) and
  `paused`; `rasterShell` replaces `detailWindow` with
  `detail: {image, rectangle}`, a sharper image drawn in place of the base
  one, takes `cloudKey` (0..1, the infrared cloud key applied as it draws,
  changed without a rebuild), and says how shells stack, blend and update.
  `FieldHandle.on('drawn')` says once per spec or `update` that it is drawn,
  never while hidden. These change `fields` itself rather than add to it, so
  the renderer follows them where it lists `fields`. The Cesium adapter
  lists `fields` and draws `rasterShell` and `windStreamlines`. It reads the
  grid's samples as points, the first column at `rectangle.west` and the
  first row at `rectangle.north`, rows running south. Over the whole globe
  its paths wrap east and west; over part of it they seed inside the
  rectangle, equal-area, and stop at its edges.
- `ModulationSector` gains `radius` and `floor` and says what it modulates:
  icons, points and models dimmed toward `floor` outside the band, the map,
  lines and shapes as they are, picks unchanged. Its pass is named
  `screenModulation`. This changes `screenModulation` itself; only the stub
  lists it, and the Cesium adapter does not draw it yet.
- `camera.on('changed', cb, { threshold })` measures each listener by its
  own threshold under the capability `cameraChangeThreshold`; a renderer
  without it fires every `changed` listener at 0.5.
- A line item's `depthFail` style, solid or dashed, draws the parts behind
  the surface (the Draw tool's rubber band is dashed there too); without one
  they are hidden.
- `LineItem.preserveDashOnDepthFail`: a dashed draped line drawn over the
  surface (`clampTo: 'overlay'`, or where the renderer cannot drape) keeps
  its dash where the surface hides it instead of the solid colour it draws
  there by default (the Context ring over mountains and 3D tiles); it is
  still hidden past the horizon.
- `LineItem.ageFade` (capability `lineAgeFade`, `LineAgeFade`) fades a
  line with the age of its points on the scene clock (`frame.setTime`):
  each position has a time, a point's recency is
  `1 - clamp((now - time) / windowMs, 0, 1)`, running evenly between
  positions, and the line's colour (its style's or a segment's) draws at its
  alpha times `mix(alphaFloor, 1, smoothstep(0, 1, recency))`, times
  `mix(squaredAlphaFloor, 1, recency²)` with `squaredAlphaFloor`, and
  `widthPx` times `mix(widthFloor, 1, recency)` wide with `widthFloor`. Time
  passing changes the drawing, not the line, so a trail whose points stay
  put is never sent again; new times with new positions are an ordinary
  update. A renderer without the capability draws the line unfaded. The
  Cesium port lists it where its context has floating-point textures: an
  aged line's material reads its points' times from a small texture and the
  scene's time from a uniform set each frame, per fragment (draped lines
  along their length, others per vertex), and an undraped one moves and
  recolours in place in its polyline collection. The check
  `draw.lines.ageFade` covers it, draped and not, narrowed too.
- `LineAgeFade.showMs` (capability `lineTimeWindow`) draws only the part of
  an aged line within `showMs` of the scene clock: where its time, running
  evenly between positions as the fade's does, is after now or before
  `now - showMs`, it is not drawn (nor picked), cut there along the line,
  not at a position. The cut follows `frame.setTime` as the fade does, so a
  moving object's trail can be its whole track, sent once and drawn from
  `showMs` ago up to where the object is now; `Infinity` cuts at now alone.
  A renderer without the capability draws the whole line. The Cesium port
  lists it with `lineAgeFade` and discards by time in the same material;
  the check `draw.lines.timeWindow` covers it, draped and not.
- `LineItem.breaks` (capability `lineBreaks`, `LineBreaks`) draws one line
  as several runs, so many lines that share one style can be sent as one
  item: thousands of moving objects' trails as one line, say, which the
  renderer then handles as one item instead of thousands. Each break is the
  index `i` of a position that starts a new run, sorted, with
  `0 < i < positions.length`; the segment from position `i - 1` to `i` is
  not drawn nor picked, and the line does not join across it: each run has
  two ends of its own, capped and joined as a line of its own would be.
  `segmentColors` and `segmentShow` stay one a pair of neighbouring
  positions (`j`, from position `j` to `j + 1`), so the entry of a pair
  across a break is ignored; `ageFade.times` stays one a position; and
  `revealFraction` runs along all the runs, in order, as one length (the
  gaps have none). It is an optimisation: a renderer without it is never
  sent `breaks`, and is sent the same lines as an item a run instead,
  drawing the same picture. The Cesium port lists it and draws a line
  in runs a piece a run (a polyline each in the set's collection, undraped;
  a ground polyline each, draped; a primitive each with a depth-fail style
  or in the sky's frame), each taking its own points' times, share of the
  reveal and segment colours, and picked as the line. A draped solid line
  with segment colours stays one ground instance a segment, none across a
  break. Colours and shows change in place; new positions, times, reveal or
  breaks draw the line anew. The check `draw.lines.breaks` covers it,
  draped and not, with segment colours and without, and
  `draw.lines.breaks.timeWindow` a line in runs cut by time whose first
  run is later than its second, each run cut by its own times.
- Renderers with the `setDrawn` capability return `DrawnSet`s for shapes and
  lines. Other adapters keep the base `DrawSet` events. `DrawnSet.on('drawn')` says
  once per write (`set`, `upsert`, `remove`, `clear`, `setColumns`), or once
  for writes made before one is drawn, that the set's latest write is drawn
  whole, or is from the next frame drawn on; never while hidden. A set
  disposed or hidden in the listener is gone in that same next frame, so a
  layer can keep items in one set until the set that takes them over says
  it draws them, with no frame where neither does (the Fire Perimeters
  layer hands a fire's fill or edge from one set to another so). A renderer
  without the capability never fires it. The Cesium port lists it: a set
  whose write builds ground primitives tells it as they swap in
  (`swapReady`), any other after the next frame drawn. The stub tells it
  after the next frame rendered while the set shows. The check
  `draw.sets.drawn` covers it on a shape set and a line set.
- Renderers with the `backgroundLines` capability build a line set made with
  `SetSpec.build: 'background'` off the frame: each write that builds the
  set anew is built over the frames that follow instead of in one, even
  while the set is hidden (`show: false`, `alpha: 0`), and draws once all
  of it is built, the same as a set built at once draws it; until then the
  set draws what it drew before. `DrawSet.ready`, on every set of such a
  renderer, says whether the latest write is built: false while it builds,
  true once it is (a failed build counts), at once for a write that draws
  nothing, and always for any other set. Reading it allocates nothing, so a
  layer can make a set hidden, poll `ready` each frame, and show it once it
  is ready. The default, `build: 'sync'`, builds as before. The Cesium port
  lists it: a background set's lines drawn over the surface (a batch of
  plain ones, a line in runs batched, a line with a depth-fail style) are
  built by Cesium's workers (`asynchronous: true`, all else the same), its
  host hidden and updated hidden until they are built, its old host drawn
  until then (`draw.js`); lines changed in place are still built at once.
  `drawn` waits for the build too. The stub lists it, every set ready at
  once. The check `draw.lines.background` covers it.
- A solid line's `outline.widthPx` is the outline's whole width, half on
  each side, inside the line's own width: an 8 px line with a 4 px outline
  is 2 px of outline, 4 px of colour and 2 px of outline, as Cesium draws
  it. The check `draw.lines.outline` pins it.
- A shape's `lit` chooses shading by the renderer's fixed light (true) or a
  flat colour (false); omitted, extruded shapes are lit and the rest flat,
  as before. The Cesium port lights unclamped shapes only
  (clamped ones drape unlit). The `shapes-lit` scene draws both.
- `SetSpec.recede` (`RecedeSpec`, for icon and model sets) makes a set's
  items shrink and fade toward the globe's limb, replacing the icon item's
  own `recede` flag. Its parameters (each optional: where receding starts
  as a share of the limb's distance, the scale and haze reached at the
  limb, the least focus × haze draws with, and the eye heights over which
  it all eases off for a view of the whole globe) and the maths are
  `render/recession`'s, so the renderer draws exactly those factors: an icon
  draws at its scale times the scale factor, and an icon or model at its
  alpha times `max(combinedAlphaFloor, focus × haze)`. `ModelItem.focus`
  dims a model as `IconItem.focus` dims an icon. It changes live
  (`setOptions`). The Cesium port draws a receding icon set on the GPU,
  the factors worked out in its shader, and fades a receding model set's
  models each frame before the scene draws, writing a model's colour again
  once its focus and haze move by more than 0.005. The check
  `draw.sets.recede` makes and changes both kinds, and
  `draw.sets.recede.models` reads a receding model's pixels: at focus 0.25
  it draws faded, and a `combinedAlphaFloor` of 1, set live, brings it back.
- `SetSpec.drawOrder` stacks sets drawn over depth: a higher one draws over
  a lower one and is picked first; equal ones keep the order they were
  made in. The Cesium port stacks opaque icons and points by it;
  translucent ones blend order-independently there. A line set at or below
  `TRAIL_DRAW_ORDER` (with no explicit `blend`) draws alpha-blended after
  globe and 3D-tile passes and before `Pass.OPAQUE` (via Cesium's
  `Pass.VOXELS` pass). Within each camera frustum, both visible and
  terrain-dimmed (`depthFail`) trail segments composite under opaque
  sprites, single-pass translucent sprites, 3D models and translucent icon
  edges, and colour-ID picks keep `Pass.VOXELS` so sprites win clicks at
  crossings while exposed trail segments stay pickable (a nearer frustum's
  trail still draws after a farther frustum). Ground-clamped lines keep
  their classification passes (already before `Pass.OPAQUE`). Depth-only
  pick passes restore the command's original pass and render state.
- `SetSpec.drawOrder` also stacks sets of ground items (clamped shapes,
  draped lines): a higher one draws over a lower one and is picked first,
  whatever order they were made or first drawn in; equal ones stack as the
  renderer stacks them (on Cesium they keep the places they have: a set
  drawn for the first time comes on top of its order). Ground sets at or
  below `TRAIL_DRAW_ORDER` (trails, rail routes) stack over every other
  ground set, as they did before ground sets stacked by order. A set
  holding any ground item stacks as ground. Sets clamped to an `overlay`
  draw in a pass of their own over the ground, whatever their order. The
  Cesium port sorts the hosts holding ground primitives among their own
  slots, lower order earlier, and moves a rebuilt set's retiring host
  with it. A moved ready ground primitive keeps drawing from the next
  frame, without a rebuild. The check `draw.drawOrder.ground` covers it.
- A rectangle shape's `rotation` (radians counter-clockwise) turns it about
  its centre in longitude and latitude, as a KML ground overlay turns, and
  its image fill turns with it. The Cesium port drapes image fills too, each
  on a ground primitive of its own.
- `camera.controls.keepEarthFramed` (capability `keepEarthFramed`) stops
  the user's outward zooms at a whole-Earth view (about 40,000 km, or
  higher where a camera command left the eye) and, from high up, turns the
  view down toward the globe so the whole Earth stays in frame; camera
  commands are not held to it and end its turn. The Cesium port eases the
  view until the Earth's limb is 8° below its centre line above 300 km
  (`zoomOutGuard.js`). The application turns it on where a renderer has it.
- `camera.controls.zoomAnchor` (capability `zoomAnchor`) is a function that
  answers the selected thing a wheel zoom can head for (`ZoomAnchor`: where
  it is drawn, which thing it is, its follow minimum, its speed on screen),
  or null. A wheel gesture that starts zooming in with the cursor on that
  point moves the eye along its ray to it, so it keeps its pixel, and eases
  to a stop short of it (`render/camera/anchoredZoom.js`), staying on that
  thing until the wheel rests; any other wheel zooms as before. The Cesium
  port listens on the canvas ahead of Cesium's own handler and holds
  Cesium's wheel zoom for the anchored gesture, leaving the events to every
  other listener (`anchoredZoom.js`). The application sets it to the current
  selection where a renderer has it.
- `query.occlusionTest()` (capability `occlusionTest`) tests many points
  against the depth of the frames drawn without waiting for the GPU; the
  detection overlay leaves out the street vehicles it finds hidden. The
  Cesium port builds its test with `gods-eye-view/render/occlusion`
  (`createDepthOcclusionTest`, given a `DepthSource`: depth packed into
  RGBA8 or a depth texture, standard or logarithmic, with the view it was
  drawn from).
- `query.pickPositionsAsync(points)` (optional) answers `pickPosition`,
  `pickEllipsoid` and the globe pick along each point's ray for several
  points of one drawn frame, a frame or two later, without the main thread
  waiting on the GPU; null where the renderer cannot (the synchronous picks
  answer there). Its promise resolves null when the renderer is disposed
  first and rejects when the read fails. The Cesium port copies the pick-depth texels into a pixel
  buffer after the frame, fences them and decodes them as Cesium's own
  `pickPosition` would in that frame (`render/cesium/depthReadback.js`),
  with WebGL 2, depth textures and opaque depth picking in 3D. Context's
  Inspect reads its view's centre and corners this way.
- `RendererPlugin.applicationHooks(renderer)` hands the application what
  lies beside the contract (`ApplicationHooks`); see
  [The application and its renderer](#the-application-and-its-renderer).
- `frame.renderNow()` throws when the frame fails to draw. With
  `{ifDue: true}` it runs one tick of the loop now, as the loop's own would
  (camera flight, input, clock), and draws only a frame that is due.
- `ModelItem.parts` (capability `modelParts`, `ModelPartState`) poses a
  model's moving parts. It applies to a model whose mesh carries a `_PART`
  vertex attribute (each vertex's part index) and whose root node's glTF
  `extras.parts` is its part table: each part's name, kind (`body`, `spin`,
  `hinge`, `slide`, `deploy`, `separable`, `marker`), pivot, axis, limits,
  rest and parent. `spin` turns parts at degrees a second, advanced by the
  renderer on its own clock (a change of rate goes on from the angle
  reached); `deploy` sets parts between stowed (0) and deployed (1);
  `poses` moves, turns, hides or highlights a part by name, in the model's
  glTF frame (forward −X, up +Y, right −Z). It changes live without loading
  the model again. A model without a part table ignores it, and a renderer
  without the capability, or that cannot pose parts, draws the model
  whole, at rest, as its file draws it: the application runs fully without
  it. The maths is `gods-eye-view/render/modelParts` (`partMatrices`:
  deploy, then spin, then the pose, then the parent's), so a renderer that
  poses parts draws exactly those; with `axisScale` the parts turn rigidly
  in the stretched model. The Cesium port lists it and poses parts where
  its context is WebGL 2 with floating-point textures, drawing models whole
  elsewhere. A posed model gets a custom shader that moves each vertex by
  its part's matrix, read from a small texture written in place when the
  parts change and each frame a part of a model in view spins (a model out
  of view or under 4 pixels across is not turned and asks for no frame),
  composed with `maskColor`, `unlit` and `thermal`. A moved part's material
  normal (its normal map and back-face flip kept) turns by the inverse
  transpose of its matrix, exact under `axisScale`; a hidden part draws
  nothing and a highlighted one is mixed toward its colour. A model at rest
  keeps the shader it had, and part shaders go with the draw port. Cesium
  culls and picks a model by its bounds as its file draws it, so a part
  moved outside them (a large `offsetM`) draws only while those bounds are
  in view, and is not picked there. The check `draw.models.parts` poses,
  hides, moves, clamps and spins the parts of a model built in code
  (`render/conformance/partsModel.js`): a move right lands a quarter turn
  clockwise of a move forward, a mesh node turned, scaled and moved changes
  nothing, a move stretches with `axisScale`, and a slide and a hinge stop
  at their limits. The live layers drive it from each vehicle's record
  (`src/data/modelPartDrivers.js`).
- `ModelItem.animation` names one of a model's glTF animations, looped by
  the wall clock for as long as the item has it, so it plays on while the
  scene's clock is paused or moved. Every renderer reads it, under no
  capability; one that cannot play glTF animations, and any model without
  that animation, draws the model still, as its file draws it. The Cesium
  port adds it to the model's `activeAnimations` once the model is ready
  (`loopAnimation`, `src/render/cesium/drawModels.js`), playing while the
  scene's time is paused, and asks for frames while an animated model is in
  view.
- `DrawPort.views(id, sheet)` (capability `viewSheets`, type `ViewSheet`)
  registers a sheet of views, grey unless it says `colour: true`. A grey
  sheet's views take the icon's colour; a colour sheet's views keep their
  own colours, drawn with a white tint (the icon's alpha still applies),
  while the view's fallback keeps the icon's colour, also as they fade.
  Registering the same id again replaces it
  unless a live view icon's frames would run past the new layout. In that case
  it throws a `RangeError` and keeps the previous sheet.
  Register the sheet before drawing an icon with a `ViewRef` image
  (`{views, first, fallback?, upright?}`). The icon draws the frame that shows
  its subject from the eye. It requires `rotationMode: 'course'` and takes no
  `imageLod`. A set draws from at most two sheets, the first two its views
  name; a write with a view of a third is refused whole. Until the sheet
  loads, and for good if it fails, the icon draws its fallback along its
  course, upright on screen with `upright: true`, or nothing if omitted.
  Cesium offers this on WebGL 2 and keeps each texture for the context's
  life: each icon set holds its two sheets in two textures, a grey one as
  grey and alpha and a colour one as red, green, blue and alpha, and each
  row reads its own (`src/render/cesium/iconSetPrimitive.js`).
  Layers send flat images to renderers without the capability.

The Cesium port lists `gpuTiming` where its context has
`EXT_disjoint_timer_query_webgl2`: while anyone listens to frame signals,
each drawn frame is timed on the GPU from `preRender` to `postRender`, and a
signal carries `gpuMs` of the newest frame whose timing has come back (a
frame or more late; a disjoint timing is dropped). Without the extension it
answers `gpuTiming: 'none'` and lists no capability. The check
`quality.signals.gpuTiming` pins both.

The Cesium port lists `modelAtmosphere`: Cesium scatters drawn models
through the atmosphere in the same stage as its distance fog, so models take
it while `globe.sky`'s `fog` is on.

`weather` adds `globe.weather`: clouds, fog, haze, rain and snow drawn
around the view, each a strength from 0 to 1, with the wind they drift on.
`src/render/weather.js` (exported as `./render/weather`) keeps and clamps
them (`mergeWeather`), and `./weather/effects`
turns a weather observation into strengths (`deriveWeatherEffectProfile`).
The application sets none, and the Cesium port does not list it. The strengths say what
is observed (`clouds` is the fraction of the sky covered), not how it is
drawn: the renderer draws clouds, fog and haze its own way, with clouds
placed by scene time and the wind, and shading the ground under them where
the sun lights it. The checks `globe.weather`, `globe.weather.drawn` and
`globe.weather.sceneTime` (pixel checks) pin it.

How the sky, atmosphere, haze, lighting and the frame's tone mapping and
exposure look is the renderer's own: `globe.sky` switches parts on and
off, and no check compares colours. With
`atmosphere`, `fog` and `lighting` off and clear weather a renderer applies
none of its look, so the checks that read an exact colour (`bareSky` in
`checks/ports.js`) set that sky first. The
reference images under `src/render/conformance/goldens/visual/` are the
Cesium renderer's own, for checking it against itself.

The Cesium port lists `followAutodetect`: an `autodetect` follow is
Cesium's own AUTODETECT tracking frame, east-north-up on a still or slow
target and an orbit frame (x along the inertial motion, z up) on a fast
one. The stub's is a frame along the ground track, so an autodetect
`viewFrom` reads differently on each; the check `camera.follow.autodetect`
pins what both share (the range kept, north-up when still, the frame on the
target standing up).

A follow target's `transitionS` makes the first framing a move instead of a
jump: from its first frame the eye is in the target's frame, and over
`transitionS` seconds of wall time it goes from where it stood to
`viewFrom`, by the one rule in `src/render/camera/followTransition.js`
(its offset and its view each turned and eased with smoothstep, the view
ending on the target with no roll). The Cesium port, the stub and a camera
controller import that rule rather than restating it. The tracked aircraft
and followed trains use it with a `viewFrom` taken from the camera
at the click: the eye's own view direction at its own range from the target,
so neither changes and only the eye's place moves, sliding the target to the
centre. The check `camera.follow.transition` pins it.

The Cesium port draws clamped shapes of every kind. A clamped outline is a
draped line (a ground polyline a ring, under the shape's pick id; an outlined
clamped shape is rebuilt on any change; a pulsing one pulses through its line's
material, as an image fill pulses through its image material's colour). What
a ground primitive cannot drape stands on the surface unclamped, the surface
read when the set is built: an extruded shape from the lowest surface height
under it up to its `extrudeHeight`, a wall with its foot on the surface under
each position and its heights above it, and an image fill where the scene
cannot drape materials (no depth textures). The check `draw.shapes.clamped`
draws each.

A clamped point or icon given a `floor` (`Placed.floor`: the ground's height
under it as the application knows it, its ground floor) may be drawn
unclamped at that floor while the eye is far from it, and clamped as its
`height` says up close. The Cesium port does this
(`src/render/cesium/flooredItems.js`): each such item clamps once it comes
within 2,000 m of the eye and stands on its floor again past 2,500 m, the
band keeping it from switching back and forth at one distance. Clamped, it
is placed where Cesium's own clamp places a billboard, by the same reads
(one as it comes near, then one each time a tile loads under it); on its
floor it reads nothing. The item reaches its set unclamped at the height
chosen, so a switch moves it on the primitive that draws it and it is shown
in every frame across the switch. A switch is not a step: the item moves
from where it is drawn to its new height over 400 ms (`FLOOR_BLEND_MS`,
eased), written each frame with no read and nothing allocated, frames asked
for while it moves; it then stands where the clamp (or its floor) puts it.
An item's distance changes by no more than the eye moves, so each is looked
at again only once the eye has moved as far as it stood from crossing the
band: a frame in which none can cross, writing and blending nothing, does no
work and allocates nothing, and a write of a set's other items (none floored,
nor ever was) is handed to the set as it is.
With the capability `flooredItems`, `DrawSet.flooredHeight(id)` tells the
height an item is drawn at now, blend included, so a label or card drawn at
it follows it (`pinAnchor`, `src/data/floorPins.js`). A renderer that
ignores `floor` clamps the item at any distance.

A set clamped as an overlay (`clampTo: 'overlay'`) draws its clamped flat
fills and outlines, and its draped lines, as a flat layer over everything:
on the ellipsoid, after the 3D tiles and terrain and without their depth, so
neither hides them, and never draped onto the tiles (a ground primitive's
volume, hundreds of kilometres wide, streaks through photoreal tiles at globe
scale). Only the ellipsoid hides them: nothing past its horizon from the eye
is drawn, so the far side of the globe never shows through. The GNSS
integrity cells draw this way. The Cesium port draws the fills as one
primitive on the ellipsoid, cut every tenth of a degree so their edges follow
the curve, in the translucent pass with no depth test (`overlayFillAppearance`
in `src/render/cesium/draw.js`); their outlines, and draped lines, are drawn
as it draws draped lines where it cannot drape (`overlayLine`: on the
ellipsoid's curve, and in their colour where the surface hides them). Fills
and lines alike drop each fragment past the ellipsoid's horizon in their
fragment shaders (`OVERLAY_HORIZON`), tested at the surface point over the
fragment, since flat triangles and straight pieces pass metres under the
ellipsoid: a line crossing the limb shows only its near part. The test is
written so float32 decides it a few metres from an eye a metre up and
within metres of the true horizon from any height, counts an eye under the
ellipsoid as a metre up so low ground keeps its overlays,
and tests a line's fragments along the segment as drawn, cut at the near
plane. Overlay fills are colours only
(an image fill is refused); icons, points and models clamp to an overlay as
to `both`, and extruded shapes and walls stand on the surface as with
`both`. The check `draw.shapes.overlay` draws one with the globe hidden and
one past the horizon behind it.

The Cesium port takes every kind of `ImageRef` wherever an image is drawn
(icons on billboards and on the GPU, line patterns, shape fills, quads and
raster shells): a URL, SVG, a blob (by an object URL made once per blob,
revoked once the blob itself has been collected; a material drawing a blob,
a quad's among them, holds it while it lives, since a material loads its image
on its first draw, even after the atlas slot it came from has a new one; a
quad given another source lets the old blob go with its old material, once the
frame has drawn), a
keyed canvas, and an atlas slot as the image it holds (an icon waits for an
unregistered slot; anything else refuses it). The check `draw.icons.images`
draws each kind on still icons and in a set that recedes.

Icon sets with `cluster` (`ClusterSpec`) cluster the same way on every
renderer: `clusterScreenPoints` (`src/geo/screenCluster.js`) over the shown
icons in front of the eye and above the horizon, in the set's order, boxed at
their drawn size, the last pass's clusters kept. A cluster draws one icon at
the mean of its members' positions in place of its members (`icon(count)`,
else a default badge with the count, at the seed's size). A pick on it
answers one hit a member, seed first, each with the member's own `set`, `id`
and `meta` and the cluster's position, so `pick` gives the seed and
`drillPick` every member. Clusters are made again in the frames drawn after
the camera moves or the set changes, never on a timer. The Cesium port draws
a set's cluster icons in a billboard collection of their own and hides the
members' billboards. A set on the GPU (`columns`, a set that recedes, or moving,
proxy-picked or level-of-detail icons) clusters its rows where their segments
(and ground) put them at the frame's motion-clock time, hiding the members'
rows; while rows still move it clusters again every frame. The checks
`draw.icons.cluster` and `draw.motion.cluster` (members coming to rest on
their segments) draw a cluster, pick it, and part it by moving in.

Icon sets on the Cesium GPU path draw what its billboards draw: pixel offsets, `bottom` and `top` anchors, screen and axis
rotations (turned as Cesium's billboards turn), `fadeByDistance`,
`displayRange`, and `clampGround` / `relativeGround` heights. Each row reads
these from a float texture by instance, so the 16 vertex attributes hold;
WebGL 1 has no such fetch and refuses them. A clamped row stands on the
ground taken between the heights under its segment's two ends, sampled after
a frame draws, 256 ends a frame across the port's sets: loaded terrain first,
then (but for `clampTo: 'terrain'`) the drawn surface, eight a frame. They are
sampled again when the globe's tiles finish loading and, clamped to more than
terrain, every 5 s. The check `draw.motion.look` draws each on a moving icon.

A set's `blend` holds for every kind of set: omitted, opaque parts draw
opaque with depth writes and translucent ones blend without; `opaque` draws
every item opaque, its alpha ignored, with depth writes; `translucent` blends
every item without depth writes, even at alpha 1; `additive` adds each item's
colour times its alpha, without depth writes and still depth-tested. It
changes live (`setOptions`, from the next frame; models do not load again).
The Cesium port builds billboards and points in Cesium's blend options, and
turns every set's draw commands to its blend each frame before the scene
sorts them (`src/render/cesium/setBlend.js`): additive ones draw after every
opaque command and before the translucent pass, which blends
order-independently and would undo the addition; ground commands keep their
pass and stencil and only blend differently. The checks `draw.sets.blend`
(points, icons, lines, shapes) and `draw.models.blend` read the pixels.
`draw.models.paint` reads a lit model's vertex paint (`COLOR_0`) at a fixed
sun: its colour by day, still its colour (not black) with the sun below the
horizon, and its paint kept under a tint mixed in.

A model item may bring its glTF bytes (`gltf`): the renderer builds it from
them and never fetches its `url`, which stays the model's identity, so a
model set loaded up front (the procedural fleet models, GLBs compressed with
`EXT_meshopt_compression` and `KHR_mesh_quantization`) is never fetched
mid-session. `axisScale` stretches a model along its own glTF axes on top of
`scale` (a hull drawn at its reported beam), `maskColor` paints a colour
where the model's `_TINT` vertex attribute marks it (a vehicle in its route's
colour), and `clip: 'belowOrigin'` draws only what is above the horizontal
plane through its position (a hull above its waterline). Each changes live.
The Cesium port passes the bytes as the model's `gltf` with its url as the
base path, scales its model matrix along the axes Cesium's glTF axis
correction turns them to, paints the mask in a custom shader per colour
(unlit under `unlit` shading, left out under `thermal`), and clips with a
clipping plane through the model's origin. The checks `draw.models.bytes`
and `draw.models.fleet` cover them.

An articulated model's joints are its item's `nodes`: transforms of the
model's named glTF nodes, each a column-major 4×4 matrix in the node's
parent frame that replaces the node's own (the ISS's solar arrays,
radiators, dishes and arms). They change live; a node whose name leaves the
map goes back to its authored pose, and names the model lacks are ignored.
A renderer that poses nodes lists `modelNodes`; one without it draws the
model as authored. The Cesium port lists it, and writes each node's matrix
once the model is ready, and again only when its numbers change. The check
`draw.models.nodes` moves the harness model's node off the screen's centre
and back.

Imagery layers (`globe.imagery`) are required. A `single-image` layer takes
its picture from `url` or, in place of it, from `image`: a canvas the
application has painted, whose pixels stay unchanged while the layer uses it
(a new picture is a new layer). It needs no capability: every renderer
draws it. A spec that gives both, or gives `image` to any other kind, is
refused with a `TypeError` and adds no layer. The Cesium port draws the
canvas as one tile over the layer's rectangle
(`src/render/cesium/imagery.js`), and the stub refuses the same specs. The check `globe.imagery.canvas` adds one and reads its colour where
the harness draws pixels. The air-quality model field is drawn this way on
the globe (`src/layers/airQuality/fieldDrawing.js`), each step's picture added
clear under the one shown and swapped in once `isSettled('imagery')`, and over
photorealistic 3D tiles as a `rasterShell` field. The application does not
test for it, since every renderer draws it.

The Cesium port draws timed imagery (`imageryFrames`): a layer given a timed
source hides its own imagery and draws each frame its clock shows as a Cesium
imagery layer just above it (in `blend` mode the later frame over the earlier
at its share of the way, as a layer's `alpha` blends), with the next
`prefetch` frames (1 by default) loading unseen at alpha 0. A video source is
seen every 250 ms of each segment (at most 1,200 times a segment), each tile
the video its URL names for it (or one video over the layer's rectangle for a
`single-image` layer), seeked to the time's share of its length. A tile is
drawn once its video has presented the frame there
(`requestVideoFrameCallback`, where the browser has it), not when its seek
ends: a video drawn before it presents its first frame draws nothing. A layer
keeps its 48 most recently seen tile videos; a tile waiting on one it lets
go, on a seek that takes over 10 s (60 s for the seek past its end that
learns the length of a video that does not state it), or on a frame not
presented within 10 s of the page being shown, fails rather than waiting. A
video whose seek did not end, or that presented no frame, is let go, so the
next tile loads a fresh one; one that failed to load (or to say how long it is) fails its tiles
at once for 3 minutes, then loads again. `frameReady`
names the nearest frame's time once every globe tile drawn shows that
frame's own imagery (`src/render/cesium/imageryFrames.js`). The checks
`globe.imagery.frames` and `globe.imagery.video` cover both.

It also draws `decoded` sources (`imageryDecoded`): tiles the application
makes itself and hands over as finished images. Their slots are times: the
source's `slotAt` names the slot a time shows and `prefetch` the slots held
ahead, of which the first `prefetch` (the option, 1 by default) load unseen.
Each slot is a Cesium imagery layer in the layer's tiling whose tiles are the
images the source's `tile` answers, asked as `shown` or `prefetch`; a
deferred tile is asked again on a later frame, a missing one draws its
parent's, and a slot let go aborts the tiles it still waits on and closes an
image that arrives after. A time with no slot draws nothing and announces
nothing; `frameReady` names the slot shown once it is drawn. The check
`globe.imagery.decoded` covers it.

Every Cesium draw set takes `setColumns` (`columns`): icon sets on the GPU,
any other as the rows the columns make over the items it holds, each row the
item of that id with the columns' fields over it, replacing every item as
`set` does (`columnRows` in `src/render/cesium/draw.js`, as the stub does).
`renderer.shape` holds on Cesium.

The Cesium port also draws `pattern` line styles (the image repeated `repeat`
times along the line, in the translucent pass; draped too), lines in the
`inertial` frame (turned each frame by the set's motion clock, a depth-fail
style included; never batched; a draped one is draped where the sky is, turned
into the fixed frame, and draped again each second of its clock), segment
colours and shows on lines of every mode and style (a draped solid line as
ground instances, any other as a primitive a segment with a material of its
own, recoloured and shown in place; an arrow's head on its last segment, a
pattern keeping its image; the check `draw.lines.segmentStyles`), and image
fills on clamped ellipses, cut finely so a round image (the launch pad zone's
rim) runs round. A clamped colour fill whose geometry alone changes is drawn
alone where it now is, in the same frame. A hidden line that cannot settle
into a static batch leaves its polyline collection until it shows again, since
the collection draws every line it holds.

The renderer itself (`renderer.d.ts`) adds capture, pixel reads, settling,
resize, context loss and `destroy`. `common.d.ts` holds the shared shapes
(ECEF positions, colours, listener semantics) and the capability list.

The rules that hold everywhere:

- **The application keeps its own records.** It never reads a renderer to learn its own
  state, only what the renderer measures: picks, depth, heights and
  readiness.
- **Capabilities.** An optional member (`?`) exists only with the capability
  its documentation names first. A required member that names a capability
  always exists, and without the capability it answers null or empty.
  Quality support is listed by `quality.knobs()`, not by capabilities.
- **Picks see the scene before effects.** A style that moves pixels does not
  move what is picked, so the application maps a pointer through its own
  style first
  (`src/input/sensorPick.js`, through the lens in `src/styles/sensorWarp.js`).
- **Animated styles may step.** A style with `timeHz` steps its `time` at
  that rate and asks for one frame a step instead of holding the loop, so an
  idle scene redraws only that often. A style with `passes` runs them before
  its own shader over the same frame colour and reads each one's output by
  its `texture` name (the Cesium port builds one composite stage). A bounded `drillPick` (`limit`) also bounds
  its work: it looks through at most `max(limit, 16)` things under the
  pointer.
- **Heights are physical.** All heights are metres above the ellipsoid,
  unexaggerated. Only drawing follows exaggerated terrain.
- **Listeners** run in subscription order. A listener removed during
  delivery does not run; one added during delivery runs from the next event.
  A listener that throws is reported to the renderer's `error` event, or to
  the platform's `reportError` when nothing listens for errors. The other
  listeners, and the frame, still run.
- **The frame order is fixed:** camera flight → input → camera `changed` →
  follow → `preUpdate` → move detection → `preRender` → render →
  `postRender`, the default renderer's own. A camera move made by follow or
  in `preUpdate` is reported by `changed` on the next frame.
- **Destroy ends everything.** After `destroy()`, every handle does
  nothing: a set's or field's methods neither draw nor throw, and a set or
  field asked for afterwards is such a handle. The same holds for one handle
  after its own `dispose()`. `frame.renderOnce()` and `capture()` reject
  with a "renderer destroyed" error, and a `renderOnce` still waiting at
  destroy rejects rather than hang.
- **Results are read-only.** `camera.matrices()` and `followFrame()` may
  hand the same arrays again while they hold, and hand new ones once they
  change, so one kept from an earlier frame stays as it was.
- **Reading the frame.** `capture()` and `readPixels()` read the last
  presented frame; neither draws one of its own when the frame is kept.
  Whether to keep the drawing buffer is the renderer's own business, not a
  creation option. The creation options a renderer takes are `msaa`, `sky`
  and `time`, set before the first frame, and `clock`, which its frame
  ticks, the camera's `moveEnd` wait, its input and its flights read, and
  its inertia where the renderer times that itself: on Cesium, inertia
  keeps Cesium's own timing.
- **Leases:** a tool takes the pointer with `claimPointer`. With `grab`, it
  takes only the presses it grabs on `down`; the rest, and wheel and pinch,
  stay with the camera and everyone else. The newest claim takes over: it
  ends the previous lease, whose `onLost` is called once, after the new lease
  holds the pointer, so that tool turns itself off. A lease its holder
  releases is never told, and an ended lease's release frees nothing.
  The application's own tools (Draw, the imagery box, Directions) claim through
  `src/data/inputOwnership.js`, which the input dispatcher bridges onto the
  port, so a claim on either takes over from the other. The bridge's lease
  grabs no press: the dispatcher decides who hears each event when it
  arrives, and the renderer's stock select and double-click follow run
  unless a tool holds them off.

`src/render/contract/index.js` lists every member of every port in `PORTS`,
along with `CAPABILITIES` and `QUALITY_KEYS`.
`checkRendererShape(renderer)` names each required member that is missing,
and each capability member present without its capability.
`contract.test.mjs` type-checks the contract under strict TypeScript, and
fails when `PORTS` and the types disagree on a single member.

### The vector base

`vectorBase` draws a MapLibre style document's vector map: as an imagery
layer (`ImagerySpec` `{ kind: 'vector', styleUrl }`), draped as any imagery
layer is, at its place among the layers, on the ellipsoid, terrain and
photoreal tiles, with its labels drawn as text (with `overlay`, its lines
and labels alone, no background or area fills, for a vector map over other
imagery); or as the globe's base
(`BaseSpec.vector = { styleUrl }`), under the base's other imagery. It is
optional: a renderer without it refuses both (`imagery.add` and `setBase`
throw, and nothing changes). The Cesium renderer does not have it;
Cesium draws no vector tiles.

With it, the style loads before the base changes: a style
that fails leaves the base as it was, and a later `setBase`, or disposal,
aborts the load and the overtaken call changes nothing, resolving with
`imagery: []` and `settled: false`. `settled` is whether, when the call
resolves, its base is still the one drawn and has settled. It credits each
of the style's sources' attributions as plain text while the base is
drawn. The stub fetches the style document and paints nothing. The check
`globe.base.vector` serves a style and a tile from data URLs (the tile built
with `src/render/conformance/vectorTileFixture.js`) and reads the drawn
fill.

### What a renderer does, by role

A renderer is more than a drawing surface: it is a whole globe engine. The
application keeps the data (providers, records, layers and their
behaviour). The renderer owns everything from a source spec or a draw set
down to the pixels. The ports follow the API's shape; the roles below name
what the engine behind them does; they change no member.

| Role      | What it does                                                                                                | Members                                                                                |
| --------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `surface` | Streams, decodes and builds the globe from map sources: imagery, terrain, photoreal 3D tiles, draped layers | `globe`, `imageryLayer`, `credits`                                                     |
| `scene`   | Draws the application's data as keyed, retained sets                                                        | `draw`, `drawSet`                                                                      |
| `view`    | Places and moves the camera, hands pointer input to the application                                         | `camera`, `flight`, `input`, `lease`                                                   |
| `queries` | Picks, surface positions and heights, rays, projection, occlusion                                           | `query`                                                                                |
| `look`    | Sky and atmosphere, surface shading, per-layer lighting, styles and screen effects                          | `effects`, `globe.sky`, `globe.weather`, `globe.setSurfaceShading`, `imageryLayer.lit` |
| `host`    | Canvas and life cycle, the frame loop and scene time, quality, capture, settling                            | `renderer`, `frame`, `quality`                                                         |

A `port.member` entry overrides its port's role (`globe.sky` is `look`, while
`globe.setBase` is `surface`); the table is not checked by tests.

## Moving code onto the contract

Two ratchet tests keep code that has moved onto the contract from drifting
back to Cesium. Both lists only ever shrink.

- `src/render/cesiumAllowList.json` lists the files outside the Cesium
  adapter (`src/render/cesium/`) that may still import or be handed Cesium
  (`src/render/noCesiumOutsideRender.test.mjs`). A file leaves the list
  when it no longer drives Cesium at all; nothing is added. The list is
  empty: no file outside the adapter reaches Cesium. Two files name
  the adapter by design and are not on it: the application scene
  (`src/app/scene.js`), the composition root that picks the default renderer
  when it is given none, may import `src/render/cesium/application.js` (only
  then, so a page on the stub never loads Cesium) and nothing else of
  the adapter; the conformance page (`dev/conformance/main.js`) may import the
  adapter's harness and scene renderer. The test names both
  (`ADAPTER_ENTRIES`), and that list is never grown.
- `src/render/viewerAccessAllowList.json` counts, per file off that list,
  the Cesium-shaped accesses through the viewer it still makes (none: the
  list is empty, so no file may make one)
  (`src/render/viewerAccess.test.mjs`): the viewer's `entities`,
  `dataSources`, `scene`, `camera`, `clock`, `imageryLayers`,
  `terrainProvider`, `trackedEntity` and `canvas`, and the scene's
  `primitives`, `pick`, `drillPick`, `pickPosition`, `globe`, `preRender`,
  `postRender`, `preUpdate`, `postUpdate`, `canvas`, `requestRender` and
  `camera`, written plainly, with `?.`, in brackets or destructured.
  `viewer.container` is a DOM element and does not count; reach the canvas
  through `canvasOf(viewer)`. Comments and tests do not count.
  `src/testSupport/viewerAccess.mjs` is the matcher.
  A file may not make more accesses than recorded (a file not listed may
  make none), and a count higher than the file now needs fails too. So a
  file that leaves the Cesium list must port its viewer accesses in the
  same change: it cannot be added to the count. After
  porting accesses away, run `node scripts/viewer-access-baseline.mjs` (or
  `--check` to see what it would change): it lowers counts and drops
  entries, and never adds or raises one.

## The application and its renderer

The application runs on a renderer with only the contract's required
members (the stub proves it below); nothing outside `src/render/<renderer>/` asks which renderer it runs
on (no `renderer.id`, no engine type, no engine object's presence).

- **The scene object.** `createApplicationScene` (`src/app/scene.js`) takes a
  `RendererPlugin`, or a promise of one (default: Cesium, imported only then;
  `loadDefaultRenderer` starts that import as the standalone page starts),
  creates the renderer in the page's container, and hands every layer and
  tool the application's own scene object (`createSceneHost` in
  `src/render/rendererOf.js`): the container and `isDestroyed()`, bound to
  the renderer. Code reaches the renderer's
  ports through it (`findCamera`, `drawOf`, `canvasOf`...).
- **What only the Cesium renderer needs at startup** is done in its
  plugin's `create`: the free-look height limit and keyboard access to its
  credits' expand link (`src/render/cesium/appRenderer.js`).
- **What a plugin may hand the application beside the contract** is its
  `applicationHooks(renderer)` (`ApplicationHooks`,
  `src/render/contract/renderer.d.ts`), asked once as the scene creates the
  renderer and recorded for the application (`src/render/applicationHooks.js`):
  a map engine of its own, stale command trimming, whether an entity is its
  own, whether it shows its credits in a display of its own
  (`ownCreditDisplay`; otherwise the application's own line,
  `src/ui/creditsView.js`, shows the credits port's list), and what QA
  scripts read from `window.__godsEyeView` (Cesium's viewer there, for the
  scripts that drive it), and its own engine (`engine`, whose `kind` names
  it: Cesium's is `{kind: 'cesium', viewer}`) for an application that draws
  with that engine directly beside the contract, only with engines whose
  kind it knows, adding, updating and removing what it draws. Each is optional, none is a contract member, and
  a renderer without them runs the application without that behaviour.
- **What the renderer should do is in the ports**, each through the
  application's own code: outward zooms stop at a whole-Earth view that
  stays framed (`camera.controls.keepEarthFramed`, which the scene turns
  on; Cesium's is `src/render/cesium/zoomOutGuard.js`); the detection
  overlay leaves out street vehicles something stands in front of through
  `query.occlusionTest()` under the `occlusionTest` capability (the GPU
  probe is `src/render/occlusion/depthProbe.js`, which Cesium's
  `src/render/cesium/sceneOcclusionProbe.js` feeds; without it every such
  vehicle's bracket shows); and an inline panel whose host stops animation
  frames keeps running through `resize` and `frame.renderNow({ifDue: true})`
  (`src/app/panelRendering.js`), so flights, input and the clock go on as
  in the renderer's own loop, stopping at a frame that throws.
- **The map stacks** switch through the renderer's own map engine when its
  plugin hands one, else through its globe port (`src/maps/globeEngine.js`);
  see `docs/CURRENT-STATE.md` § Map source factories and coordination.
- **The proof.** `npm run qa:stub-boot` (`scripts/qa-stub-boot.mjs`) serves
  the application's page with `dev/stub-app/main.js` as its entry: the whole
  application on the stub with no capability at all. The default smoke run
  serves one Shipwrecks record as a fixture to exercise layer enable, draw
  and disable without depending on that provider. It fails when the page
  requests any Cesium module or asset, when the credits line is not shown
  with its data credits, when the right rail keeps laying itself out on a
  page left alone, on a page or console error, or when a
  data layer (flights, military aircraft, transit, traffic, CCTV, vessels,
  weather, wind, satellites, FIRMS, wildlife, shipwrecks, news) fails to
  turn on or off. `--strict` bypasses the default fixture and requires each
  layer to draw. Run it without `--fixtures` to exercise live feeds, or use
  `--fixtures scripts/fixtures/stub-boot` for recorded responses. `--record`
  also bypasses the default fixture.
  `src/app/scene.test.mjs` runs the scene itself on the stub in Node.

## The stub renderer

`createStubRenderer({ capabilities, viewport, time, container })` implements
every port in memory and draws nothing. Given a `container` (in a page), its
canvas is a real canvas filling it, which `resize()` follows; otherwise a
stand-in that takes event listeners. `createStubRendererPlugin(options,
onCreate)` is the stub as a `RendererPlugin`. It has:

- the default camera's exact maths: views, `lookAt`, flights with their
  height arc and easing, `changed` thresholds and follows;
- picks against what was drawn, or a scripted table;
- scripted heights;
- a virtual clock that nothing advances on its own;
- models that load at once, but for urls under `stub-fail:`
  (`STUB_FAILING_MODEL_SCHEME`), which fire `loadFailed` instead of `ready`
  (they are still picked where they are).

`renderer.testing` drives it with `tick()`, `advance(ms)`, `pointer(type, x, y)`,
`scriptPicks`, `setHeights` and `cacheHeight`, and records its calls.
`testing.drawnPosition({ set, id }, aheadMs)` is where it draws an item now
(or `aheadMs` from now), so a
camera controller over the stub can follow drawn items there.
A listener that throws with nothing subscribed to `error` goes to
`reportError`; Node has none, so the stub rethrows it on a microtask and
`node:test` fails the running test. A test that expects a throw subscribes
to `error`.
The stub passes the whole conformance suite (`src/render/stub/stub.test.mjs`).

## Conformance suite

`runConformance(harness)` runs every check against the Cesium renderer or
the stub through the contract alone and reports each one as passed, failed or skipped. It runs in
Node and in a browser page. A harness tells the suite how to drive the
renderer under test:

- `create({ viewport, capabilities })`;
- `frame(r)`: one frame, 1/60 s on a virtual clock;
- `now(r)` and `toEcef(p)`;
- `tolerance` and `flightPaths`.

Optional members widen what is checked: `pointer` for synthetic input,
`cameraInput` (the camera answers that input: the drag and wheel traces
run), `scriptHeights`, `resizeContainer` (sizes the element the renderer
fills, for the `resize` check, which skips without it), `assets.model`, and
`assets.missingModel` (a model url that fails to load, for the `loadFailed`
check). `pixels: false` says
the renderer draws nothing but models into its pixels, as the stub: the
checks that read drawn icons, lines and fields then skip. Without it they
run, and the renderer fails them if it draws nothing there.

There are two layers of checks.

**Logic checks** run in CI. They cover:

- the shape check;
- listener semantics and the frame loop;
- draw-set bookkeeping, picks and the `meta` round-trip;
- projection, rays and heights;
- leases and click picks;
- imagery order, single-image canvases, sky, styles, credits and quality
  knobs;
- the camera traces.

**Camera traces.** `cameraScripts.js` lists camera scripts in the contract's
terms. `scripts/record-camera-goldens.mjs` runs them on Cesium's own
`Camera`, headless, on a virtual clock, and writes
`src/render/conformance/goldens/camera.json`. A renderer under test must
match each recorded pose:

- within 1 mm in position, 1e-9 in unit vectors and angles, and 1e-3 px on
  screen;
- with every flight ending within one frame of the recording.

Some scripts move the camera by user input: left, middle, Shift and Ctrl
drags, and wheels in pixel and line mode. The recorder runs those on
Cesium's own `ScreenSpaceCameraController`, fed the DOM events the script
describes, with `Date` on the virtual clock too (its coasting reads it). A
renderer under test gets them through its harness's `pointer`, a wheel as
the input port's lines. Only a harness with `cameraInput` runs them: the
stub's camera takes no gestures, so it skips them; a camera controller
over the stub would run them. `cameraPort.test.mjs` runs them on Cesium's
controls under the Cesium camera port, each wheel sent back as lines.

A wheel's `delta` is lines as Cesium counts them: a pixel-mode wheel at
40 px a line and a page at 3 lines (`src/render/input/wheel.js`). Turning
lines back into pixels at 40 px a line gives Cesium's own wheel in every
mode, so a controller that does that zooms as Cesium does in Chrome (pixel
mode) and Firefox (line mode) alike.

`src/render/cesium/cameraGoldens.test.mjs` fails when the installed Cesium
no longer records the committed traces. After a Cesium upgrade or a script
change, run `node scripts/record-camera-goldens.mjs` and review the diff.

**Visual checks** run in the browser. The reference scenes
(`src/render/conformance/scenes.js`) are built from contract calls only:

- one scene per primitive family;
- a city scene;
- a calibration path from orbit down to the street.

The scenes load nothing from the network.

`npm run dev`, then open `/dev/conformance/`. The page can:

- **Run logic suite (stub)** runs the logic checks in the browser.
- **Record references** draws every scene the chosen renderer supports.
  It saves each view to `src/render/conformance/goldens/visual/`, through a
  dev-server-only endpoint.
- **Check scenes** draws the scenes again and compares each capture with its
  reference. Pixels are compared as pixelmatch compares them: by YIQ
  difference (threshold 0.1), with antialiasing in either image excused. A
  capture matches when at most 250 pixels are unexcused and at most 2 are
  solid (a differing pixel whose four neighbours differ too). Between them
  the two catch a dropped 4 px point, a dropped 2 px line and a 1 px shift
  of the view, and pass any MSAA setting. A change nowhere 3 px thick (a
  thin line gone, an item moved a pixel or two) that covers at most 250 px
  passes. `visual.js` has the measurements.
  The page shows the capture, the reference and the difference side by side.

`window.conformance.runScenes()` and `runLogic()` do the same from a script.

`npm run qa:conformance` runs the logic checks on the Cesium renderer in
headless Chromium (software WebGL, no GPU needed). It starts its own Vite
server unless given `--url`; `--only id,id` runs just those checks and
`--json path` writes the report. It fails on any failed check and on any
skip it does not expect (`query.heights`, which needs scripted heights, is
the one it expects). CI runs it in the `street-level-browser` job.
Browser checks use the chrome-devtools MCP against a page in its own window.

The Cesium scene renderer (`src/render/cesium/sceneRenderer.js`) draws
every scene (icons, points, lines, shapes, models, quads, meshes, fields
and the city), and the references were recorded with it, on a GPU: a
software rasterizer such as SwiftShader draws the glow line differently.
It has only the members the scenes need.

Some behaviour is only drawn, so the logic checks cannot see it: course
easing (`courseGlide`), view sheets (`viewSheets`), true-size icon handoffs
(`iconTrueSize`), and a hidden row keeping
its eased course. The stub keeps no drawn course. These checks still need
scenes that capture an icon mid-turn or from an oblique angle. Height
queries that count a set (`includeInHeightQueries`) are not checked either:
the stub's heights are scripted, so it does not model them. Nor are video
frames (a check needs a video) or `fetchTile`, imagery's or terrain's (the
stub fetches nothing).
