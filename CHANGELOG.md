# Changelog

## [Unreleased]

## [0.4.1] — 2027-01-01 — Fresh Satellite Imagery, Satellite Passes, and Themes

- Live Vessels work again, with no key. AISStream, their only source, closed on
  31 Dec 2026; ships now come from Open Waters for the area in view, which was
  dizzisound's idea. A view too wide to load asks you to zoom in, and an
  optional `OPENWATERS_API_TOKEN` loads a larger area at once (#2785).
- Live Vessels' row says so as soon as ships have loaded. After zooming in, or opening
  a link to a close view, it could go on saying "Zoom in to load ships" for 15
  seconds or more (Sameh Khamis, @samehkhamis, #2788).
- Asking for ships by type works on live feeds: "show only tankers" and "how many
  tankers are in view?" answered 0, because feeds send the type as a number (Sameh
  Khamis, @samehkhamis, #2789).

- Moving the map with many contacts on takes less work: detection no longer
  reads those well outside the view (Sameh Khamis, @samehkhamis, #2784).

- The page no longer freezes as an application that draws the fires itself asks
  for all of them in a closer view (Sameh Khamis, @samehkhamis, #2783).

- The page also freezes for less time when new fires arrive while the timeline
  plays and a fire is selected (Sameh Khamis, @samehkhamis, #2782).

- The page freezes for about half as long when new fires arrive while the
  timeline plays (Sameh Khamis, @samehkhamis, #2780).

- A click on an area's first point closes the area, where it added a second
  point there and the area was refused, and a freehand outline over its own
  start is an area. Chat's message box counts what it holds near its 4,000
  character limit. A count over more than a layer has loaded, such as ships in
  Replay, says how far the loaded data reaches instead of "still loading"
  (ZloyS, #2778).

- The Visual panel has a sliders icon. The palette icon now marks only the color
  theme button beside the language picker (samehkhamis, #2777).

- Playing the timeline fast is smoother in busy views, and aircraft and ships
  no longer vanish for a moment when one load is late or incomplete (Sameh
  Khamis, @samehkhamis, #2776).

- Context no longer holds the page when the camera comes to rest over a layer
  of many areas: an outline is read only if it can be on screen or among the
  nearest rows listed. Counts and rows are the same (Sameh Khamis,
  @samehkhamis, #2769).

- Moving the timeline forward a few minutes while paused now loads the
  positions for the new time, so aircraft no longer drift away from where they
  really were (Sameh Khamis, @samehkhamis, #2768).

- During timeline playback, layers now load their next positions one after
  another instead of all at once, so fast playback stutters less
  (Sameh Khamis, @samehkhamis, #2767).

- An airliner whose feed calls it a glider is no longer drawn and named as one.
  A glider, light aircraft, helicopter or balloon type is dropped once the
  aircraft flies faster and higher than any of them can, and no such type is
  taken for it again when it slows down to land (Denis Groshev, @ZloyS, #2766).

- Sea Marks and Ski Pistes no longer show a count and "never" in Data Layers:
  they are map pictures, with nothing to count and no update to date. The
  assistant no longer gives them a number either (Denis Groshev, @ZloyS, #2765).

- An application's own highlight can cover what the camera shows
  (`spotlight_entities` with `region: { view: true }`), as an in-view
  question's does (#2763).

- Choose the color theme on the page: the palette button beside the language
  picker, in the bottom-right corner. An application with its own choice passes
  `themePicker: false` (#2762).

- Following a space station or a satellite runs smoother (Sameh Khamis,
  @samehkhamis, #2761).

- A theme can change without a reload (`setPageTheme`), and is kept for the next
  visit. A fourth one, Graphite: `?theme=graphite` (#2759).

- Three dark themes, opened from a link: `?theme=ember`, `?theme=orchid` and
  `?theme=slate`. The page looks the same without one (#2758).
- Stories on Arabic and Hebrew pages, and Hebrew text on a news card, use the
  page's Arabic and Hebrew fonts (#2758).

- A theme can now change the cards and labels drawn on the globe: their
  colors, corners and fonts are in `src/ui/styles/map-cards.css`. Nothing
  looks different without a theme (#2757).

- Playing the timeline at 60x runs smoother: it loads the map's contacts about
  every 3 seconds of play, not every second (Sameh Khamis, @samehkhamis, #2756).

- The map runs faster with many contacts highlighted: a contact's record is no
  longer read again on every frame (Sameh Khamis, @samehkhamis, #2754).

- Chat opens beside the search bar and level with it, under a left panel that is
  open, so both stay in use. When chat turns a layer on, Data Layers opens and
  shows it. Expand gives chat the whole
  column and is remembered; the left panels' icons always stay in view. Past
  questions move behind a Recent button next to Settings, the empty input
  suggests example questions in turn, and the tagline and the idle status line
  are gone. Quick commands are off by default; turn them on in chat's Settings
  (asturksever, #2752).

- Dragging the map no longer redraws the Context panel every second; the panel
  still keeps up while the camera follows something (Sameh Khamis,
  @samehkhamis, #2750).

- Pausing the timeline after a fast play shows the aircraft and vessels of
  that moment, not of some minutes later, and all of them (samehkhamis, #2749).

- In chat and voice, the model is told to say what area a count over a named
  place covers, in the language of the answer. In the live feed, aircraft over
  Sweden are counted inside its outline and aircraft over Stockholm in a box
  around the city; ships are counted in a box around any place (German
  Khokhlov, #2748).

- "Show them on the map" for a named place flies down to it when the view is far
  above it. From the whole globe only a few of its ships or aircraft are loaded,
  so only those were highlighted and the camera stayed.

- Monaco, Vatican City, Gibraltar, Nauru, Singapore and eight other small
  countries and territories use their true outlines. Natural Earth's scale drew
  Monaco at 17 km², mostly France, so questions about it counted its neighbours.

- A run at a place found by its name says that name under its title, with its
  size, not the town nearest its middle: London is no longer Lambeth (Denis
  Groshev, @ZloyS).

- What's inside now, on an area's page, marks a count as a part ("23+") when
  the layer says it holds only some of the items inside, and says Loading or
  Unavailable instead of leaving such a layer out (Denis Groshev, @ZloyS).

- A renderer can tell a camera controller that no surface is near the eye, so
  the controller can skip reading the ground height while the view moves
  (`NativeCamera.surfaceWithin`; Sameh Khamis, @samehkhamis, #2741).

- "What is this plane?" no longer names an airport vehicle or a ground
  transmitter, and a planned launch known only to a month or quarter is no
  longer given a day and time.

- "What is this plane?" works without selecting it: the assistant names the one nearest the middle of the view (#2739).

- The assistant can find ships by length ("the largest ship in view") and show the ones that report no type (#2738).

- The assistant can list the rocket launches planned for the next days (up to 30) (#2736).

- The assistant can list earthquakes of the last days (up to 30), and find
  traffic lights in an area (#2735).

- Voice: a question asked while the assistant is still replying is answered once
  that reply is done, instead of getting no answer (#2734).

- On a tablet held upright, the side panel opened last stays and the one on the
  other side folds until there is room for both. Docked Chat and Voice narrow
  to the space beside the open panels, so they no longer cover the ON and OFF
  switches in Data Layers (#2733).

- Timeline playback can take in each new set of aircraft and vessels over
  several frames, so a host that draws many of them no longer has to freeze
  the page for each one, and the check on each infrared weather picture no
  longer waits on the graphics card (samehkhamis, #2732).

- On an area's page, long translations of Run a workflow here wrap inside the
  button on a phone, instead of running over its edges (#2731).

- Moving the camera takes less work with many contacts on: choosing labels
  passes over contacts far past the horizon instead of placing every one in the
  world each time, and a layer row's count changing no longer measures the side
  panels again unless the row changes size (Sameh Khamis, @samehkhamis, #2730).

- Directions can also show the area you can reach from one place within 5
  minutes to an hour, by Drive, Walk or Bike: pick Area within in its Setup.
  The run draws one dashed area, its panel in Context changes the time and
  Travel, and Add to Areas makes it a shape any workflow can run on (ZloyS,
  #2729).

- A fast double-click on an aircraft or vessel follows it, as two slow clicks
  and a satellite's double-click do, instead of opening the Cockpit; one on
  something already followed still opens it. A double-click on something
  selected but off to the side no longer deselects it, and a drag round a
  followed satellite that ends where it began keeps it (samehkhamis, #2728).

- The local receiver's card wears the panels' own colours, buttons and
  segmented control instead of amber, which now only marks a feed's fault, and
  the browser's plain buttons. Every control and the data attribution read in
  the app's font (#2727).

- A workflow runs on a place whose mapped boundary crosses itself, such as
  Odesa, instead of refusing the outline, and a district in several parts is
  outlined where the place is: Hamburg-Mitte in the city, not round its island
  in the North Sea (#2726).

- A workflow asked for by a place name runs on the place's boundary instead of
  the box around it: a count "in Hamburg" no longer takes in the coast as far as
  Bremerhaven (#2725).

- Asked to outline a large city district such as "Hamburg-Mitte", the map draws
  its whole boundary instead of a small patch inside it, and an area asked for
  by a name the search does not know is no longer drawn around another place
  (#2724).

- A workflow asked for by voice or chat no longer runs on another place when
  the search does not know the name: asked for the "Port of Hamburg", it ran on
  a church in Hamburg. It now says what was found instead (#2723).

- Asking the assistant for recent imagery now answers with what was found: how
  many image days there are and which is on the map, that there are none, or
  that the cloud limit hides them. It used to say only that the run finished
  (#2722).

- In Arabic and Hebrew the area card of chat and voice, a drawn area's label on
  the map and its page, and the Areas list in Context keep names that start with
  a number, coordinates and sizes in order ("30 St Mary Axe", "-122.44",
  "2.35 km²"). A long English name of a group in that list, or beside Keep, is
  cut at its end, not its start (German Khokhlov, #2721).
- The area card of chat and voice gives an area's size and a flight time's
  radius, and a flight-time area's page its radius, in the units of the
  interface language ("101 760 км²", "180 км" in Russian) instead of always
  "km²" and "km" (German Khokhlov, #2721).
- A result card in chat or voice keeps its numbers, units and names in order
  after the interface language is switched to or from Arabic or Hebrew (German
  Khokhlov, #2721).

- Hold each weather picture once instead of twice on phones and other devices
  short of memory on Google 3D: the decoded canvas is freed as soon as its
  texture draws it. With radar, lightning and clouds on, that is about 160 MB
  less, and up to 384 MB less after moving the map. The pictures are unchanged;
  going back to an earlier weather frame loads it again there
  (samehkhamis, #2720).

- Say that a long analysis is still running, instead of that it timed out, when
  voice or typed chat started it. The answer comes after 25 seconds; the run goes
  on in Context ▸ Runs as before (Denis Groshev, @ZloyS, #2718).

- Let voice and typed chat ask for mapped places in relation to live layers:
  "hospitals near active fires in Portugal", "airports with no fire within
  50 km", and the other way round, "fires within 5 km of a power plant".
  `near`, `farFrom` and `what` in `osm_query` take active fires and
  earthquakes, with conditions on them in `liveFilters`. The answer names both
  sources and the time of the live data. A layer that is off, loading or failed
  is said so and never reads as "none near" (Denis Groshev, @ZloyS, #2717).

- Added generic host extension seams for `SceneDirector` file/share formats
  (`sceneFileFormat` / `setFileFormat`), Vue `viewProvide`, configurable place
  suggestions (`./search/place-suggestions`, `./ui/setup-place`), public UI
  Pinia store composables (`./ui/stores`), `shell.dataManager`, and
  cable-injectable reference/tool source factories (`./sources/reference/core`,
  `./tools/services/core`, `./layers/{wind,cyclones,weather}/source`) (Sameh
  Khamis, @samehkhamis, #2716).

- Show "Fly to Tokyo" and "Show live flights" only once in an empty chat.
  Turning off Quick commands hides both shortcuts, even in short windows
  (manjunath22466, #2714).

- Auto graphics quality keeps High on a large monitor of ordinary density (an
  ultrawide, or 4K at up to 150 % scaling), where Balanced drew as many pixels
  but a blurrier 3D map. Retina screens and laptops still get Balanced where
  High would draw more than 4 megapixels (Sameh Khamis, #2713).

- Satellite icons make less garbage: the horizon is read once an update for all
  of them, where each satellite asked the renderer whether the Earth hides it
  (samehkhamis, #2711).

- "Mark this spot" in typed chat marks the spot under the cursor. Chat counts the
  last place the cursor rested on or pressed, also after it went to the chat
  field, until the view moves. Following, flying to and asking about what is
  under the cursor work the same way. A count "around here" on bare ground, with
  no radius, still covers the current view (gekh, #2710).

- Chat and voice result cards no longer say "Tracing outlines" for good: the
  note goes once the outlines are drawn, and a place left without one is named
  ("No outline: Barajas"). In Arabic and Hebrew the title and lines of these
  cards keep a place name that starts with a number, and coordinates, in order
  (German Khokhlov, #2709).

- `aircraft_in_area` counts a place named in another language inside its
  outline, as it does for the English name: "Sverige" gave every aircraft in
  a box around Sweden, "Sweden" the ones inside its outline. The place the
  geocoder found decides, by its English name for it ("Bayern" is Bavaria,
  "Östersjön" the Baltic Sea) or by the country's code when it answers in the
  page's language alone. `analyst_query` gives such a country or
  state the same `area_id`. A town and a name the geocoder puts elsewhere
  keep the box and say so (German, @gekh, #2708).

- Add twenty multi-turn journeys to the voice benchmark, for the voice actions and
  the MCP tools, each step with the tool and arguments that count as right
  (samehkhamis, #2706).

- The International Space Station's 3D model takes about 25 MB of graphics
  memory, not 100, and about 6 MB on phones and while it is far away (#2705).

- Dragging the map with Street Traffic on no longer starts loading roads again
  at every slow stretch of the drag: they load when the view comes to rest, or
  every few seconds while it keeps moving (samehkhamis, #2704).

- Selecting a satellite no longer slows the globe down: the lists and warnings
  near it are read without building a record for every loaded aircraft and
  vessel. A click from far out keeps the globe in the middle of the view, so
  it turns as usual after the thing is let go (samehkhamis, #2703).

- Dragging the map over a city with Street Traffic on no longer stalls while
  the layer rebuilds its roads: what it made of a road is kept while its tile
  is, and the rest is done a few milliseconds at a time (samehkhamis, #2702).

- Directions' turn dots and A and B letters, and the ground under the camera,
  read terrain heights through the application's own terrain service, as the
  layers do, not a page-wide default asked with a plain fetch. In an application
  whose terrain needs a signed request those heights were refused, so the dots
  never showed and the letters hung below their markers (Sameh Khamis,
  @samehkhamis, #2701).

- Moving the map makes less garbage in the browser's own memory: the canvas's
  size is read once a frame, not some 7,000 times a second, the contact
  brackets save the canvas's state once a layer, not once a path, and the hole
  a satellite cuts in a label under it reuses its gradient. Nothing drawn
  changes (samehkhamis, #2700).
- Moving over the globe no longer fills the browser's memory with a record of
  every contact it ever showed: detection keeps those read in the last 120
  frames and lets go of the rest, made again when next in view. Nothing drawn
  changes (samehkhamis, #2700).
- Detection takes less memory for a layer of many contacts: room for a turning
  course and for a place worked out on the CPU is made only in a layer that
  gives one. Nothing drawn changes (samehkhamis, #2700).
- Lines drawn over the surface, such as borders, no longer keep a second copy
  of a long line's positions to tell whether it moved, only a 64-bit print of
  them; and detection lets go of the records of contacts no longer in view when
  the view stays still too. A border line in several runs that moved can be
  sent again: it threw (samehkhamis, #2700).

- Coordinates now work where an area is needed: "25.25, 56.62" is a circle of
  10 km around the point, marked approximate, so ships and other things can be
  counted at a spot at sea that has no name.
  (Denis Groshev, @ZloyS, #2693.)

- Add a Temporary Flight Restrictions (US) layer, off by default, from the FAA's
  public notices. Active areas have a solid outline and upcoming ones a dashed
  one. Clicking an area shows the kind of restriction, its heights, start and
  end in UTC, any set days and hours, the notice number and a link to the FAA
  notice. The layer says how many notices are not fully shown on the map. It
  covers the US only and is not for flight planning. Based on work by Eric Nord
  in #2604.
  (Denis Groshev, @ZloyS, #2692.)

- Named places resolve to the place asked for: straits that were only a sliver on the map (Gibraltar, Bab el Mandeb and others) use an approximate area, "Soho London" is Soho in London rather than a shop elsewhere, a workflow's name alone opens its setup (offered second when it is a layer's name too), workflows that take areas run on the view, and "Area modified" shows only after the area changed. (Denis Groshev, @ZloyS, #2691.)

- Place searches count every place inside an area whatever the list limit, buffers on very detailed outlines finish or say why not, areas of over 100,000 points run, and flight times round correctly. (Denis Groshev, @ZloyS, #2690.)

- With no panel open, the side rails' name cards line up with their icons at
  every browser zoom. At 110% the Context card could start one screen pixel
  above its button (asturksever, #2689).

- A workflow definition can say what kind of place it needs (`needs`), shown in
  Setup and said by the assistant when it cannot run on the chosen one
  (Denis Groshev, @ZloyS, #2688).

- On a phone, a chat error no longer covers the chat's text box, and a notice
  stands above an open sheet instead of over its buttons
  (Denis Groshev, @ZloyS, #2687).

- Keep a renamed flight-time area's new aircraft over a reload (Denis Groshev,
  @ZloyS, #2686).

- Keep the chat's text box and Send in view on a phone held sideways or with
  its keyboard up: the answers scroll and the rows round them shrink. Upright,
  the answers keep most of the panel, and the language and Stories buttons no
  longer sit on the open chat (Denis Groshev, @ZloyS, #2685).

- Ask voice or typed chat to "turn everything off" and it happens in one step:
  `set_layer_visibility` takes `"all"`, which runs Clear all layers, and the
  answer names any layer that stayed on. The voice camera search no longer
  points to a snapshot tool voice does not have
  (Denis Groshev, @ZloyS, #2684).

- Satellite passes, the next pass and Satellites overhead say the satellite list
  could not be read when it answers with a web page, an error or a cut-off file,
  or when the connection drops. They said every satellite was in a high orbit,
  that none was overhead, or that the workflow stopped with an error (Denis
  Groshev, @ZloyS, #2683).

- Ask for "within a 1 hour flight of" a place, "2 hours by helicopter from" it,
  or "there and back in an hour", and the area is drawn as a dashed circle that
  questions, places, imagery and workflows can use. Its page in Context says the
  time and the aircraft; when no aircraft was named or selected a jetliner is
  assumed, and the page switches it to a helicopter or a light aircraft
  (Denis Groshev, @ZloyS, #2681).

- A host's analysis workflow can read a `run_workflow` request itself
  (`fromWords`) and describe the Setup panel params it takes by name
  (`setupPanel.inputs`). A workflow that takes only areas also runs on a spot or
  line with a buffer, and on the view (Denis Groshev, @ZloyS, #2680).

- Voice and typed chat can switch Recent Imagery to another registered kind or
  display preset with `find_imagery` (`kind`, `show`), and a day pinned in an
  old box no longer stops the next search (Denis Groshev, @ZloyS, #2679).

- A solid line in runs drawn over the surface (`clampTo: 'overlay'` with
  `breaks`, not pickable) holds one copy of each point, 28 bytes, where its
  Cesium polyline geometry made an object and several copies of four vertices a
  point. It looks the same, and is built as before where the scene cannot draw
  instances (Sameh Khamis, @samehkhamis, #2676).

- Recent imagery stays off when it is removed while still coming on, and asks
  again for older clear days after a failed search (Denis Groshev, @ZloyS,
  #2674).
- Recent imagery keeps a weather satellite hour whose first picture is missing,
  and counts both halves of a scene split at the 180° line (Denis Groshev,
  @ZloyS, #2674).
- Voice says how many days Max cloud hides when it finds no picture, and Setup
  marks a mission with only some products ticked (Denis Groshev, @ZloyS,
  #2674).

- Directions switched on with no route to hold it goes off again, and voice
  opens its Setup; a walk or ride that is too long says so (Denis Groshev,
  @ZloyS, #2673).
- Directions looks a typed place up once however often Run is pressed, and keeps
  what is typed meanwhile (Denis Groshev, @ZloyS, #2673).
- Draw's freehand hint follows the outline and says to let go to finish (Denis
  Groshev, @ZloyS, #2673).

- A satellite pass's track has a point at its exact rise and set, so its stretch
  in view no longer stops short (Denis Groshev, @ZloyS, #2672).
- The next satellite pass answer names a pass under way instead of saying there
  is none (Denis Groshev, @ZloyS, #2672).
- For apps: `inView` says when a pass goes on past the window, `redrawKept`
  draws a kept run again, and the camera source's `getFrame` gives the capture
  time (Denis Groshev, @ZloyS, #2672).

- Live cameras on a drawn shape lists the cameras inside it, not those in the
  box round it (Denis Groshev, @ZloyS, #2671).
- The omnibar keeps a line with a second step ("live cameras in Austin, then
  show flights") whole, and knows a workflow by its title in the page language
  (Denis Groshev, @ZloyS, #2671).

- The one thing a voice or chat answer points at speaks in a bubble with its
  name and one fact (Denis Groshev, @ZloyS, #2669).
- Map labels fit their text once its font has loaded, so a first Arabic label
  no longer runs out of its card (Denis Groshev, @ZloyS, #2669).

- Without a Google key, a place typed by its local name is found where it is:
  "Köln" is Cologne and no longer Kolno in Poland, and "Sverige" is Sweden and
  not a lock gate in Norway (German, @gekh, #2668).

- Draw what voice and chat point at in the same green as a Spotlight match,
  unless a colour is asked for (Denis Groshev, @ZloyS, #2667).

- Without a Google key, the local MCP server finds English place names where they
  are: "Sweden" is the country and no longer the town in Maine, and "Gothenburg"
  the city in Sweden and not the one in Nebraska (German, @gekh, #2666).

- Number the places a voice or chat search lists on the map, and let "which one
  is it?" mark the answer: `annotate_map` takes `referent:n` or a listed
  OpenStreetMap id and outlines that very object. A query an Overpass server
  refuses no longer pauses it for other queries (Denis Groshev, @ZloyS, #2665).

- Let voice and typed chat ask for mapped places by more than their kind.
  `osm_query` takes `conditions` ("open 24 hours", "run by the state", "built
  before 1900"), `near` and `farFrom` another kind ("hospitals within 1 km of a
  train station"), and an order. A property OpenStreetMap does not have is
  unknown, never "no", and the answer says for how many places it is known. A
  place mapped twice uses the facts of both mappings (Denis Groshev, @ZloyS,
  #2664).

- MCP: a tool's one-sentence summary now also comes in `structuredContent`, so
  clients that give the model only that, such as Claude Code, see it: a count
  over a place name arrives with the sentence that says which area it covers
  (German, @gekh, #2663).

- `vessels_in_area` says what area its count covers, as `aircraft_in_area`
  does: a place name is counted over a box around it, so the summary reads "in
  a box around Sweden, not its outline" instead of "in Sweden", and
  `counted_over` gives the box or circle counted (German, @gekh, #2662).

- Stop `run_workflow` saying a live run found nothing. A live run (Recent
  imagery) keeps no evidence list, so its answer said `found: 0` beside a
  summary of what it did find. `found` is now left out there; a run that lists
  its evidence still says how many, none included (Denis Groshev, @ZloyS,
  #2661).
- Let voice and typed chat set any input a workflow's Setup has. `run_workflow`
  takes `params`, values by control name ("imaging passes for the next 48
  hours"), and can start Directions from two places. A wrong name or value is
  refused with what the workflow takes, never clamped, and nothing starts. A
  host's own workflows get this from the controls they declare (Denis Groshev,
  @ZloyS, #2661).

- Let a host ask typed chat a question together with the data it is about. The
  `chat-ask` event takes `{text, reference, resolveReference}` as well as a
  string; the draft being written, its reference and its attachments stay as
  they are. The sender's callback now gets `false` when there is no question to
  send, instead of no answer (Denis Groshev, @ZloyS, #2660).

- Context's "In view" count now matches voice and highlights: each record counts
  where it is drawn, in tilted views, across the date line and while following,
  also when the follow starts from globe height.
  With the horizon or only sky on screen, items out of view no longer read
  "0 m": their distance starts at the view's centre (German Khokhlov, #2655).

- Context layer cards keep their places and lists keep their pages as the view
  moves. Folded cards no longer open on their own. Weather and Recent Imagery
  appear below the cards. Clearing a selection restores the panel's previous
  scroll position. The place name keeps the same height, and count tiles no
  longer swap places when counts refresh.

- Rail and Transit keep their coverage dots visible and clickable as you zoom
  in, down to 30 km, until a feed is in range (German, @gekh, #2652).

- A voice count "in view" counts what is on screen, each record at the place and
  height it is drawn at and in front of the horizon, instead of a circle of up
  to 2,500 km around the camera. A globe view no longer leaves out most of the
  visible globe, and a low tilted view no longer counts what is behind the
  camera. A highlight of such an answer covers the same records, and a shared
  link keeps it (German Khokhlov, #2651).

- Context no longer says "Nothing selected" above the view when you go to the
  overview with a Space Missions launch still open (gekh, #2650).

- Applications can take pictures without a place through Import: the new
  `importPictures` option of `createApplicationTools` hands PNG, JPEG and WebP
  files that are picked, dropped or pasted to the application, lists them in
  Context ▸ Areas and keeps their state across a reload. `./ui/imagery-split`
  is now a package export. The standalone app is unchanged (ZloyS).

- Asking how many aircraft are within a radius while the flights layer is still
  loading no longer answers with a regional feed's count that covers only part
  of the radius ("1 aircraft within 1500 km" from a 463 km circle). The answer
  says the layer is still loading and carries that count beside it; a feed that
  holds the whole radius still gives the answer
  (German, @gekh, #2648).

- Group TOOLS by what a tool looks at: Map tools, Satellites & imagery, Ships &
  aircraft, Fire & heat, Places & news and Cameras, instead of one long
  Workflows list. A workflow names its group with `section`; `inTools: false`
  keeps one that only a button elsewhere starts out of the panel. The
  Vectors section's `data-section` is now `map`. On a phone, a folded TOOLS
  panel no longer leaves its headings behind (Denis Groshev, @ZloyS, #2647).

- Workflows say why they cannot run. Setup opens on a place the workflow can
  run on, a workflow made for one kind of item no longer starts from another,
  chat names what is missing ("needs an area, and Pier 400 is a single spot")
  and repeats a live run's own summary, a camera or satellite list that cannot
  be read says so, and a run that takes over ten minutes is stopped with a
  message. A workflow may set its own limit with `timeLimitMs`.

- While the flights layer is on its regional fallback feed, a flights count in a
  region or area that reaches beyond what it loaded says so: its card notes
  that the flights layer loads by viewport, and a plain count tells the
  assistant it may be only part of the area's. For a named region it also
  carries the live feed's count, unless that feed is regional too and does not
  reach over the whole region. A count that found aircraft in a worldwide
  snapshot is whole and says nothing more
  (German, @gekh, #2642).

- `aircraft_in_area` counts a country, a state or province, or a named sea or
  natural region inside its outline, from the bundled Natural Earth packs,
  instead of over a box around it: "in the Natural Earth outline of Sweden",
  with `counted_over` `place_outline`. For the same aircraft its count now
  agrees with `analyst_query`'s count in that area. A place with no bundled
  outline, and a city that shares a name with its state or island, keeps the
  box and says so (German, @gekh, #2641).

- An application can place its own section of an item's Context card under the
  item's name, above its figures: `addContextCardSection(component, { place:
  'head' })`. Without it a section stays under the actions (Denis Groshev,
  @ZloyS, #2639).

- On a phone, what Follow tracks stays in the middle of the map above the open
  sheet instead of behind it (ZloyS, #2632).

- Name what an aircraft or a vessel is at the top of its card. An aircraft
  shows its airline and type ("easyJet · Airbus A320") instead of "Airliner",
  and above the buttons its route with the plane at the share flown, or "Route
  unknown". A vessel shows its flag state, IMO number, the age of its position
  and its reported destination. MMSI numbers now name every flag state, and
  234 reads as the United Kingdom, not the Isle of Man (ZloyS, #2630).

- On a phone, open Tools no longer runs under Authoring in the Layers sheet, the
  tab bar steps aside when an app's keyboard shrinks the window, and Setup asks
  a touch screen to pick a place, not to click (ZloyS, #2629).

- On a phone, a sheet opened by a tap on the map stays open, and a place's
  Weather tile says when it is loading or has no reading (ZloyS, #2628).

- A military site selected before the bundled names have loaded takes its name,
  and its whole outline, once they have (ZloyS, #2619).

- An application can put its own button at the head of the items an opened
  What's inside now row lists (`areaLayerDetail`'s `action`), attach its own
  data to an Ask GEV draft (`chat-item` with `icon` and `readData`), and draw a
  line over the draft's attachments (`voice.answerHost.attachmentsNote`). With
  none given, the page and the chat look as before (ZloyS, #2617).

- Recent Imagery: a display preset an app registers can carry a short colour
  key for "What am I seeing": up to three rows (a colour, its name and what it
  is), then one line on what could be misread. A preset with a colour bar lists
  the words without repeating the colours. Presets that have only `notes` show
  them as before (Denis Groshev, @ZloyS, #2616).

- Counts and other questions about "the drawn area", "my area" or "the
  selected area" use the drawn shape that is selected, else the newest one, as
  workflows do. They took the newest even when an older one was selected, and
  could count in a hidden shape or a workflow's own outline (Denis Groshev,
  @ZloyS, #2614).

- The view and link that come with a recent satellite image in a conversation
  open Recent Imagery on the area asked about and the day shown. They only
  turned the layer on, without an area, and it could go off again with "View is
  40,075 km wide" (Denis Groshev, @ZloyS, #2613).
- Recent Imagery works in the God's Eye View panel inside conversations: the
  panel may now reach the layer's NASA and Sentinel-2 sources, each host by
  name (Denis Groshev, @ZloyS, #2613).

- A list over typed chat's 12,000-byte result limit reaches the model with the
  rows that fit, and says how many of the total those are, instead of with no
  rows: asking `aircraft_in_area` for 40 aircraft gave the model none (German,
  @gekh, #2612).

- Voice's live feed count for a named area says it covers "a box around
  Sweden, not its outline", the words `aircraft_in_area` uses, instead of "the
  bounding box of Sweden": the model reads one wording, and it is true of a
  place the geocoder gives only a point for (German, @gekh, #2611).

- Ask for a pass by satellite: run_workflow takes an optional `satellite`, so
  "next pass of Landsat 9 over Kyiv" runs Satellite pass for Landsat 9. It is
  the run's satellite on a workflow whose Setup has a satellite field
  (Satellite pass, Imaging passes), over a phrase's own; any other workflow
  refuses it with `NO_SATELLITE` (Denis Groshev, @ZloyS, #2610).

- With Smart Layers switched off, start layers you clear stay off the next time
  you open a plain address. The same holds in an application that leaves
  Smart Layers out (`createApplicationControls({ smartLayers: false })`).
  Before, a host's start layers all came back on (asturksever, #2603).

- `aircraft_in_area` says what area its count covers: a place name is counted
  over a box around it, so the summary reads "in a box around Sweden, not its
  outline" instead of "in Sweden", and `counted_over` gives the box or circle
  counted (German, @gekh, #2602).

- Switching a context card's preview to 3D or Route no longer shows the
  previous photo or map through the see-through model or globe for about a
  quarter of a second; opaque views keep their crossfade (Said Turksever,
  @asturksever, #2601).

- An application can give Ask GEV answers its own result cards, card bodies
  and a line under each reply, with each reply's tool results in call order;
  with no application installed, chat and voice look as before (Denis
  Groshev, @ZloyS, #2600).

- Typed chat answers from what it already did when a turn reaches its call or
  round limit, with tools turned off for that last reply; if that reply fails,
  times out or is blank, the turn ends with the step-limit message. A failed
  typed turn now keeps its error and the cards of the steps that worked in the
  conversation (Denis Groshev, @ZloyS, #2598).

- Voice answers say "still loading" instead of a count of 0 for a layer that
  was just switched on, say "no place called X" instead of flying to a loose
  geocoder match, frame overhead data on a paused clock at once, and ask again
  when a region outline lookup fails for a moment; a host option,
  `autoEnableLayers`, turns on the layer a question names (Denis Groshev,
  @ZloyS, #2596).

- "Next pass of a satellite" is now "Satellite overhead pass", and Imaging
  passes' name box is "Satellite (optional)"; the old name still finds the
  workflow. A host can put its own version of a Core workflow in its place
  (`registry.replace`), and a workflow's `toolFor(params)` can pick its tool
  per run (Denis Groshev, @ZloyS, #2595).

- Voice counts "in view" ask the live feed for the camera's view box when the
  loaded layer has nothing there, and "select the nearest aircraft" still
  answers after a failed refresh, looking up to 50 km out when the view has no
  aircraft (Denis Groshev, @ZloyS, #2594).

- A workflow typed or asked for "from the drawn area", "on the selected area",
  "in this shape" or "in my area" runs on the drawn shape picked on the map,
  in Areas or by its card, else the newest one, in the search bar and in voice
  and chat; such words are no longer looked up as a place name (Denis
  Groshev, @ZloyS, #2593).
- A place named like one of your areas ("live cameras in London", "the London
  area") runs on that area instead of looking the name up, in the search bar
  and in voice and chat (Denis Groshev, @ZloyS, #2593).

- Internal: the dev server keeps stripping the JSON attribute from the translation
  catalog imports however a formatter writes them, now with tests (ariannamethod,
  #2590).

- A host that draws its own world-time controls over the world timeline's bar
  can switch Core's off: `createApplication` takes `viewProps`, a view's props
  by name (`mountApplicationViews` takes them as `props`), and the world
  timeline takes `controls` (Scene chrome's `worldTimelineControls`). Off, the
  bar keeps its place and size and its controls no longer redraw at each tick
  of the clock; on again, they show the clock's time at once. Core's own page
  is unchanged (samehkhamis, #2585).

- A video quad, such as a CCTV projection plane, uploads its video to the GPU
  only when the video reports a new frame, and only on a render pass that
  draws the plane. Before, it uploaded on every render pass, on screen or not.
  Pause, seek and re-show still upload once. If frame reports stop for 1.5 s
  while the video plays, the plane falls back to the video's clock, at most
  every 250 ms. In a Chrome test with a camera video on screen, uploads fell
  from one per render (145–169 ms a second) to the video's own rate (43–52 ms
  a second); with the plane off screen they fell from 102–126 ms a second to 0
  (samehkhamis, #2584).

- The ground-floor change of #2560 is back without its frame cost. While
  the camera is dragged, points and icons on the ground floor are now looked
  at only once the camera has moved far enough that they could switch
  between their floor and the drawn ground. Rewriting other points of the
  same set every frame costs nothing extra, and nothing is allocated per
  frame for them or for the names and cards that follow them (samehkhamis,
  #2578).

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

- Data Library: seven live-endpoint entries from community proposals —
  Copernicus EFFIS wildfire burnt areas (WMS), MET Norway weather warnings,
  NOAA AWC US G-AIRMET and global International SIGMET aviation hazards,
  NVE Norway registered dams (ArcGIS), South Australia Traffic SA road
  incidents (ArcGIS), and USGS US volcano alert status (Sartor87, trygvehhh,
  jhairgallardo, bennypixel, GratefulDave, #2567).

- Active Fires tells a host the snapshot it ingested
  (`ingestedSnapshot()`), the fires it shows after its filter, held fires and
  Spotlight (`getShownFires()`), and when either changes (`subscribeFires()`),
  so a host drawing the same fires another way stops guessing them. An update
  asked for during a load reads again once that load ends, a read that fails
  after the timeline moved to another time sets no error, a selected or
  revealed fire that Spotlight hides no longer has a marker, and the row's
  "LIVE · updated" age now keeps current (German Khokhlov, #2566).

- News: the feed view's `timesFrom` no longer claims the whole window once the
  Conflicts feed is full. The feed keeps at most 600 reports, so on a day with
  more than 600 the oldest are dropped; `timesFrom` is then the later of the
  window's start and just after the oldest report kept, and a chart drawn from
  `times` can show the hours before it as unread instead of empty (gekh,
  #2565).

- A long flight over photorealistic 3D tiles no longer grows memory without
  end: past 50,000 tiles in the tree, cached tile content nothing has reached
  for a minute (less while the tree stays over) is unloaded and its nested
  tileset pruned, where before the desktop cache kept hundreds of thousands of
  tile headers and over a gigabyte of heap (samehkhamis, #2561).

- Dragging the camera well clear of the ground over 3D tiles no longer reads
  the tiles under it. That read copied tile geometry back from the GPU and
  waited for it, on many frames of a drag. Above 10 km, or more than about
  1.6 km over the terrain cached under the camera, no ground can be over the
  camera, so it is not underground whatever a read finds. Closer to the
  ground, with the globe shown, or before the terrain there is cached, the
  tiles are read as before. What is drawn and how the camera moves are the
  same as before. News report markers, OSM Places results, tropical cyclone
  storm and forecast points and mapped installation dots stand on the
  ground floor the app already keeps for their place while the camera is
  more than about 2 km from them, drawn over everything, instead of
  clamping to the drawn scene, which read the tiles under each one every
  time a tile loaded there. Closer in they clamp to the drawn surface as
  before, so they sit exactly on it; the switch glides each from one height
  to the other over 0.4 s, never hiding it, and their names and cards move
  with them. A point whose floor is not read yet waits off the map,
  never at sea level. A Street Level photo dot waiting for its floor is
  hidden, and a map click does not find it (samehkhamis, #2560).

- With ADJUST on and no camera to adjust, moving the mouse over the map no
  longer reads pixels back from the GPU for the hidden calibration handles:
  the hidden gizmo answers no pick, so each mouse move does about a third of
  the work it did. The handles pick as before once shown (mazy1998, #2559).

- A photoreal tileset hidden for two minutes (another map stack chosen) gives
  up the tiles it has loaded, freeing their memory; they load again when it is
  shown (samehkhamis, #2557).

- Camera feeds spend less time on the main thread. The active still camera is
  served on one animation frame that its own events and deadlines ask for,
  instead of a frame loop; the coverage cohort is ranked in one pass; and
  ADJUST mode holds continuous drawing only while a handle is dragged, so the
  map no longer redraws every frame while ADJUST is on and nothing moves. Live
  video keeps its own frame rate and real-time playback. Renderers may offer
  the `eyeHeight` capability (`camera.eyeHeight()`), the eye's height read
  without copying a pose (mazy1998, #2556).

- News report markers stand on the ground floor the app already keeps for
  their place, drawn over everything as before, instead of clamping to the
  drawn scene. Over the photorealistic 3D tiles that ends one GPU readback
  per marker each time a tile loads under it. Close up in a city a marker
  now stands at about street level, or on a low roof where the floor was
  sampled there, and one whose floor is not read yet waits off the map,
  never at sea level. Picture cards handed to a host carry the marker's
  height (Sameh Khamis, @samehkhamis, #2555).

- GPU icon layers spend less time on the main thread. The icon atlas places an
  arriving image after the last one instead of redrawing every image, and
  draws a burst of arrivals once, when the renderer next reads it. SVG sizes
  and data URLs are kept for the 512 most recently used, rather than all
  dropped at 128. Clamped icons out of surface samples for the frame no
  longer walk every queued row. Icons, their sizes and the heights they stand
  at are the same as before, frame for frame (mazy1998, #2552).

- A flight or vessel card's route preview stops drawing once it has settled
  and draws again when anything in it changes, and the annotation board is
  compared field by field instead of as JSON after every frame. What is
  drawn is the same as before (mazy1998, #2548).

- Clearing or undoing many annotations, a closed Omnibar, infrared cloud
  frames, a cloudless cockpit sky and the wind inspection marker cost less CPU.
  Clear and Undo present the board once instead of once per mark, and Undo
  counts live marks once instead of once per mark it restores. A blurred or
  dismissed Omnibar builds no rows, strip or counts until it is focused again
  or an arrow key reopens it. The infrared cloud key builds its table once per
  strength and skips clear pixels. A cockpit sky with no cloud showing ticks
  once a second instead of every frame, and draws again on the next frame
  when cloud arrives. The wind inspection marker reads the canvas box only
  when something can have moved it. What is drawn is the same as before
  (mazy1998, #2547).

- When a vessel feed reaches its row limit and reports its total, Data Layers shows how many of those ships are loaded and shown after filters, and keeps that count shown while the feed refreshes. Context shows that count alongside the worldwide total only when the same response reports that total (manjunath22466, #2540).

- Keep the full loaded Satellites count (including Starlink) in Context when
  the layer is turned off instead of falling back to the core-only worldwide
  summary, including complete loads saved in another tab (manjunath22466,
  #2539).

- Context hides the point Weather tile and reading card when a local reading
  is unavailable, including during retries; rows for enabled weather layers
  stay visible. `set_panel_open` for Weather refuses a failed spot until a
  retry is due and waits when a retry is due or already running
  (manjunath22466, #2538).

- During Timeline replay with nothing selected, Context's clock and Daylight
  follow the replay time, and Daylight also shows while layers are on.
  Weather readings and worldwide counts, which stay live, say `Live`. When
  no layer has Timeline coverage, Context offers `Back to live` below its
  clock (manjunath22466, #2537).

- Give listed compact tablet controls 24px touch targets, keep text fields at
  16px on touch screens, and allow pinch zoom (`maximum-scale` removed). Make
  Data attribution a native modal dialog that blocks embedded players and page
  shortcuts with full keyboard navigation, and give the Vectors and Imagery
  sections a Tools heading. Keep docked Chat and the globe controls clear of
  expanded Context, and hide the HUD in desktop windows 640px tall or less
  without changing its saved setting (manjunath22466, #2536).

- With Contacts already on, entering an aircraft Cockpit makes the ridden
  aircraft the Contacts subject and shared selection when Contacts had no
  subject or another one. With Local ADS-B on, the HUD fusion line reads
  `LISTENING` while a connected browser receiver streams ADS-B with no
  aircraft heard (including after records expire) and no enabled feed
  reports a warning or packet age. With Local receiver chosen, Radio's Data
  Layers row reads `Local receiver · Selected` while on and `Local receiver
  · Radio off` while off (manjunath22466, #2535).

- **Reset to default** restores the default Visual settings, including the
  Dual Reg HUD style, Tactical HUD layout, Sonar off with its default
  values, Auto quality, 60 FPS, and sky options. Anime fades now scale the
  user's chosen Milky Way brightness instead of overwriting it, while the
  Sky slider keeps showing the chosen value. The Cockpit vision indicator
  now follows direct style choices (1–6 shortcuts and voice
  `set_visual_style`), while scene shots keep the active Cockpit vision and
  apply their map style on exit (manjunath22466, #2534).

- The map draws at the Display panel's Frame rate whenever it draws
  continuously: a moving layer's pace no longer sets the frame rate of the
  whole map. A layer skips an update only when it has nothing new to show: it
  updates as often as its fastest mark in view needs (about half a pixel an
  update), from 3 a second up to every frame, so a selected aircraft seen
  close moves every frame while a far-off fleet updates 3 to 30 times a
  second (Sameh Khamis, #2524).
- Live vessel placement still runs at most 30 times a second at any Frame
  rate, and Wind's particles are painted as before (at most 30 times a second,
  and on each frame the camera moves), so a fast Frame rate costs no more of
  each frame than before.

- Support Node 24 only: `engines` is `>=24.14.0 <25`, and the setup doctor
  warns on Node 26 as on any newer Node. CI runs the unit tests eight ways and
  each browser check as its own job, so a push is checked in minutes rather
  than a quarter of an hour (Sameh Khamis, #2514).

- An application's split of an area's opened layer row can name the field the
  row starts on (`start: true`), keeping its switch order (Denis Groshev,
  @ZloyS, #2508).

- The News list can keep to an area: an application sets `filters.area`
  (`{name, geometry}`, a GeoJSON Polygon or MultiPolygon) and the list shows
  only the reports pinned inside it (a roundup counts when any of its places
  is inside; a report placed only at a country does not), its head reads the
  area's name, markers outside dim, and "Show news from everywhere" clears
  it. Turning News off, picking another hotspot or clicking a country badge
  drops it (Denis Groshev, @ZloyS, #2504).
- A host can open a list in Context with `showContextList(id)`
  (Denis Groshev, @ZloyS, #2504).
- The News panel takes Context's look: Sources is a switch (Conflicts |
  Local), Hotspot a dropdown, and the list a plain Latest label over the
  category bar, four named before Other. Each report is a plain row (severity
  dot, headline, severity · category · place, age); opened, it shows the
  picture, sources, sides, chips and time as before. The services the reports
  came through are credited once under the list (Denis Groshev, @ZloyS,
  #2504).

- An area's What's inside now counts News (each report once, even when it is
  pinned at several places inside) and opens a layer row in place to list its
  items, five at a time; an item opens on Inspect, a report as the News list
  opens it. An application can split a layer's items into bars or draw the
  opened row itself (`createApplicationTools({ areaLayerDetail })`)
  (Denis Groshev, @ZloyS, #2502).

- Place a detection row's record number by number rather than through a typed
  array's `set`, which cost more than the copies at a region view's thousands
  of rows a paint; a region bench (`scripts/bench-detection-region.mjs`) puts
  it at 0.41 to 0.61 ms a frame before and 0.08 to 0.15 ms after (samehkhamis,
  #2500).

- A card's entry button (Enter Cockpit, Orbital view, Bridge view, Cab view)
  reads in the page's language; it stayed English everywhere. The Cockpit
  asks for its regional brief with the page's language (`lang`) and asks
  again after a language change, so a host serving its own regional brief
  can name the place line in it; Core's own server ignores `lang`
  (German Khokhlov, #2499).

- Say when an analyst count leaves records out because a filtered value is
  unknown. "Delta flights landing at JFK" counted 0 because most live flights
  carry no route; the answer now reports `unknownValues`, the card reads
  "destination unknown for 23 matching flights, not counted", and an `only` or
  `highlight` request paints nothing instead of a "0 in area" chip that hid
  every flight (asturksever, #2497).

- Counted messages now take the plural of their count in all twelve languages:
  satellite pass summaries, camera counts, Recent Imagery hours and days and
  the others that read "1 satellites" or dodged the count with "Label: N".
  A message with two counts is split into clauses, each agreeing with its own
  number (German, @gekh, #2496).

- The News list can keep to a time range: it lists only the reports published
  in it, its head reads the span in UTC (with dates when it crosses midnight),
  map markers and country badges outside it dim, and picture cards stand only
  for the reports inside it. Turning News off drops the range. An application
  sets the range from a section of its own under the News filters
  (`addContextListSection` in `ui/context/card`), which gets the publication
  times the list draws on (Denis Groshev, @ZloyS, #2495).

- Named straits resolve to an area for counts and `resolve_area`. Strait
  names in other spellings (`Bab al-Mandab`, `Strait of Taiwan`, `Formosa
  Strait`, `Singapore Strait`, `Strait of Bosphorus`) find the Natural Earth
  shape; the Strait of Hormuz (also just `Hormuz`), the Strait of Dover and a
  few other main straits with no shape are approximate circles, and any other
  natural feature the geocoder finds without an outline is a circle around its
  extent, unless it is a river or its extent is long and thin. A host's
  `resolveNamedScope` answers before those circles, with a shape or a box, in
  `analyst_query` and `resolve_area`. Every approximate area says `approximate
  outline` in its scope label, and a count over one may include a few records
  just outside (Denis Groshev, @ZloyS, #2491).

- A WMS imagery product an app registers can name the time of day it asks
  for (`wms.time`) and how long the server takes to publish a day
  (`wms.latencyMinutes`), for servers that snap a bare date to the pass
  before it; a day is listed once it is published (Denis Groshev, @ZloyS, #2488).

- A layer that keeps its aircraft's motion as numbers hands it to detection
  as numbers, so writing it boxes nothing however many layers' shapes
  detection has seen (Sameh Khamis).

- A page or share link that restores a Recent Imagery day pinned in slot A
  starts again: it stopped on the splash screen with "Cannot access
  'pickedDisplay' before initialization" (@pondersome, #2482).

- Less main-thread work per frame with the same picture: no ground read under
  the camera above 100 km (each read over 3D tiles waited on the GPU, about
  4 ms); detection sources skip type, label and card lookups they already
  hold; and detection's rows test the horizon on numbers taken once a pass
  instead of a call each (Sameh Khamis, #2478).

- The camera's pose is made once while the camera stands still, not on every
  ask, of which layers make several a frame (Sameh Khamis).

- Moving icons copy their motion field by field by name: a move makes about
  29 bytes of garbage instead of 181, about 1 MB/s less with Satellites
  gliding (Sameh Khamis).

- Moving icons' segment times are worked out without a new array each:
  about 0.4 MB/s less garbage with Satellites gliding (Sameh Khamis).

- Detection icons' positions are read each frame without allocating: the
  shared motion evaluator, called with every layer's shapes, made a number
  object per icon per frame (Sameh Khamis).

- Submarine Cables frees its cable and landing-point data after two minutes
  off (about 20 MiB), fetching it again when switched back on
  (Sameh Khamis).

- Local GeoJSON layers such as Datacenters and Dams free their parsed data
  after two minutes off (about 40 and 14 MiB at a city view), loading it
  again when switched back on (Sameh Khamis).

- Matching a mission payload by name no longer keeps a whole satellite
  catalog's parsed entries for as long as the layer lives (about 6 MiB after
  one Space Missions switch-on): they are held weakly, so one roster's lookups
  share a parse and the entries go once nothing uses them (Sameh Khamis,
  #2467).

- Fires' records for Context's lists are a small class with the detection
  key made when read: 30,000 of them take 3.2 MiB instead of 18.3
  (Sameh Khamis).

- Submarine cable lines keep their points as numbers in one array, not an
  object each: about 7.75 MiB less at a city view (Sameh Khamis).

- The Active Fires row says LIVE once: `NASA FIRMS · LIVE · updated 19m ago`
  instead of `NASA FIRMS · LIVE · LIVE · updated 19m ago`, and a keyless,
  failing or cached row no longer claims LIVE at all
  (`UNAVAILABLE · NASA FIRMS · KEY REQUIRED`) (@asturksever, #2459).

- Hidden lines of no length, such as Datacenters' stems flush with the
  ground at a city view, are kept out of the line collection: 4,363 of them
  each held a polyline and a material for as long as the layer was on
  (Sameh Khamis).

- A layer left off for two minutes frees its memory on every device, not
  only on phones; switched back on later, it loads again. Cameras can now be
  freed (about 78 MiB at a city view), keeping docked, pinned and open
  cameras, and where its cameras are (Sameh Khamis).

- Data Library: NOAA SWPC's OVATION aurora forecast, the first `grid` entry.
  The model's estimated chance of visible aurora overhead, 30 to 90 minutes
  ahead on a 1° grid over both poles, drapes as a green-to-red glow from 5%
  up and is read straight from SWPC every ten minutes, with no key
  (Kaj Obst, @Kajjan7610, #2453).

- Data Library: a `grid` dataset format for fields of values on a regular
  lattice, JSON `[lon, lat, value]` records such as NOAA SWPC's OVATION
  aurora forecast. The grid drapes as one smooth image on the globe or the
  3D tiles, coloured along a manifest ramp from a threshold up, above Active
  Fires' heat and the air-quality field and under wind, clouds, radar and
  lightning. Longitudes on 0–359 wrap with no seam at the antimeridian, and a
  grid over its cell cap, or too sparse for its box, is refused rather than
  cut. Nothing downloads while the map source has nowhere to drape. The row
  counts the cells drawn, and `library:probe` fails a grid with nothing at or
  above its threshold (Kaj Obst, @Kajjan7610, #2452).

- GNSS cells' Context area and outline are made when read and held weakly,
  and Context reads a record's outline and area only where it needs them,
  keeping the bounds of static records: a 17,000-cell window holds about half
  the memory for Context, and refreshes and index rebuilds make less garbage
  (Sameh Khamis).

- CCTV cameras without a calibration of their own share one frozen,
  normalised default instead of each making its own copy on every pose update
  (Sameh Khamis).

- Show Buenos Aires in Bike Share: the city's Ecobici stations and their live
  bike and dock availability, from its public GBFS feed (Gonzalo, @g-avalos,
  #2447).

- Fix the translations of the strings added or changed since the last review
  in all twelve languages: Arabic and Hebrew labels name the correct side of
  the screen, place and layer names and counts fit the sentence, and terms
  follow each glossary (German, @gekh, #2445).

- Street-Level's coverage lines pass their positions as one flat array, not
  a point object per vertex (Sameh Khamis).

- A CCTV camera's viewshed colours are made from its hue when first drawn,
  not for every camera at load (Sameh Khamis).

- A line's look text is kept once per distinct look, not once per line:
  thousands of lines drawn alike no longer keep a copy of the same text each
  (Sameh Khamis).

- Each GPU icon row's pick objects are small classes with shared accessors,
  not object literals with a getter and setter made per row: a 28,000-row set
  held 23 MiB of pick objects, 3.5 MiB now (Sameh Khamis).

- Releasing Street Traffic's memory now also empties the shared cache of
  decoded road tiles (8 MB of JS heap over New York). That happens when Smart
  Layers retires the layer on a phone, and after the layer has been off for 2
  minutes on any device. Installations, outlines, the card map and the cockpit
  chart's water keep the slices they already read and fetch a tile again only
  if they need it. A retired Rain radar, Lightning density or Cyclone advisories
  layer no longer counts toward the session budget
  (German Khokhlov, #2440).

- With `hostFarView`, the news layer now hands the host every report the
  zoomed-out view would mark (`reports`), not only one pictured card per
  event, so reports without a picture are no longer left undrawn far out
  (ZloyS, #2438).

- The pass card's Visible label is one short word in Spanish, French,
  Russian and Ukrainian, so the row stays on one line as in English
  (Denis Groshev, @ZloyS, #2437).

- Chat and voice result cards name countries and seas in the UI language
  ("73 fartyg över Östersjön" instead of "över Baltic Sea"), and translate
  the ships layer's viewport note and the note that a layer is still
  loading. With a Nominatim geocoder configured, the AI model also gets
  geocoded addresses in the UI language (German Khokhlov, #2435).

- Next pass of a satellite says when a pass can be seen, on one line: Yes
  for the whole pass, "From 12:58 AM · NE" when it is seen only after it
  rises, "Until …" when only before it sets, a time range for a middle
  part (Earth's shadow or twilight cut the rest), ", low" while it stays
  under 30°; a pass that cannot be seen says daylight or Earth's shadow for
  the whole pass, not just its peak. The tool gives the first visible
  stretch's times and directions, and says when a slow satellite is seen
  again after Earth's shadow (Denis Groshev, @ZloyS, #2433).

- The news layer's selected report now also gives an application its id,
  exact publication time and named place (name, precision and point), so a
  host can run something on the report from its own card section (ZloyS,
  #2432).

- A workflow can add a panel of its own under Setup's controls with
  `setupPanel: { component, params }`, such as a list of satellite passes to
  pick from. The panel sets only the params it names, and Run passes them on
  (Denis Groshev, @ZloyS, #2431).

- Keep the minimized AI chat's latest reply clear of the open start-side
  drawers. The reply floats above the chat bar, but only the bar was checked
  against TOOLS and DATA LAYERS, so on shorter windows the reply covered their
  lowest items and took their clicks; the docked chat now moves beside a
  drawer its reply would reach (Denis Groshev, @ZloyS, #2430).
- The Active Fires row reads "NASA FIRMS · LIVE · updated 2m ago" instead of
  repeating LIVE (Denis Groshev, @ZloyS, #2430).

- Recent Imagery's satellite chips are one dropdown of ticks grouped by
  mission, with Clear and Done: tick several satellites, or a whole mission
  at once; share links keep the ticks (Denis Groshev, @ZloyS).

- An application can keep what a person made across visits through
  `tools.keep`: drawn shapes, imported files, area groups and ended runs.
  `snapshot()` returns it, `onChange` says when to save, and `restore()` puts
  it back; Core stores nothing itself. A restored run comes back hidden and
  marked kept. Opening one shows its saved result with its time and "Kept from
  your last visit", with no new search, and Run again fetches fresh. A restored
  Recent imagery layer reuses a kept run on the same box instead of starting a
  duplicate. The Runs list reads "From your last visit · hidden until you open
  one", plus an optional note the host sets.

- `divisionPolygons()` decodes the admin-1 divisions for each caller and no
  longer keeps them for the session (18.5 MiB in an empty app); the compact
  pack they decode from is still kept (Sameh Khamis).

- Context's Nearby fill no longer makes a point for every nearer part of a
  record it measures: the nearest part is kept by index and its point made
  once (Sameh Khamis).

- Context's Nearby fill measures each record's distance to the view footprint
  on numbers, with no vector made per point and edge; the same distance, bit
  for bit (Sameh Khamis).

- Fire records and the fires layer's pooled detection entries keep one shape:
  the fields the layer fills in later are declared when a record is made, and
  the entries declare detection's fields as other layers' do. Code that met
  fires of many shapes boxed every number it read or wrote (Sameh Khamis).

- `query.isOccludedAt` does the horizon test on numbers, the same sums in the
  same order as Cesium's `EllipsoidalOccluder`: the label pass's test no
  longer goes through Cesium's shared vector functions, which boxed each
  number they read (Sameh Khamis).

- `densifyRhumb` measures and splits each leg on numbers: a line drawn along
  rhumb lines (Submarine Cables, GeoJSON lines) no longer makes a rhumb line
  and its closure per leg. The same points, bit for bit (Sameh Khamis).

- Static annotations (pins, rings, boxes, zones, measurements, manual paths,
  and reduced-motion routes) no longer hold a continuous 30 FPS render loop
  while the camera is stationary: continuous 30 FPS rendering is held only
  while an unhidden animated directional route is active, zero-speed flow
  primitives stop requesting frames, and board updates, fades, callout sizing,
  and loading-surface height retries render on demand (Bilawal Sidhu, #2412).

- Submarine Cables works out each cable's stem and label point on numbers,
  leg by leg, and keeps it per geometry: switching the layer on no longer
  makes an object per vertex and a rhumb line per leg for every cable. The
  point is the same, bit for bit (Sameh Khamis).

- A detectable object may carry `positionXYZ`, a `Float64Array` of its
  position that its layer keeps equal to `position`; the label pass reads it
  in place of `position` when present. That line reads the points of every
  layer, where a position stored as a class has its numbers boxed; a typed
  array's are not (Sameh Khamis).

- Apps extending Recent Imagery can register a product with a picture every
  few minutes, such as a weather satellite: its run lists the last hours, one
  card an hour, with a time strip of every step and play; of several
  satellites, the one nearest the area is listed (Denis Groshev, @ZloyS).
- A Recent Imagery display preset that draws another layer may name that
  layer's own tile grid level (Denis Groshev, @ZloyS).

- Old data shows how old it is (`3M AGO`, `Updated 3 min ago`, or `Cached`
  when its time is unknown) instead of STALE, in the normal colour, and is
  never a layer error; the Data Library badge for an out-of-date entry reads
  OUTDATED (Sameh Khamis, #2408).

- The label pass reads each candidate's position once a pass into numbers,
  and its horizon test, projection and bracket-group sample work on those
  (`isOccludedAt` on the renderer query, `isPointVisibleAt` on the overlay's
  horizon, `DetectionBracketGroups.sampleAtXYZ`, `worldCellKeyAt`): each read
  the point again in code that reads points of every kind, where a point
  stored as a class has its numbers boxed. Every frame of four seeded
  detection scenes is as before (Sameh Khamis).

- The News layer can leave its zoomed-out view to the app that hosts it:
  with `hostFarView: true` beside `pictureCards`, it draws no beacons,
  report markers or country badges above the detail height, only the
  selected report's marker, and `pictureCards` hears whether the close-up
  view is shown (`detail`) (@ZloyS, #2406).

- Apps extending Recent Imagery can register a product served by a keyless
  WMS 1.3.0 server that takes a day as its time; a day whose picture is all
  transparent counts as empty (Denis Groshev, @ZloyS, #2405).

- Apps extending Recent Imagery can register a daily global mosaic: its days
  list one a date, as the daily overview's do, under the satellites it names.
  A layer preset can name one layer for each of its products
  (Denis Groshev, @ZloyS, #2403).

- A fire's floor is read every frame through a point kept with it
  (`floorPoint` and `readFloorPoint` on the ground floor, `cellKeyAt` and
  `realEllipsoidalGroundByKey` on the terrain heights): the keys of its cell
  are worked out once, and the height comes back in a kept typed array rather
  than as a returned number. The same cells are read and kept recent in the
  same order as `cachedGroundFloor`. For 400 fires in a Node rig the fires'
  detection pass went from about 25 KB to 0.2 KB allocated per frame (Sameh
  Khamis).

- Recent Imagery's SHOW follows the day on the map: a day that cannot make the
  picked preset shows one it can, and SHOW, its notes and the
  before/after line name what the map draws. The pick is kept, so the next day
  that can make it shows it again (Denis Groshev, @ZloyS, #2401).

- Every route comes from the FOSSGIS Valhalla server instead of OSRM:
  Directions, the search box's routes and the AI's route tool. Routes,
  distances and times may differ slightly from before; turns read the same,
  in every language.
- Directions' Setup has Avoid (Drive): Motorways (interstates), Toll roads
  and Ferries, shown while Travel is Drive. A ticked kind is avoided where
  there is a reasonable way round. Run again keeps the ticks.
- Hosts that configured `routing.endpoints {foot, car, bike}` for OSRM now
  give one Valhalla base URL as `routing.endpoint`.

- Directions is a workflow: TOOLS ▸ Workflows ▸ Directions opens a Setup in
  Context ▸ Runs with From and To, each a typed place (with suggestions) or a
  point picked on the globe, and Travel (Drive, Walk, Bike). Setup opens
  waiting for From's click on the globe, then To's, and routes as soon as
  both are set. The route is a run, kept in Runs with Hide, Show and Run
  again; its card lists the turns and FLY. The Directions switch under
  Vectors and its card in Context ▸ Inspect are gone.

- Recent Imagery: a day whose product has no cloud figure (an app's radar
  product, say) no longer reads "cloud unknown" in its details line or in the
  value at a point (Denis Groshev, @ZloyS).
- Recent Imagery: the scenes of one radar pass that start either side of a
  minute show one pass time on the day card, not two (Denis Groshev, @ZloyS).
- Recent Imagery: a registered product's credit can carry its day's year, so
  an app's Copernicus Sentinel credit reads "Contains modified Copernicus
  Sentinel data 2026" as Sentinel-2's does (Denis Groshev, @ZloyS).
- Recent Imagery: a day pinned in a shared link is no longer dropped when the
  box holds more scenes than the catalog read returns; it is looked up on its
  own day and kept unless that lookup finds nothing (Denis Groshev, @ZloyS).
- Recent Imagery: when the catalog holds more scenes than one read returns,
  the notice now says older days may be missing and from which day, instead
  of pointing to a newer clear day; it names no cloud for radar
  (Denis Groshev, @ZloyS).
- Recent Imagery: EXPORT downloads the picture the map shows when a display
  preset other than the day's own tile is chosen (another GIBS layer, a
  grey or ratio picture from the tile's channels, or a Sentinel-2 10 m day
  drawn from its bands) (Denis Groshev, @ZloyS).

- The detection label pass hands its per-contact numbers to helpers through
  kept typed arrays instead of arguments, and its scratch points, rects,
  sector and opacity counts are classes. Numbers passed to or returned from a
  call the optimizer does not inline were boxed into a new heap number for
  every contact, label and bracket of every frame. New slot forms:
  `keyholeLabelAlphaAt`, `detectionBracketAlphaAt` (the aircraft floor worked
  out again only when the outside opacity changes), `worldCellKeyOf` and
  `DetectionBracketGroups.sampleAt`; the bracket groups' glyphs are a class
  and their `append` receives the glyph. For 1,500 moving contacts in a Node
  rig the pass went from about 265 KB to 64 KB allocated per frame; every
  frame of six seeded scenes draws the same as before (Sameh Khamis).

- The render pace's screen speed keeps its numbers in a typed array, and
  readers hand it each move through its kept `move` (`ScreenMove`,
  `seesMove`, `addMove`). Closure numbers and readers' points of many shapes
  boxed a number per mark (1.8 MB/s in a browser). The aircraft pace,
  satellites and traffic read through it, bit for bit as before (Sameh
  Khamis, #2395).

- Development tools move to Vite 8 and `@vitejs/plugin-vue` 6: builds take
  about a third of the time and the main bundle is a little smaller, for the
  same browsers (Sameh Khamis, @samehkhamis, #2393).

- `_drawOverlay`'s solve is moved whole into its own function,
  `_solveOverlay`. Together they were too big for V8 to optimize, so the
  label pass ran in the interpreter, boxing every number (about 3 MB/s). Each
  is now about 29 KB of bytecode, under the 61 KB limit. Run side by side
  over 240 frames in six scenarios, old and new draw the same, frame for
  frame (Sameh Khamis, #2392).

- Per-frame reads of icon positions see one object shape each:
  - The icon book reads each icon's lerp or arc from a kept `MotionPath`, filled when its segment changes, bit for bit what `motionPositionAt` gives.
  - `IconSizer.measure` and `toLonLatInto` read coordinates that each layer copies in.
  - Military detection positions are `Vec3`s.
- In Chrome, a line reading numbers from objects of mixed shapes boxed every number. Measured in Chrome, a pace reading of 20,000 icons now allocates 7.5 KB, down from 1,071 KB, and a detection pass of 6,000 icons 2.2 KB, down from 573 KB (Sameh Khamis, #2391).

- Imaging passes: Show is one Show all tick, off at first (a run saved with
  Every pass overhead keeps it). Next pass of a satellite's slow-run card
  counts the satellites the run will check, "This run checks 9,214
  satellites", where it said thousands (Denis Groshev, @ZloyS, #2389).

- A clock's time (`MotionClock`, and the one `motionPosition` hands its time
  over in) is always stored as a number. One other value, such as an
  undefined time, made V8 widen the field for every clock, and every time
  written after was boxed: one such call took a pace reading of 20,000 icons
  from 0.2 KB to 269 KB.
- `toLonLatInto` writes into one kept `LonLat`: the flight, military and
  satellite builders copy its two numbers to their objects, and the satellite
  spotlight objects are `LonLat`s. Five shapes reached its stores, so each
  boxed a number (Sameh Khamis, #2388).

- Flights, military and vessels size each detection bracket through a kept
  `IconSizer`, which takes the camera once per pass. Each icon's range,
  metres per pixel, near-far scale, recession scale and drawn size are worked
  out in its fields, bit for bit as the helpers give them, so no number is
  passed to or returned from a call per icon (each would be boxed). A pass of
  1,726 flights in view allocates 1.4 KB, down from 109 KB (Sameh Khamis,
  #2387).

- Apps can add Recent Imagery kinds and display presets
  (`registerRecentImageryExtensions` in `./layers/recent-imagery/extensions`):
  a kind switch, a SHOW dropdown with notes, and, for Sentinel-2 10 m days,
  band combinations and indices read from the extra band files for the day on
  screen. Core registers nothing itself, so its own panel is unchanged
  (Denis Groshev, @ZloyS).

- In Runs, a row's "Area modified, Run again" runs again on the area as it
  is now instead of opening the old run, and Show on a hidden live run keeps
  that run on the place it ran on. A run's head time no longer restyles an
  evidence item's time line, and the Steps chevron follows right-to-left
  text. A live workflow can set `live.badge: false` when its result is a
  moment rather than a feed (a count), and its run then never reads LIVE
  (Denis Groshev, @ZloyS, #2385).

- `motionPositionAt` works out the maths of its helpers (`lerpFraction`,
  `arcSeconds`, `arcOmega`, `sinc`, `equalsEpsilon`) in place, in their order
  of operations. In a browser the helpers were not inlined, and a number
  passed to or returned from such a call is boxed into a new heap number. The
  point is bit for bit the same; with inlining off, a pace reading of 20,000
  icons allocates 0.3 KB, down from 1.9 MB (Sameh Khamis, #2384).

- The detection objects of flights, military, vessels and satellites are now each made with every field a pass writes on them, in order, followed by the fields detection itself writes (`declareDetectionFields`, `src/data/detectionFields.js`). Each layer's objects keep one shape. Detection used to add its fields as it first needed them, so a layer's objects ended up in many shapes, and every number written into them (`lon` and `lat`, the bracket) was boxed into a new heap number.
- These four layers fill their detection list by index and cut it to length at the end. Emptying it first dropped its storage, which then grew back on every pass.
- `toLonLatInto` computes `hypot2` itself, bit for bit, because a number a call returns is boxed when the call is not inlined.
- In a Node bench of 5,000 flights that includes detection's own writes, a pass now allocates 0.1 KB, down from 310 KB (Sameh Khamis, #2383).

- The aircraft pace reads each icon's two positions at kept clocks (`MotionClock`, `motionPositionAt`, `positionAt`). It no longer passes each time as a number, which V8 boxed into a new heap number for every icon. A path that ends sooner is stretched by moving the kept start point back along the move, not by passing `add` a scale. The pace it finds is unchanged; a reading of 20,000 icons now allocates 0.3 KB, down from 320 KB (Sameh Khamis, #2382).

- A run's card in Runs shows when it ran on its back line, LIVE only for its
  first 15 minutes on the map, and one line under its name: the nearest town
  (else its coordinates), the area's size in the page language, and the
  settings its workflow marks `head`. Run again, Edit, Hide and Remove share
  the width, "Area modified, Run again" shows once its drawn shape changed,
  and About this run becomes a Steps row at the foot (Denis Groshev, @ZloyS,
  #2374).

- A workflow run by voice or typed chat on a place `resolve_area` drew
  covers every part of that area, not only the 24 its outline draws, and
  the outline no longer becomes "here" or "the shape I drew" for later
  runs: it is listed after the view (Denis Groshev, @ZloyS, #2368).

- Add the USGS stream and river cameras (HIVIS) to the CCTV Mesh: up to 500 keyless stills from USGS streamgages across 45 states, DC, Puerto Rico and Guam, one state at a time so a lower cap keeps every state. The camera list is the USGS National Imagery Management System's, and USGS imagery is in the U.S. public domain. Cameras HIVIS hides, and cameras with no image in the last 24 hours, are left out. Set `CCTV_USGS_HIVIS_ENABLED=0` to turn the pack off (daikaginza, #2367).

- Add the Illinois cameras from IDOT's Gateway Traveler Information System (Travel Midwest) to the CCTV Mesh: up to 500 of about 2,290 keyless stills from the IDOT districts, the Illinois Tollway, and DuPage and Kane counties, nearest Chicago first. IDOT publishes the camera layer under CC BY-SA 2.0 and describes each snapshot URL as suitable for an `<img src>` tag. Each view faces the direction the layer states. An offline camera answers with Travel Midwest's "Snapshots Unavailable" card, which shows as `CAMERA UNAVAILABLE` and marks the camera degraded. Set `CCTV_ILLINOIS_ENABLED=0` to turn the pack off (daikaginza, #2365).

- Data Library: add the City of Melbourne's pedestrian counting sensor
  locations (134 sensors, CC BY 4.0) as a point dataset. This is the Data
  Library entry the maintainers invited when #638 was closed (daikaginza,
  #2364).

- Data Library: add the boundaries between tectonic plates, from Peter Bird's
  PB2002 model as published by Hugo Ahlenius (Nordpil) under ODC-By, as a global
  line dataset. This is the Data Library entry the maintainers invited when
  #606 was closed (daikaginza, #2362).

- Data Library: add US nautical charts from NOAA's Chart Display Service, drawn
  from its Electronic Navigational Charts and updated weekly by NOAA. The entry
  is marked not for navigation (daikaginza, #2361).

- Add the Luxembourg motorway cameras (CITA, Administration des ponts et chaussées) to the CCTV Mesh: 94 keyless stills on the A1, A3, A4, A6, A7 and A13. The camera list is CC0 open data on data.public.lu, and CITA's FAQ says its webcam information is available without restrictions. A camera that is offline answers with CITA's own "unavailable" card, which now shows as `CAMERA UNAVAILABLE` and marks the camera degraded. Set `CCTV_LUXEMBOURG_ENABLED=0` to turn the pack off (daikaginza, #2359).

- A Data Library dataset without `display.rank` now spreads its markers over a
  zoomed-out view when it is opened there. Its features carried no importance,
  so the level of detail kept the ones nearest the camera, bunched under one
  point. Feed order is now their importance, so the view shows the features
  that come first, as `docs/DATA-LIBRARY.md` says. After zooming out from a
  close view, some of the features that view drew can still keep a place
  (daikaginza, #2358).

- `AIS_PROVIDER` picks the feed Live Vessels read, and Fintraffic Digitraffic
  (Finland and the Baltic, no key) is one of them (daikaginza, #2357, for issue
  #2253).

- The docs and the POWER UP row no longer offer an AISStream key: AISStream shut
  down on 31 Dec 2026 (daikaginza, #2356).

- The aircraft pace works out where an icon is now only for icons whose move ends in view. `screenSpeed.sees(to)` gives the view check that `add` makes, so a reader can ask it first. Icons out of view were counted for nothing, yet each had both of its positions worked out four times a second. The pace it finds is unchanged (Sameh Khamis, #2347).

- An application can add its own section under the actions of an item's
  Context card, with the item it is on (`addContextCardSection` in
  `ui/context/card`). `workflows.forSelected()` lists the workflows that fit
  the selected item and `workflows.openSetup(id)` opens one's Setup on it.
  A "Run anyway" prompt now goes when Setup moves to another place.

- Areas: an application can add its own section to each area's page
  (`createApplicationTools({ areaPageSection })`, called with a fresh
  element, the area and an abort signal) and put an amber dot on the Areas
  tab (`areas.setAttention`). The standalone shell adds neither (#2344).

- TOOLS ▸ Directions is a switch, pressed like Draw, and its settings moved
  into a DIRECTIONS card at the top of Context ▸ Inspect: travel mode and
  swap, A and B with their coordinates and SET / MOVE (CLICK THE GLOBE while
  armed), the hint or the route's distance and time, numbered turns, FLY and
  CLEAR. Turning it on waits for a globe click for the start. TOOLS text uses
  Context's sizes (#2343).

- Two per-frame loops no longer allocate an object for every item they visit:
  - **Aircraft icon pace:** reads the kept id list (`idList`) instead of copying every id each reading (`ids()` is `[...items.keys()]`).
  - **Satellite dots:** `_reckonPoints` walks its `Map` with `forEach` instead of a keys iterator, whose results Chrome keeps as garbage, one a satellite a frame.
  (Sameh Khamis, #2342).

- Draw's marker shape is called a Point everywhere, and clearing a drawn
  shape's name gives it a numbered name again (#2341).

- Imaging passes can group its satellites by constellation, operator or
  sensor type, and "now" on its bar moves with the clock. Open on a pass shows
  the satellite's card with a way back to the run, as it was left, and Path
  draws each pass's in-view stretch dashed (#2339).

- The detection pass reads the camera once per pass for aircraft, not once per aircraft:
  - **Per-aircraft lookups:** it hands each `getDetectableObjectById` and `getTrackedDetectableObject` call a pass number. The aircraft and military layers keep the pose, the horizon, the canvas height and the drawn-scale view for that pass. Each pose read built new vectors and an east-north-up frame.
  - **Icon pace:** reads each icon's position into two kept points.
  (Sameh Khamis, #2338).

- Areas gets groups of your own (New group, a row's ⋮ moves an area in or out, a group's ⋮ renames or removes it) and Group: kind in the sort menu; Remove ticks areas or whole files, with Select all. An area's page has Rename, Hide, Remove and Open on Inspect as icons beside its name, Zoom and Copy beside Run a workflow here, and What's inside counts each enabled layer's items inside the area. Setup's Runs on offers Select area…, and Draw, an area's page and Setup share one round colour circle whose colours pop up in a bubble. Recent imagery gives a point a 15 km box and names satellites short on day cards (Denis Groshev, #2336).

- The satellites' per-frame work allocates far less:
  - **Detection pass:** marks are a class of their own, the list is refilled in place, and a mark's class text is kept until its class, group, constellation, language or wording changes. 2,863 marks allocate 0.1 KB a paint instead of 363 KB.
  - **Frame tick:**
    - The dots changed in a frame are marked in a kept list, not a `Set` emptied and refilled every frame, which allocated about 32 KB a frame.
    - A dot's pace mark is a class of its own, and the time it was last reckoned for is kept on its point, not on the catalog entry. Each write of those was boxed, about 37 KB a frame.
    - `Map` loops walk keys rather than entries.
  (Sameh Khamis, #2335).

- Setup's satellite Category is now a dropdown of ticks: any number of
  categories, Imaging at first, "Any" for all or none. A typed or spoken ISS
  ask searches the ISS, and a run of thousands of satellites (Starlink or
  every category) asks first with a card over Setup (#2333).

- Per-frame distances no longer allocate: `Math.hypot`, which V8 does not
  optimize and which boxed about 48 B a call, is replaced by `hypot2` and
  `hypot3` (`geo/vector.js`), equal to V8's result bit for bit, and the
  detection pass pools aircraft screen rects of their own shape. 400
  aircraft through the detection pass make 91 KB of garbage a frame instead
  of 112 KB (Sameh Khamis, #2332).

- Translating a message no longer builds a Set, an iterator and a result
  object on every call to look up a host's override: about 300 B a call
  before, 0 to 41 B now, which matters for labels translated per item on
  every frame (Sameh Khamis, #2330).

- Workflows take a buffer around a drawn, imported or found area, line or
  pin: Buffer in Setup, a slider from −5 to +50 km, grows the shape or
  shrinks an area, the run works
  on the buffered shape and draws it dashed, and the run's name says how far
  ("Lake Tahoe + 2 km"). Voice and typed chat can run a workflow on an area
  `resolve_area` drew, with a buffer (Denis Groshev, @ZloyS, #2329).

- Fires, the detection pass and ground-floor reads keep their per-frame work
  in reused memory: lists are refilled in place, the terrain height cache
  keeps its recency in a linked list instead of moving a key on every read,
  and a floor read works out its cell once. With 400 fires the fire list and
  its floor reads made 19 KB of garbage a frame instead of 64 KB
  (Sameh Khamis, #2328).

- Recent Imagery drapes a day over Google 3D instead of switching the map to
  Esri. Comparing two days, or a day with the basemap, still borrows the flat
  Esri map and gives Google 3D back afterwards. Opening a day frames its whole
  area in the part of the map the panels leave clear (Denis Groshev, @ZloyS,
  #2327).

- Flights draws a fixed transmitter with an eight-character `TXP` callsign
  (`TXP1HAWK`, `TXPCUZCO`) as a ground station, not an airport vehicle,
  whatever type its feed gives it (Sameh Khamis, #2326).

- Export `render/camera/anchoredZoom`, the shared rule for a wheel zoom on the
  selected thing, with declarations, so any camera controller can stop short
  of the thing as the Cesium port does (Sameh Khamis, #2321).

- Vessels: search-and-rescue aircraft ask for the ground under them only when selected or within 150 km of the camera, as Flights' aircraft do, so a whole-globe view no longer downloads terrain under parked ones far away (Sameh Khamis, #2320).

- Zooming in on the selected plane, satellite or vessel no longer dives
  toward the ground when the wheel starts during the flight to it or already
  close to it, stops when another camera move takes over, and never takes
  the eye under the ground on a slanted approach (#2319).

- Vessels: coast and base stations ask for the ground they stand on only once the camera is low enough to draw them, so a whole-globe view no longer downloads terrain under every station on Earth (Sameh Khamis, #2318).

- A failed Cesium geometry build no longer stops the globe. The failed shape
  is left out, the rest keeps drawing, and Retry no longer stops the globe on
  it again. The render error notice for a failed request shows its HTTP status,
  when it has one, and a short preview of the reply (manjunath22466, #2316).

- Context's Flights count follows each poll: a layer that is on and whose snapshot covers the whole world shows its own count and time instead of the worldwide summary fetched every half hour, whichever is newer (Sameh Khamis, #2315).

- Flights and Military ask for the ground under their low and parked aircraft only where it can be seen: a flying aircraft's within 150 km of the camera, its height counted, so a whole-globe view no longer downloads terrain under aircraft too small to show it; a parked one's from any height, read once and kept (Sameh Khamis, #2314).

- Recent imagery's Context row and a card's Recent imagery here open the workflow's Setup on that place instead of turning imagery on; a line under the Days heading says how many days Max cloud hides (`1 of 3 shown · Max cloud 20%`); Draw's rectangle shape is called Box (Denis Groshev, #2310).

- Voice and typed chat can show a before and after in one find_imagery call: `beforeDate` pins the best earlier day beside the pick in Recent Imagery's A/B swipe, before on the left (Sameh Khamis, #2309).

- Recent Imagery copes better with busy imagery hosts. When NASA's catalogue
  or thumbnails, Earth Search or the Sentinel-2 bucket answer 429, 500, 502,
  503 or 504, the request is made again, three attempts in all: after 2 s and
  4 s for a 429, after 0.5 s and 1 s otherwise, or as long as a Retry-After
  the browser can read asks. A failed connection is tried once more. NASA's
  catalogue searches now name the app in the `Client-Id` header NASA asks for.
  The Data attribution list credits the data behind each NASA day: Copernicus
  for HLS Sentinel-2, the U.S. Geological Survey for HLS Landsat, and NASA
  LANCE for VIIRS. The day-view icons in the run panel fit their buttons
  again (Denis Groshev, @ZloyS, #2306).

- Rail and Transit show where they have vehicles from orbit: above the height they load at, each marks every feed it can load with a white-ringed dot (Rail blue, Transit amber), as Bike Share marks its cities, and a click on one flies straight down over the feed (Sameh Khamis, #2305).

- Imaging passes judges a drawn line, a drawn area or the view by its outline,
  not by a circle round its centre, so a long line no longer reads "in its
  swath" for passes that never come near it. Radar rows give the incidence
  where the radar would look and which side of its track the place is on;
  Sentinel-1 and the other radars on a standing plan have the place in their
  swath, and a radar's card says how far out it looks. COSMO-SkyMed and CSG
  count a pass as in reach only up to 50° incidence (Denis Groshev, @ZloyS, #2304).

- A run's actions (Run again, Edit, Hide or Show on map, Remove, and Cancel
  while it runs) are now icons with a short caption each, beside the run's
  name in every workflow's run card, or on their own line under it where both
  do not fit; a live workflow can leave out Hide and Show with
  `live.mapToggle: false` (Denis Groshev, @ZloyS).

- Detection, Context and the photoreal tiles sit out the opening: callouts are
  neither solved nor painted, the view is not read from the screen, and the
  tiles do not stop the camera while it flies in, which took time from the
  opening's frames; each catches up right after it. `holdOpening()` marks an
  opening as playing for one Core does not play itself (samehkhamis, #2301).

- Recent Imagery runs get a cloud button at the end of the opacity row. It
  hatches where Sentinel-2's own cloud map finds cloud over the shown day, on
  each side of a comparison; on Landsat and other days without that map it
  cannot be pressed and its tooltip says why. The run remembers the choice
  (Denis Groshev, @ZloyS, #2300).

- Moving icons no longer allocate on every update under Node 26.14: the
  icon fast path clears its two kept lookup lists with a loop instead of
  `fill`, which gave each list a new backing store there and failed the
  allocation test (Denis Groshev, @ZloyS, #2297).

- Decode the aircraft, transit, vessel and satellite view sheets at half
  their size on a phone, tablet or other device short of memory (a touch
  screen with no mouse or trackpad, or a browser reporting 4 GB of memory
  or less). Their textures take 24 MiB together in place of 120 MiB, and
  the sprites are a little softer there; their edges keep their
  brightness. Other devices are unchanged
  (German, @gekh, #2296).

- Turning Fire Perimeters off now frees its GPU buffers and scene primitives
  instead of only hiding them; turned on again, it draws every fire again
  (German Khokhlov, #2295).

- Touch-only phones and tablets, and devices reporting 4 GB of memory or
  less, build Cesium's primitive geometry (outlines, perimeters, ground
  fills) in at most two workers instead of one fewer than the CPU cores. In
  an 8-core phone emulation with Datacenters, Fire Perimeters and Earthquakes
  on, the tab runs 5–6 workers in all instead of 11 (2 of them for geometry
  instead of 7), and their heap grows by about 9 MB instead of 27 MB; other
  devices keep Cesium's count (German Khokhlov, #2294).

- Datacenters build a hall's building footprint only while it is in view and
  at least half a pixel across on screen (the median hall from about 430 km
  straight down), so no footprint that would show is left out. A footprint
  rebuild waits for the one still building, so a long pan on a slow device
  still brings new halls in. Turned on far from the ground with no hall
  selected, the layer now adds about 25 MB less JS heap and starts no Cesium
  geometry workers (German Khokhlov, #2293).

- Zooming in with the cursor on the selected plane, satellite or vessel now
  heads for it and stops a readable distance away, instead of diving toward
  the ground under it and losing it off the top of the screen. The zoom moves
  and coasts as any wheel zoom does, and the stop allows for the playback rate
  (asturksever, #2292).

- On constrained and touch-only devices, Smart Layers now reclaims cached memory
  from retired layers and refunds their session budget slot once release is
  confirmed, enforces a single concurrent heavy automatic layer so AIS and Active
  Fires do not stack, applies mobile volume caps to Street Traffic, Public
  Transit, and Rail (reconciling already-loaded data on cap changes), and aborts
  stale pre-motion admissions on `moveStart` without changing desktop behavior
  (Mazeyar Moeini Feizabadi, @mazy1998, #2291).

- The Radio panel names its stations' cities in one `nearestCities` lookup,
  cancelled when the stations change, instead of reading the cities index
  station by station. The index helpers that need no pack file move to
  `src/data/cityIndex.js`, exported as `@gods-eye-view/core/data/city-index` and
  re-exported by `wikidataCities.js` (samehkhamis).

- Let an app that adds its own workflows judge satellite passes and draw what
  a sensor covers: an evidence item's `band` (rings beside its track) is drawn
  under its path as amber areas with no size label when Path is pressed, and
  `@gods-eye-view/core/tools` exports the satellite lookup and pass maths the
  pass tools use, with the great-circle helpers at
  `@gods-eye-view/core/geo/distance`. Path draws a row's path again after Hide
  on map instead of doing nothing, and is pressed only while the path shows;
  a satellite named with a category is found only in that category (Denis
  Groshev, @ZloyS, #2282).

- Searching for a military base by name, such as Fort Campbell or Ramstein Air
  Base, selects it in Mapped Installations: the layer turns on, the view frames
  its outline and its card opens. A city with a similar name still comes first
  (bilawalsidhu, #2279).

- Eliminate Metro-zoom frame freezes on local infrastructure layers by enforcing
  a shared per-frame ground-sample budget (max 5 calls / 4 ms wall time) with
  selected and nearest visible pin priority in `localGeojsonCore.js`, converging
  deferred pins across consecutive frames without hitting the 2 s miss cooldown
  or exhausting retry arms, and time-slicing GeoJSONL parsing in ~4 ms chunks
  via `parseGeojsonLinesAsync` with clean cancellation on disable
  (bilawalsidhu, #2278).

- A docked camera playing recorded footage now says `Docked · replay`, with a
  hollow green ring instead of the live pulse; its pin and card say the same,
  and the camera list says `Replay`. A host whose camera media follows the
  timeline tells the layer with `showPast(on)` (#2275).

- Luminous borderless glow orbs across all static layers, translucent unverified
  CCTV markers, zero-topple nadir stem foreshortening, and O(1) billboard
  dissolve tracking: switches orbital/continental Data Center and Dam markers
  from hard-outlined points to cached radial-glow billboard sprites, restores
  lush borderless `ATLAS_ORB_RECIPES` glow radii/opacities (`rim: false`), gives
  un-fetched `unknown` CCTV orbs a translucent tinted fill inside their halo,
  starts stem pitch foreshortening at `48°` and caps eased stem height by the
  live pitch envelope to reach `0` by `74°`, and tracks active billboard
  dissolves in `draw.js` so static icon sets skip per-frame dissolve scans
  (Bilawal Sidhu, @bilawalsidhu, #2274).

- Demand-load fleet view sheets and release stale `iconAtlas` /
  `IconSetPrimitive` GPU textures and buffers. Registering a view sheet with
  `draw.views()` now stores layout metadata only without fetching, decoding,
  or uploading a WebGL texture until an active visible icon row references it,
  and ref-counted view sheet entries abort in-flight loads and destroy their
  GPU texture as soon as the last referencing set is disabled, cleared,
  switched to flat icons, or destroyed (reloading cleanly on demand behind the
  fallback glyph). Replaced `iconAtlas` backing canvases are zeroed on resize
  and freed when no GPU icon primitive is active without losing static slot
  caching, while hidden, empty, and destroyed primitives immediately release
  stale atlas textures, VAOs, vertex/index buffers, and extras float textures
  and recover cleanly across layer toggles (Bilawal Sidhu, #2272).

- A playing CCTV video on its plane redraws the scene once per frame it
  presents, not every display frame: a camera that sends a few frames a second
  no longer keeps the whole globe redrawing at the display's rate. It still
  holds continuous rendering, uncapped, while another owner holds it, so a
  slower holder does not cap the video (Sameh Khamis, @samehkhamis, #2271).

- Cohesive Data Layers colour legend, orbital/continental marker tuning,
  altitude-gated flight subordination, and smooth stem-collapse-then-zoom across
  CCTV, ALPR, installations, datacenters and dams: adds single-accent swatch and
  feed-chip wiring (`cctv.atlas.accent`, `alpr.atlas.accent`,
  `installations.badgeAccent`), rimmed `ATLAS_ORB_RECIPES` sprites and 5 px
  dark-rimmed infrastructure globe dots, raises CCTV's orbital threshold to
  7,000 km and fixes stale CCTV view-icon persistence across disable/re-enable,
  subordinates ambient flights over 250–800 km camera altitude when any static
  layer is enabled (`staticLayerPresence.js`), and adds a shared 240 ms
  collapse / 160 ms handoff / 220 ms bloom selection transition with
  `cubicInOut` flights (`createAtlasSelectionCollapse`) (Bilawal Sidhu,
  @bilawalsidhu, #2270).

- A live CCTV stream starts about three of its typical segment lengths before
  its newest one, read from its playlist, instead of three target durations: a
  source that declares a target far longer than the segments it sends no
  longer plays minutes behind (Sameh Khamis, @samehkhamis, #2268).

- Silence idle GPU/CPU render loops across core moving layers: remove the
  altitude-only model-regime override from aircraft pacing so empty skies under
  33.6 km drop from 30 FPS to idle cadence while active 3D models and Cockpit
  mode stay full speed; cap `rail`, `transit`, `rocket-launches`, `directions`,
  `local-adsb`, and `annotations` continuous holds at 30 FPS and scope
  `rocket-launches` so idle overviews release the loop; coalesce low-rate 3 Hz
  idle timers for flights, military, satellites, and vessels onto one shared
  phase bucket; and stop rescanning the full satellite catalog on inter-pace
  frames while preserving zero-lag timeline scrubbing when paused (Bilawal Sidhu,
  #2266).

- Cut WebGL and mobile memory overhead across startup, 3D Tiles, and layer
  restoration: disable redundant default canvas `antialias` (Cesium already
  renders through its own MSAA framebuffer), set `scene3DOnly: true` on the 3D
  globe viewer and conformance renderer, lower constrained-device Google 3D
  Tiles cache budgets to 160 MiB + 32 MiB overflow while disabling mobile
  `preloadFlightDestinations`, and serialize layer enables (concurrency 1) in
  `LayerStateCoordinator` on constrained devices (bilawalsidhu, #2265).

- Street Traffic moves its markers on the GPU, so a busy city no longer
  stutters while it is on. Its road lines and markers have their own switches,
  with lines off at first, and traffic jams get one steady `JAM` label per
  stretch of road instead of a label per car. Display has a new Low quality
  setting for slower machines (bilawalsidhu, #2262).

- Satellite passes is renamed Imaging passes, and Next satellite pass is
  renamed Next pass of a satellite; their tools, ids and typed names stay.
  Imaging passes shows its run as Next pass of a satellite does, with a row
  per satellite. The card holds the soonest pass that can image the place,
  with Path and Open; the bar runs from hours back to hours ahead with a
  line at the current time; Coming up and Recent list every satellite found,
  20 at a time with Show 20 more, each row led by the satellite's name with
  its time, distance from the track and how many passes it has. A recent
  pass picked says when it imaged the place, and Image opens that day in
  Recent Imagery where it has it. The notes that the list was cut go, as
  does grouping by constellation. The `satellite_passes` tool takes a
  `limit` up to 1,000 (60 by default) and gives each row its sensor's
  `field` (Denis Groshev, @ZloyS).

- Next satellite pass shows every pass over the place in its window, not
  only the first. A card on top counts down to the next pass (or the one
  under way) and gives when it rises, its highest point, when it sets, how
  long it lasts and whether it can be seen, with Path and Open. Below it, a
  bar marks each pass across the window, and the passes are listed by day
  with their time, highest point and countdown; picking one shows it in the
  card and draws its path. A pass already under way when the run starts is
  listed with its true rise, and a long pass counts down in hours and
  minutes. Setup's satellite box starts empty, so picking a category is
  one step; with nothing typed and no category it is still the ISS. The
  `next_satellite_pass` tool returns the list as `passes`
  (the first 24) with its `window` (Denis Groshev, @ZloyS).

- Context has an Areas tab: every shape you drew and every feature of the
  files you imported, in one list grouped by file, with search, sorting and
  show/hide. "+" draws a new area and the upload pictogram imports files.
  An area's page has Zoom, Copy GeoJSON, the workflows that run there and
  the runs made on it. A click on an imported feature on the map opens its
  page and outlines it. Inspect no longer lists drawn shapes and their cards
  have no Pin: they are in Areas, where Remove ticks shapes and files to remove one, several
  or all, asking once first, as Runs does. In Runs, a search finds runs and
  areas, and a run made on an area links to it; Setup's places get a filter
  once there are more than ten (Denis Groshev, @ZloyS).

- Context ▸ Runs is easier to read and use. Each run has a name, its place
  and workflow ("Area 3 · Satellite passes"), which Rename can change and
  which follows its drawn shape's new name, and one line under it: the next
  pass counting down, why it was refused, or when it ran. Remove puts a
  tick box on every run, to remove the ticked ones or all of them after a
  question, as the Areas tab does, and opening a run frames the camera for it (the
  area, the district around cameras, the orbit for passes). A run shows
  Run again on its own row, then Edit, Hide and Remove, with words
  instead of a lone ×, and a passes run shows its next pass on top. Edit
  keeps the results: Back and Cancel return to them, and Update this run
  changes the same run. "Runs on" in every Setup offers "+ New area…": pick
  one of Draw's shapes from a row of its pictograms and its colour, draw
  it, and Setup comes back with it picked. A passes run's next pass is the
  soonest one, whichever satellite it is. The line above Setup's Run button
  is gone. The Runs tab no longer repeats "Runs" over its list, and a run's
  small print (when it ran, its settings, notes that explain the answer and
  Steps) folds into "About this run" at its foot; a note that changes the
  answer, such as old orbit data, stays on top in amber. An open run sits
  straight on the panel, as Inspect's page does, with no frame around it:
  "‹ All runs" and Live on one line, its name with a pencil to rename it.
  Recent Imagery's run labels its sections (Satellites, Days, Compare, On
  the map), shows each day's cloud figure with a bar, and can show the days
  as pictures or as a list, remembered for next time (Denis Groshev,
  @ZloyS).

- Recent Imagery is a workflow: TOOLS ▸ Imagery opens its Setup, where you
  pick the place (this view, the selected site, or a drawn area or line,
  whose box is padded a little on every side), Detail and Max cloud, then
  Run. The run turns the imagery on and shows its days in Context ▸ Runs.
  Edit runs it again with other settings, Remove takes the imagery off the
  map, and opening an earlier run brings back its days and pins. One run
  shows imagery at a time. A place over 1,000 km, or a shape across the
  date line, is refused with the reason. Imagery turned on by a share link,
  a saved session or voice appears as a run too. Context's clear-day row
  and a site's "Recent imagery here" start a run. The readout no longer has
  SELECT BOX, USE VIEW and CLEAR or its own credit lines (the credits stay
  under Data attribution), and its satellite chips wrap onto more lines.
  A 10 m day's card picture over a small place is drawn from the image
  itself, not from the blurry whole-tile preview. In A / B a click on a
  day pins it as A, then B, so changing the satellite filter keeps both.
  Detail Auto now means Sentinel-2 at 10 m and Landsat at 30 m: a 30 m
  Sentinel-2 day shows only when its 10 m day is not listed. A satellite
  pass's Image on a selected site looks at the site's whole outline, not
  a box at its centre (Denis Groshev, @ZloyS).

- Layer names in the layer list start at one position in English too. A colour
  emoji icon no longer pushes its name further right than a one-colour symbol
  does; other languages already had the fixed icon box (Denis Groshev,
  @ZloyS, #2254).

- Mapped Installations no longer covers a country-wide, continental or globe
  view with site callouts: Detection names none at or over 1,000 km, then the
  largest few on screen (3, 6, 10, 16) as the view descends to 75 km, kept
  180 px apart, and every site in view below that. The selected site is always
  named. A badge marker's label (installations, Data Centers, Dams) now stands
  clear of the badge as drawn, selected or not, on whichever side it is placed
  and is kept off neighbouring badges: it takes another side, or is not shown
  when every side crosses one. Where a host's installation labels have an
  altitude band, Detection names no unselected site at or under it. Closing a
  mapped installation's Context card (× or Esc) lets the site go on the map too
  (Bilawal Sidhu, @bilawalsidhu, #2246).

- Data Layers rows show the colours their layers draw on the map: dots at the
  start of the line under a layer's name, on or off, so the dots on the globe
  can be told apart from the panel. Cameras (live video, snapshot, unknown),
  Mapped ALPR Cameras, Mapped Installations (by class), Data Centers, Dams
  and Earthquakes (by depth band) have them; while a row's own controls show
  a colour key, the dots give way to it. A layer names its colours from the
  constants it draws with, in an optional `getMapSwatch()` (Bilawal Sidhu,
  @bilawalsidhu, #2245).

- Entering Orbital View from Google 3D no longer shows an empty or flat-blue
  globe while flat imagery loads. The globe now loads its terrain and imagery
  unseen under the 3D tiles, which stay drawn until it is ready (up to 4 s),
  and every other switch from Google 3D to a globe map does the same
  (Bilawal Sidhu, @bilawalsidhu, #2244).

- Rain radar under Smart Layers is now drawn wherever Smart Layers has it on:
  in full across the Country and Regional views (2,400 km down to 120 km),
  fading only across Metro, where it is merely kept, instead of reading `AUTO`
  and on while drawn at 0 to 4 % above 2,000 km and below 110 km. A layer
  whose first request fails is tried again after 15 s, then 60 s, instead of
  staying away for five minutes, and a layer Smart Layers owns across a
  renderer switch keeps its automatic fade (Bilawal Sidhu, @bilawalsidhu,
  #2243).

- A selected Mapped Installation keeps its whole highlighted footprint and
  outline at every zoom, and its card keeps its title and lines. Selecting a
  site now reads its whole footprint from the site's own map tiles at once,
  so it no longer shows only the part a close view covered, is not cut at
  tile edges, and stays when the view zooms out past the 16-tile cap, where
  the layer loads bundled name points without footprints. A closer view's
  tiles no longer replace it, and it goes at once on deselect, on another
  selection or when the layer is turned off (Bilawal Sidhu, @bilawalsidhu,
  #2242).

- Mapped Installations markers no longer move as you zoom or pan. A base wider
  than a map tile, such as Fort Campbell, had its marker recomputed from
  whichever tile fragments the view held and could move several kilometres
  between zooms. A named installation now stands at its names-pack label point
  at every zoom and from every source (named points, vector tiles, Overpass),
  and an unnamed area keeps the first interior point found for it. A close view
  that does not contain the label point shows the outline without bringing the
  marker into view. A named airfield inside a base (Campbell Army Airfield in
  Fort Campbell) keeps its own marker at close zooms instead of being merged
  into the base, and a wide view draws a base as one point without its
  cantonment, airfields or ranges beside it. Wide-view points no longer swap
  for one another as the view moves: the thinning grid is fixed to the world,
  so zooming in only adds sites and zooming out only removes them. On a cold
  load, polygons that arrive before the names pack are outlined without a
  marker until its point is known, so a marker is never drawn at a provisional
  point and then moved (Bilawal Sidhu, @bilawalsidhu, #2241).

- CCTV plays recorded HLS sources: a media URL may carry a start time
  (`at=<Unix ms>`) and playback starts at the segment recorded then, goes on
  into the next playlist at the end of one, keeps its place through a failed
  or expired segment, and shows stills where nothing was recorded until video
  starts. A source's media URL is asked again whenever the layer publishes, so
  a new URL (or none) takes effect on the map and the docked camera; the layer
  gains `pauseStreams()`/`resumeStreams()` (Sameh Khamis, @samehkhamis, #2240).

- The Auto graphics quality picks Balanced instead of High where High would
  draw more than 4 megapixels on a full-screen canvas, such as a Retina
  laptop. Balanced uses less antialiasing and lower 3D-tile and
  terrain detail, and on screens denser than 1.5 it also draws fewer pixels.
  In our measurement on a 1440 × 900 Retina screen the frame rate rose by
  about 70 %. High stays one click away in the Display panel
  (German Khokhlov, #2239).

- Atlas marker presentation for hosts (`layerPresentation`) on shared eye-height
  tiers: rimless glow dots above 25 km, heads on fine fading stems that grow
  as the view descends through the metro tier, and dark circular street badges
  with 1.7 px rims flat on their ground points below 2.5 km (and for the
  selected or active item at any height), for CCTV glow mode (`cctv.atlas`), ALPR
  (`alpr.atlas`, with rose city dots, accent wedges and
  `ambientDetection: false`), installations (`installations.atlas`) and
  datacenters and dams (`atlasTiers`); finer `gossamer` infrastructure stems
  that keep the static line batch.
  Axis-rotated icons now lean by their projected vertical, perspective
  included, as the stub renderer and canvas overlays do, and always draw on
  the GPU icon set; the query port's `project` takes an optional `out`. Only the
  rimless luminous glow head (shared across CCTV, ALPR, installations,
  datacenters and dams) stands on a stem and turns with it, so a badge's glyph
  is upright in every view; stems remain upright across oblique views
  (shortening only near nadir), selected infrastructure badges anchor flat on
  the ground site with their stem hidden, and ALPR badges draw a crisp
  license-plate glyph in their own accent.
  Tiers follow the view while it moves (the camera's `changed` event), not only
  when it settles, and so does the ALPR close-in overlay, so a camera's
  direction wedge draws on arrival and through an orbit. Street-tier badge
  handoffs ease smoothly (~200 ms scale and alpha ramp on both zoom-in and
  zoom-out) anchored on the ground point, with zero steady-frame allocations
  once settled. Mapped Installations now expose `selectById` for Context
  selection, preserve viewport marker clamping during subject anchor updates,
  offset unselected oblique labels cleanly above the stemmed orb, and highlight
  selected footprints with an amber fill and warm-white perimeter alongside the
  ground-anchored focus badge and target brackets. A selected CCTV camera shows
  one title, clear of its video plane and badge in every view. Stemmed sprites
  turn about their ground point, are picked only where drawn, need WebGL 2
  (WebGL 1 keeps the classic markers), and write nothing on a steady pan.
  Glow-mode CCTV renders luminous cyan-blue radial-glow orbs with white inner
  pips for video and unverified feeds (coral-amber for stills). Open Core's
  default markers are unchanged (bilawalsidhu, #2237).

- Keep the Context tracking radius ring and the 250 km awareness range ring
  frame-locked to selected civil and military aircraft on every rendered frame
  during timeline scrubbing and playback, reusing ring vertices in place via
  `getTrackedDrawnPosition` and `upsert` with zero lag and zero held-frame
  writes (bilawalsidhu, #2236).

- Keep static and ambient world-overlay labels (Data Centers, Dams,
  Earthquakes, Military Installations, Submarine Cables, FIRMS/Wildfires,
  Perimeters, Air Quality, Ghost Maps, Shipwrecks, Drone Airspace, Directions,
  News, OSM Places, Wildlife Sightings, Bikeshare, Radio, Transit, and CCTV
  cards) at pure subpixel precision during camera pan and drag instead of
  integer-snapping their placement rects and leader offsets, eliminating pan
  wobble with zero stop-frame jump (Bilawal Sidhu, @bilawalsidhu, #2235).

- AIS search-and-rescue aircraft and helicopters with non-standard MMSIs (such
  as `SAR 31937`) or an AIS Message 9 report (with or without altitude) and no
  numeric ship-type code are now classified as `aircraft` rather than vessels,
  suppressing 3D ship models, lifting over land, rendering the helicopter or
  turboprop glyph across the map and context UI, and excluding them from vessel
  counts while keeping aircraft-handling ships (`Aircraft Carrier`, `Helicopter
  Carrier`, `Anti-Aircraft Warship`, `Helicopter Support Vessel`) as vessels
  (#2234).

- Mapped Installations now falls back to OpenStreetMap vector tiles when
  `/api/military-installations` hits a transient Overpass failure (`429`, `502`,
  `503`, `504`, `rate_limited`, `timeout`, `query_failed`, or a transient
  network error) instead of leaving fresh viewports empty. Permanent capability
  misses still switch to tiles for the session, while transient failures recover
  to live Overpass on the next healthy request and surface the original error
  metadata if tile fallback also fails (Bilawal Sidhu, @bilawalsidhu, #2233).

- Satellites files the classified satellites amateur observers track under a
  CLASSIFIED chip of their own, on by default, instead of IMAGING: they are
  shown, hidden and counted together whatever their mission (reconnaissance,
  signals intelligence, early warning, data relay), and the satellite tools
  take `classified` as a category. Share links made before keep showing them
  wherever they show imaging (Sameh Khamis, @samehkhamis, #2230).

- Ground submarine cable landing stations and their selected `LANDING POINT`
  cards onto real terrain asynchronously at close range (`< 50 km`, capped at 32
  visible stations, keeping initial whole-globe load free of terrain reads), and
  render coastal landing stations as zoom-revealed glowing nodes that stay hidden
  past 2,000 km orbit and fade in on coastal approach (bilawalsidhu, #2229).

- Data Library: the PNOA Máxima Actualidad entry now notes that 2025 city
  cores in Andalusia, Murcia and Extremadura (Seville, Córdoba, Cádiz and
  others) are served as true orthophotos with no building lean
  ([IGN](https://pnoa.ign.es/web/portal/pnoa-imagen/ortoimagenes_verdaderas)),
  and that the rest of the mosaic is standard PNOA (Said Turksever,
  @asturksever, #2228).

- An airborne aircraft placed on its own fixes away from live stands each fix
  at the geoid where it is, as its trail does, so a contact covering a lot of
  ground no longer flies above or below its trail (#2227).

- A Flights contact drawn with its own model shows that model, its
  animation looping, in its card's 3D preview, not its type's fleet model
  (#2225).
- A simulated contact's card always shows SIM TRACK under its subtitle, and
  typed search finds it by its callsign; counts and analyst answers still
  leave it out (#2225).

- A simulated contact's fixes are taken as reported, never held back as a
  position jump or put in quadrant doubt, and its tracked trail never
  breaks for speed: a contact faster than any aircraft now draws its trail,
  and its head joins the last point at any distance. Every other break rule
  still applies (#2223).

- Satellites draws classified satellites CelesTrak leaves out (KH-11/USA,
  NROL, NOSS, Mentor and others) from Mike McCants' element sets kept from
  SeeSat-L amateur observations. The server alone fetches them, at most twice
  a day, through `/api/satellites/classified`; each card names "Amateur
  Optical Tracking (SeeSat-L)" as its source, and the satellite tools find
  them by name (Sameh Khamis, @samehkhamis, #2219).

- A Flights contact can bring its own model, animation and view sprites,
  drawn in its own colours: `createApplicationCatalog({ contactModels })`
  takes models by key, and a record whose `model` names one is drawn with
  it, its glTF animation looping and its views stepping their frames while
  it moves. A Cesium icon set draws views from up to two sheets, one may be
  in colour, and a view's fallback may stay upright (#2216).
- Simulated contacts (`simulated: true`) are drawn and followable, their
  card says "Track: Simulated", and they are left out of counts and answers
  unless asked for with `includeSimulated` (#2216).
- A simulated contact a snapshot leaves out is removed at once, with no
  missed-poll grace or tracked hold (#2216).
- A Flights record may carry its own `registration`, `operator`, `origin`
  and `destination`, shown when the layer's lookups give none; a lookup's
  answer wins. The flights analyst record lists `registration` (#2216).

- USGS geologic maps come to the Data Library: National Geologic Map units
  as a view-bounded layer shown below 15 km, and the NGMDB MapView scans at
  1:500,000 and 1:24,000 as draped tiles (Casey Clayton, @aishotthesheriff,
  #2215).

- Render the top-center Copy share link button (`#share-btn`) with the Material
  Symbols `link` glyph via `UiIcon` instead of a legacy emoji span, and add
  `link` to `index.html`'s `icon_names` subset so the button matches its sibling
  HUD actions instead of rendering blank (bilawalsidhu, #2214).

- TOOLS is in three sections, as Data Layers is: Vectors (Import, Draw and
  Directions), Imagery (Recent Imagery, moved from Data Layers ▸ Cameras) and
  Workflows. A workflow is a row like Draw's: pressing it opens its Setup in
  Context ▸ Runs, with Run kept in view at the foot. A finished drawn area or
  line opens its card in Context with its area, perimeter or length, points,
  centre and extent, and the workflows that can run on it; Draw's Details
  button opens it again. The new Satellite passes workflow lists the
  low-orbit satellites of a category (imaging by default) or name that can
  image the place, coming up and in the last hours: each row says whether the
  place is in its swath, in its pointing reach within the angles its operator
  usually uses (with the off-nadir angle), or only at the edge of reach,
  counts down to the pass, and has Path, which draws its ground track on the
  map. A constellation's passes sit together under its name, folded to the
  first. The sensor data adds MetOp, FengYun-3, StriX, QPS-SAR, PAZ,
  RADARSAT-2, SAOCOM, Gaofen-6, -7 and -14 and four geostationary imagers. A
  recent daylight pass of Sentinel-2, Landsat 8/9 or NOAA-21 has Image, which
  opens Recent Imagery on that satellite's day. Recent Imagery names each
  day's satellites and filters its days by satellite. Draw adds Rectangle
  (drag or two clicks) and Freehand (draw with the button held down), and
  leaves clearing the board to the map's marks chip (Denis Groshev, @ZloyS,
  #2212).

- Context's Recent Imagery row now also offers Sentinel-2 10 m days for a
  view within 200 km, so it names the day Recent Imagery opens on, and it
  stays while only the 10 m source is on (Denis Groshev, @ZloyS, #2211).

- Answer Context questions from the Omnibar. Count nearby records for one or
  two layers, each with its own status, open a place's camera list, filter
  high-confidence fire detections by fire power, open the Iran–Hormuz news from
  a Strait of Hormuz question, and answer when the selected report was
  published and which reports share its event. News cards show their
  publication time in UTC (manjunath22466, #2210).

- Suppress docked ISS and Tiangong companion dots at all camera altitudes so
  co-orbiting vehicles never flicker over the station marker at globe range.
  Hydrate the 3D orbital sensor cone on cold satellite share links without
  opening a collapsed Context panel, and stop transient or partial CelesTrak
  refreshes from flashing `LOAD FAILED`. Add extensible `extraGroups` satellite
  catalog support with `satcat: false` handling, canonical constellation/country/
  orbit metadata, selection-triggered GNSS sibling highlighting (GPS, Galileo,
  GLONASS, BeiDou), and bounded round-robin SGP4 budgets for expanded catalogs
  (Bilawal Sidhu, @bilawalsidhu, #2206).

- Add a 3-state single-click north-lock compass (`#north-up-view`) backed by
  the `northLock` renderer capability (`controls.northLocked`). Explore mode
  starts unlocked by default and persists the user's lock preference; clicking
  when rotated eases smoothly to North (`350ms`) while staying unlocked,
  clicking when already north-up locks North, and clicking when locked unlocks.
  Adds `Shift+N` to toggle north-lock (keeping `N`, voice, and omnibar
  "North up" strictly one-shot), a subtle `600ms` compass pulse when rotation
  is blocked while locked, and automatic yields during Follow, Cockpit/Orbital
  View, Scene playback, polar crossings, and share links carrying an explicit
  non-zero heading (bilawalsidhu, #2205).
- Make Reset to Full Globe View (`#reset-globe-view`) consistently camera-only
  across AIS vessels, civil/military aircraft, satellites, and rocket launches:
  exits Cockpit/Follow/orbit and returns to full globe view while preserving the
  selected entity, its Context card, and its selection-owned visuals (trails,
  orbit path, radius ring, sensor cone) until explicitly cleared, while
  continuing to dispatch `gev:globe-reset` on completed full reset
  (bilawalsidhu, #2205).

- Harmonize data-layer spatial hierarchy, markers, and HUD callouts across
  Datacenters, Dams, Mapped Military Installations, Earthquakes, and CCTV. Add a
  shared log-distance stem attenuation curve (`spatialHierarchy.js`) that stays
  strictly world-vertical (with Y-only vertical badge stagger on collision),
  globe-dot breadth decoupling above 1,500 km for Datacenters and Dams, unified
  dark-glass circular tactical badges with `imageLod` transitions across
  facilities and military installations (plus regional-only installation label
  gating), pure WebGL luminous CCTV glow dots with 4-band altitude thinning,
  hover cluster summaries, and Data Layers `VIDEO`/`STILL`/`UNKNOWN` filter
  pills, plus translucent smoked-glass callouts and z4 ambient-label dimming
  under live aircraft contacts (Bilawal Sidhu, #2204).

- Support multi-value OR/NOR string filters (up to 16 values) in Spotlight,
  Analyst, voice actions, and v2 share links, add polar/antimeridian-safe bbox
  area framing for continents and maritime basins, bridge aircraft `typeCode`
  across `flights` and `military`, and classify WorldView Legion and Tanager
  as imaging satellites (bilawalsidhu, #2203).

- Add cartographic base-plane draw-order slots (`CARTOGRAPHIC_BORDER_DRAW_ORDER`,
  `CARTOGRAPHIC_LABEL_DRAW_ORDER`) below `TRAIL_DRAW_ORDER`, batched static
  `clampTo: 'overlay'` polyline runs in Cesium `draw.js`, render-only
  `Pass.VOXELS` base sorting in `setBlend.js`, per-feature decimal precision in
  `landPolygons()`, and lazy Natural Earth pack loaders on
  `createApplicationScene` (bilawal, #2202).

- Added `inspectScreenPoint` to `@gods-eye-view/core/input`, exposing
  side-effect-free screen-point inspection (overlay cards, trail pass-through,
  pick ownership, wider-window hits, and depth-aware ground coordinates) through
  the dispatcher's shared `ClickEvent` path for host interactions such as
  desktop context menus (`HAL-1602`).

- Eliminate ALPR camera frame-rate lag and add zoom-tiered rendering: frustum-cull and distance-gate close-in Cesium depth sampling to stationary views within 2.5 km while trusting cached ground floors (Mapterhorn / Re:Earth Terrain) at city and district scales, honor active Overpass backoff cooldowns on camera settle, preserve checked surface heights across canvas-to-native handoffs, promote native ALPR markers to GPU-instanced micro-dots transitioning into full camera badges, boost daytime directional bearing-wedge visibility through 4 km slant range, and improve ALPR cluster-count badge contrast while excluding overlapping ALPR directional labels (bilawalsidhu, #2200).

- A low aircraft selected from far away no longer starts under the ground for
  a few seconds: the ground under it is asked for the moment it is selected,
  not when the next poll comes in, and an aircraft a host places stays over
  the ground last known under it while the ground under it now is being read
  (Sameh Khamis, @samehkhamis, #2198).

- A selected aircraft that loses signal while flying circuits keeps its whole
  path: where a host places it past its newest report, the path was cut back
  to an earlier lap passing under it and joined to the aircraft by one
  straight line, and selecting it again drew a different path
  (Sameh Khamis, @samehkhamis, #2196).

- Recent Imagery judges a Sentinel-2 day by the cloud over the box itself,
  read from the scene's cloud mask, instead of the whole tile's figure; an
  HLS S30 day of the same overpass takes the same figure. START HERE, the Max
  cloud filter, the look-back for a clear day and voice search use it, and
  the day's card reads "31% cloud here" (Denis Groshev, @ZloyS).

- UTILITIES is now TOOLS, with a Workflows section: Live cameras here lists
  the cameras around a place, and Next satellite pass finds the next pass over
  it of a satellite by name (the ISS by default), or the first to rise of a
  name several share (Sentinel-2), a constellation or a Satellites layer
  category. Each runs on the selected item, the
  newest drawn pin or shape, or the view, and Setup changes its options. Every
  run is kept in a new Runs tab in Context, with its place, summary, notes and
  what it found, Fly to and Open on each item, and its map marks, which stay
  out of the person's own annotations. The omnibar and voice start one at a
  place: `live cameras in Austin`, `next satellite pass over Kyiv`,
  `satellite pass here`. OSM Places no longer has a row there: only the
  voice search draws on it (Denis Groshev, @ZloyS, #2194).

- Voice and typed chat can ask about and spotlight the same six layers:
  flights, military flights, ships, satellites, earthquakes and active fires.
  Both answer with result cards that name each match, such as `M4.6` or
  `214 MW fire`, and turning off all layers also clears the Spotlight
  (bilawalsidhu, #2193).

- An aircraft landing or flying low is no longer drawn under the ground where a
  host places it from its reported altitudes: a barometric altitude near a
  runway can read tens of metres under the field, and the aircraft vanished
  until it climbed. It is now kept just over the ground, as a coasting aircraft
  already was (Sameh Khamis, @samehkhamis, #2192).

- Exiting Cockpit / Orbital View after stepping to another satellite now
  advances the open Context card and swath cone to the tracked spacecraft
  without reopening a closed panel. Satellite Spotlight now enforces
  isolate/exclude dot hiding across rendering, tracking, overlays, and live
  regional boundary crossings, and matches multi-group satellite records
  (Bilawal Sidhu, @bilawalsidhu, #2191).

- Import ESRI Shapefiles. UTILITIES ▸ Import now reads a zipped Shapefile, a
  `.shp` picked or dropped with its `.dbf`, `.prj` and `.cpg`, or a lone
  `.shp`. Each shape takes its name from the `.dbf`, else its layer and number
  (`roads 3`), as unnamed GeoJSON, KML and GPX features now do. Projected
  coordinates are converted to longitude and latitude from the `.prj`, and
  the Import line and the file's group in Areas name the system they came
  from; projected coordinates without a `.prj` are refused (Meet-1010, #2189).

- When the last 30 days hold no clear day over a Recent Imagery box, the
  layer looks back to 90 days and lists up to three clear older days; START
  HERE takes the newest. The panel, and the card of a site opened with
  `Recent imagery here`, say how old that day is, or that no clear day was
  found and how cloudy the day shown is. A shared link that pins a day older
  than 30 days searches that day and keeps the pin when it is found (Denis
  Groshev, @ZloyS, #2186).

- Drawn shapes keep their measurement: a drawn area's map label carries its
  size (`Depot — 26.8 ha`), and each row in TOOLS ▸ Draw shows a line's
  length or an area's size and perimeter in the page language; lengths under
  100 m read in whole metres. The Intel HUD gets a `CURSOR` line with the
  ground point under the mouse, and P copies that point as `lat, lon`, with
  the HUD shown or hidden (Denis Groshev, @ZloyS, #2185).

- Voice, AI chat, and satellite spotlight polish: voice and typed-chat map
  actions enforce a 40s per-action timeout and propagate abort signals through
  camera arrival and area-outline waits so a hung tool never stalls the composer;
  typed chat automatically minimizes to its compact strip once per turn after
  view-changing map actions so framed destinations stay unobstructed; and
  satellite catalog loads and unloads immediately re-sync active Semantic
  Spotlight styling and match counts when dense constellation data arrives
  (Bilawal Sidhu, @bilawalsidhu, #2182).

- Visual style, satellite, Orbital View, and HUD polish: CRT adds an RGB
  phosphor grille and steady analog RF noise (`Pixelation` 1.8, `Distortion`
  0.12, `Instability` 0.64); Noir uses organic silver-halide grain (`Grain`
  0.42, range up to `2.0`); FLIR adds rising heat shimmer; and NVG and FLIR share
  a wider, softer circular tube with matched overlay clipping and picking. The
  Display panel is flattened into two columns with inline style sliders.
  Followed satellites keep their swath cone locked per frame with solid amber
  rays over a finer-dashed ground footprint, show a 2:1 Natural Earth world
  ground track in the Context card, restore dot visibility when zooming out from
  close-up sprites, and block stray map clicks while in cockpit or Orbital View.
  Tracked aircraft use a thinner dashed ring, Orbital View AR labels stay clear
  of the HUD chrome, focus dimming reaches more layers cleanly, and HUD panels
  adopt the dark glass styling (Bilawal Sidhu, @bilawalsidhu, #2180).

- A share link keeps the active Spotlight: its layers, mode, filter, area and
  label. Links without one are written as before, and a link whose Spotlight
  cannot be read is refused rather than opened without it (bilawalsidhu,
  #2175).

- The card of a Mapped Installation with a footprint, a fire perimeter, a
  data centre or a dam drawn as an area, or a prohibited or restricted
  airspace area offers `Recent imagery here`. It turns Recent Imagery on over
  the whole outline, 7.5% wider each side and at least 1 km across, and flies
  the camera straight down over it, framed from the ground under the site. A
  site larger than the 1,000 km limit shows its centre and the card says so; a
  fire's button gives the date its perimeter was mapped (Denis Groshev,
  @ZloyS, #2173).

- Recent Imagery shows a 10 m Sentinel-2 day only once its box is large
  enough on screen to see, instead of reading a full tile for a speck further
  out (Denis Groshev, @ZloyS, #2172).

- The welcome is one screen instead of three steps, with three short tips and
  a single button, and the tagline is now "Your window to the world"
  (bilawalsidhu, #2171).

- Recent Imagery has a Max cloud slider under DETAIL (Any · 50 · 20 · 10%).
  Days whose cloudiest scene is over the limit leave the list, and START HERE
  picks only from the days that remain; a count shows how many are hidden.
  Pinned days stay, and the 250 m overview, which has no cloud figure, is
  always listed. Share links keep the limit (Denis Groshev, @ZloyS, #2170).

- On phones, the side panels no longer lay themselves out again on every frame,
  so an idle page stays idle (Denis Groshev, @ZloyS, #2169).

- The Tactical HUD's top-left readout shows only real values: the nearest city
  or sea, then the followed contact, the camera's turn or the layers loaded
  with the age of their data, and the width and height of the view. The
  invented mission codes, band and resolution figures are gone, and it no
  longer asks OpenAI for a summary (bilawalsidhu, #2167).

- Recent Imagery keeps the detail of bright ground at 10 m. Sentinel-2's
  true-colour image turns white at 25% reflectance, so deserts, snow and salt
  flats came out flat white or pale yellow. When a scene's preview shows at
  least 10 points more clipped ground than its cloud cover, that day is drawn
  from the red, green and blue reflectance bands: darker ground looks as
  before, and highlights roll off towards white instead of clipping. Other
  days are drawn as before; checking a day costs one small preview image per
  scene. A bright day downloads about 2.5 to 3 times the bytes. Export uses
  the same rendering (Denis Groshev, @ZloyS, #2165).

- Transit reads the server's feed catalog, as Rail does, and polls a feed the catalog lists that the app does not register, credited from the catalog; registered feeds are unchanged. Transit and Rail draw a vehicle a server placed from its timetable (`positionSource: 'schedule'`, `TRANSIT_POSITION_SOURCES`) dimmed inside a hollow ring, never as a view or model, and its card reads "Timetable position" where the report age goes. The bundled proxies serve neither, so nothing changes with them (Sameh Khamis, #2159).

- Scrubbing the timeline a long way no longer makes vessels, flights and military flights vanish until the new time loads: each is held at its nearest known position, then moves to where it was once that time has loaded (Sameh Khamis, #2158).

- The vessel layer's visibility pass is cheaper. It looks up each vessel's class once per pass instead of about six times, and projects its points to the screen in one batch with the camera read once, which also speeds up flight and satellite thinning. Nothing drawn changes (Sameh Khamis, #2157).

- The sun on a card close-up map's light/dark button sits in the middle of
  the button again in a browser whose extension injects jQuery UI's
  stylesheet (Sameh Khamis, #2155).

- The orbital look-ahead no longer pre-loads tiles from the public
  OpenStreetMap tile server, whose usage policy forbids fetching tiles ahead
  of the view beyond a browser's short look-ahead (gekh, #2153).

- After a far globe jump, keyless Esri imagery at the landing loads sooner:
  tiles the camera flew past no longer queue in the browser ahead of the
  landing's. Tiles a layer fetches through `fetchTile` now wait for a free
  slot in Cesium's request scheduler like other map tiles, at most 18 at a
  time per server (gekh, #2152).

- Google 3D no longer grows the page's memory with every place visited.
  Cesium kept every tile of every nested tileset it had loaded for good, so
  a long session held hundreds of thousands of empty tiles (about 1 GB on a
  desktop). Nested tilesets with nothing drawn, loading or recently used
  under them are now unloaded between frames, a few milliseconds at a time,
  and load again when the view returns (Sameh Khamis, #2149).

- A host application can now hold YouTube, Facebook, X and Google Street View
  until the viewer allows them. With a policy given to `configureExternalMedia`,
  each embed shows a cookie notice with Load and Always allow, and nothing is
  fetched from the provider before that. In embed mode, where the Data Layers
  row is hidden, Google Street View's notice shows over the globe. Without a
  policy everything loads as before (German Khokhlov, #2148).

- Moving the time on the timeline back draws its first frame a little
  sooner again: each moved icon's look is compared once, and vessels' and
  flights' icons share their look values, so the compare is quick
  (Sameh Khamis, #2145).

- Add GUGiK’s high-resolution Polish orthophoto (10 cm or finer) to the Data
  Library as `pl-ortofotomapa-hd`. Enable it after `pl-ortofotomapa` to see
  the standard imagery through gaps in HD coverage. The WMS supplies the
  transparency mask, preserving bright features (ynleborg, #2139).

- Show earthquakes with unknown depths in grey across the disc, magnitude
  label, detail card and contours (ariannamethod, #2137).

- Context opens by default. With nothing picked, Inspect shows worldwide
  count tiles that keep each layer's last loaded count for a week, and reads
  the wind, and a keyless CAMS air-quality estimate where no station is
  near, at the map centre. Weather and Recent Imagery show in Inspect, and
  weather settings sit on their Data Layers rows. Space Missions,
  earthquakes, active fires and fire perimeters get fuller cards, and at
  globe view Street Level and Mapped ALPR mark the cities they cover. Vessel
  photos skip Wikidata matches that belong to a former MMSI holder
  (manjunath22466, #2132).

- Context shows a Recent Imagery row when the view has a clear satellite day,
  for example `Recent imagery · clear 30 m on Dec 1`. It appears at region
  framing and closer while Recent Imagery is off and its 30 m source is on,
  after one catalogue check per settled view. It says nothing where there is
  no clear day. Tapping it, or pressing Enter on it, turns Recent Imagery on
  with its box on the view. Opening Context or zooming never turns the layer
  on (Denis Groshev, @ZloyS, #2129).

- Recent Imagery lists Sentinel-2 L2A days at 10 m for boxes up to 200 km a
  side, from Element 84's Earth Search. The browser reads the scenes'
  Cloud-Optimised GeoTIFFs to drape a day and to EXPORT it at native 10 m up to
  about 4,000 px a side, with the Copernicus credit below the image. The imagery tool
  names the newest 10 m day, and voice can ask for Sentinel-2 alone. A DETAIL
  switch (10 m · 30 m · 250 m) replaces the source chips. Until you pick a
  level it lists 10 m and 30 m days and, for a box up to 200 km, starts with
  the newest clear 10 m day. A host's recent-imagery source now provides
  `search`, which lists every source's days. `createRecentImagerySource()` no
  longer returns `searchHls` (Denis Groshev, @ZloyS, #2128).

- Visual and Authoring keep their header in place while the settings below it
  scroll. Panels stand on darker glass, and small labels, search hints and OFF
  switches are easier to read over bright imagery. On phones, Language results
  stay above the keyboard and tabs, and neighbouring touch targets no longer
  overlap. The Stories button and its card keep clear of Chat, search results
  and open dialogs. A question such as Remove or Run anyway focuses Cancel and
  answers to Escape. High-contrast and reduced-motion settings are followed, an
  icon whose font is blocked shows a dot instead of its name, and
  `npm run dev` loads every language (Mazeyar Moeini Feizabadi, #2127).

- The welcome, Keys, Data Library and data attribution dialogs share the
  same close button with a 44-pixel touch target. On a phone the Keys dialog
  takes the width of the screen and its list scrolls while Save and the
  status message stay visible; on a very short screen the whole dialog
  scrolls (Mazeyar Moeini Feizabadi, #2123).

- Spotlight can now isolate or exclude as well as highlight: show only the
  aircraft, ships or earthquakes that match, or hide just those, leaving other
  layers as they are. It filters by area, by aircraft class or operator, by
  ship category or flag, and by magnitude, and search, voice and chat all use
  the same filter (bilawalsidhu, #2119).

- Unify 3D map annotation visuals, selection, and lifecycle across manual Draw,
  search outlines, and voice annotations: consolidate the five annotation hues
  into one optical palette with dark 2-pass casings and calm translucent fills,
  align callout pills with the tactical detection label family across Normal,
  FLIR/Thermal, Night-Vision, Retro, and Noir themes with zero-allocation
  detection-label collision avoidance, make draped world geometry unpickable so
  entities and open ground inside polygons remain clickable, add pill
  click-to-select and click-away deselect without moving the camera, guard
  orbital ground-height framing against sub-crustal chord depths, deduplicate
  manual route distance labels, and add a zero-chrome annotation status pill
  offering one-click Keep and instant Clear with a five-second Undo (#2117).

- Every interface colour now comes from one palette of 40 named colours,
  down from about 380 slightly different shades, so the accent, a
  background or the warning colour changes in one place (Mazeyar Moeini
  Feizabadi, #2110).

- On a touch screen, buttons, chips, toggles and dropdowns are easier to tap:
  each answers over about 32 px without looking bigger, and no longer takes a
  tap meant for the one beside it. The phone's Layers list no longer runs
  under Tools and Authoring, and the data attribution panel fits a phone's
  screen. The GEV Stories pop-up gives way to an open dialog, no longer
  covers the clock, and shows in Arabic and Hebrew, where it was off screen
  (Mazeyar Moeini Feizabadi, #2106).

- The Cockpit's look panel is called Visual, like the main one, and picks a
  look with the same six tiles (keys 1–6 work there too). Every keyboard
  hint, from ⌘K to Esc on Exit Cockpit, is shown in the same small key box
  (Mazeyar Moeini Feizabadi, #2103).

- Every side panel has the same header: one height, one button size and
  the same order. The "−" on any panel closes it like its rail icon, the
  placement button's icon turns when panels sit over the rail, and every
  close button looks the same (Mazeyar Moeini Feizabadi, #2100).

- Mapped Installations show each site's OpenStreetMap name in the interface
  language where detailed OpenStreetMap queries are available: the name in
  that language, else the mapped name when it is written in the interface
  language's script, else the English name, else the name as mapped. Map
  labels, Cockpit, Contacts and the Context card use it, and switching
  language relabels loaded sites without a refetch. The Context card adds an
  Original name row when the mapped name differs. Voice and analyst answers
  use the English name when one is mapped (Denis Groshev, @ZloyS, #2099).

- Recent Imagery: the omnibar finds the layer by "satellite images",
  "Sentinel", "Sentinel-2", "Landsat", "Landsat 8/9", "HLS" and "recent
  imagery" or "recent satellite imagery" (also with "latest" or "new"), and
  turns it on without switching the map. A mission number or "hub" after
  these names stays with the name, so "show landsat 8 kyiv" goes to Kyiv.
  "Satellite imagery" and "esri" alone still switch the map to Esri, and
  "esri imagery" now does too instead of searching for a place. Before a
  trailing "here", "now" or "live", the other words are tried as one layer
  first, so "show rain radar here" turns on Rain radar. The layer's guided
  walk now ends in Context: the Imagery list, USE VIEW, then a day. When a
  search finds no day it says why and asks to move or zoom the map first.
  Every walk's title names its topic instead of "Guide · Guide" (Denis Groshev,
  @ZloyS, #2098).

- Buttons say what they are: a view's main action is filled cyan (one per
  view), a selected option or a state such as Following is a cyan outline,
  and what is on is the ON / OFF button or a switch. On a card, Enter Cockpit
  or Bridge View no longer looks like Following (Mazeyar Moeini Feizabadi,
  #2097).

- The globe no longer stops drawing when an imagery layer loads over Google 3D
  tiles. A layer stays off the 3D tiles until it has loaded; one that fails to
  load never goes on them. The Active Fires heatmap is now ready at once,
  without a loading step (Denis Groshev, @ZloyS, #2095).

- On/off controls follow one rule. Anything you see or hear (layers, Visual,
  Areas, the cockpit, rail cards) is the same ON / OFF button; a setting that
  changes how the app behaves (Smart layers, Hop between cameras, automatic
  page cycling, Draw, workflow options, AMP) is the same sliding switch. Off
  looks pressable and no longer like a disabled button, and a feed's health
  (stale, partial, unavailable) is a coloured word under the layer's name
  instead of replacing ON (Mazeyar Moeini Feizabadi, #2094).

- Search boxes, dropdowns and checkboxes look the same everywhere: one
  height, corner and font, a drawn dropdown arrow instead of the browser's,
  one checkbox, and one key-cap style for shortcut hints. Every search box
  has a clear button, and Escape empties it before it closes anything. The
  Stories filter's options are the same chips as its topics (Mazeyar Moeini
  Feizabadi, #2091).

- Every icon in the interface is a line icon from one set instead of a mix of
  colour emoji, text symbols and line icons, so the layer list, Share button
  and Visual panel look the same on every device. In Data Layers a layer's
  icon is white while it is off and takes its ON button's colour while it is
  on, and Context uses the same icon for each layer (Mazeyar Moeini
  Feizabadi, #2083).

- Buttons in Data Layers, Visual, Tools and Authoring take four named
  sizes (20, 24, 32 and 40 pixels) and two corner styles instead of fifteen
  heights and ten corners, and none of them falls back to the browser's
  Arial any more (Mazeyar Moeini Feizabadi, #2081).

- Chips and tags share one look: small squared labels in spaced mono capitals,
  three sizes (16, 20 and 24 px), and one selected look, a cyan outline with
  a tint. They were drawn six ways, in nine heights, partly in the browser's
  default Arial, and Radio's chosen category was filled. The capitals are
  styling: the text itself is in sentence case in every language
  (Mazeyar Moeini Feizabadi, #2078).

- Data Library, the keys dialog, the data attribution list and the first-run
  welcome share one header, border, close button and footer. Their close
  buttons were 30, 23 and 11 pixels wide, and the welcome had none, only a
  "SKIP · ESC" line. All four now have the same close button with a
  44-pixel touch target (Mazeyar Moeini Feizabadi, #2076).

- Recent Imagery: turning the layer on no longer lists the days of a place
  you left: a remembered area that is off screen gives way to the current
  view, or to the size notice when the view is wider than 1,000 km. An area
  from a share link that turns the layer on is kept. USE VIEW over the whole
  globe now gives the size notice instead of "Imagery stops at ±85.05°
  latitude" (Denis Groshev, @ZloyS, #2072).

- Transit gets category chips (Bus, Tram, Metro, Rail, Ferry, Cable, Other)
  with live counts; a hidden category leaves the map, labels, counts and
  analyst records, and share links keep the chips. Trains and transit
  vehicles can be followed as vessels are: click the selected one again, or
  press its card's Follow. A train sent without a category is drawn as a
  train, not a bus. Rail shows railway only: trams, light rail, streetcars and
  metro move to Transit, which adds SEPTA's trolleys and Norristown line, the
  Seattle Streetcar, Cincinnati's Connector, Charlotte's LYNX, Waterloo's ION
  and the Manyōsen and Toyama trams, with positions only (no route lines,
  stops or delays). Each train is drawn by one layer: Transit leaves the
  trains Rail draws (MBTA, RTD, CapMetro, Adelaide, Helsinki, Brisbane and Vy,
  Go-Ahead, Flytoget and SJ Nord in Norway) to Rail. Share links that hide
  Rail's old Urban category still open (Denis Groshev, @ZloyS, #2068).

- Follow the selected aircraft, satellite or vessel with a second click at any
  speed, even while the first click's centring slides it away; a double-click
  still enters the Cockpit. The tracked box over the map opens the item's card
  and highlights its buttons, and a landed aircraft's altitude reads "On the
  ground" (Denis Groshev, @ZloyS, #2067).

- Air quality fixes. The Weather card's index and pollutant tiles have their
  own styles again, two to a row, instead of plain white buttons. A view that
  fails is first asked again after 5 seconds, backing off to a minute and
  never before the time the server gives, where it used to wait for the next
  minute's update; a refresh no longer cancels the same view's request in
  flight. STALE now shows only when the newest hourly mean ended more than
  three and a half hours ago, as hourly means arrive up to two hours late. A station that
  measures PM2.5 or PM10 but has no usable particle value is shown unrated
  instead of "Good" or "Moderate" on its gases alone (a Delhi station read 25
  "Good" on NO2 where its PM2.5 gives 168); gases reading above 100 still rate
  it. India CPCB's NO2, SO2 and CO, which OpenAQ labels ppb, are read in their
  real units (µg/m³, and mg/m³ for CO): CO read about 1,000 times too low, NO2
  and SO2 1.9 and 2.6 times too high (Denis Groshev, @ZloyS, #2023).

- Bridge view fixes and a nautical chart under the bridge radar. Exiting a
  vessel's bridge returns to the ship's follow view at its usual range instead
  of leaving the camera inside the hull. The decorative window frame and its
  BRIDGE WINDOW label are gone. The radar draws a heading-up chart under its
  rings and echoes: water and land from OpenFreeMap, plus OpenSeaMap sea marks
  and the loaded submarine cables while those layers are on. A CHART button
  (on) turns it off; a NAMES button (off) names the nearest contacts that fit,
  and an echo shows its name on hover. The chart's sources are credited under
  the radar. Nothing is fetched until a bridge opens, and the tiles are freed
  when it closes (Denis Groshev, @ZloyS, #2022).

- The fleet model set has three rockets: Starship V3's full stack
  (`starship`, 124.4 m), its Super Heavy booster (`super_heavy`, 72.3 m)
  and its upper stage (`starship_ship`, 52.1 m), life size from their
  published dimensions, in the fleet frame (nose toward −X), built by
  `scripts/build-starship-models.py`. No Core layer draws them; they load
  with the set, 290 KB more (Denis Groshev, @ZloyS, #1987).

- Add US fatal motor vehicle crashes, 2023 to the Data Library: every fatal
  crash on US public roads in NHTSA's Fatality Analysis Reporting System 2023
  Final Release (about 38,000), served keyless by USDOT BTS NTAD. Below 50 km
  the crashes in view load as dots coloured by light condition, labelled by
  trafficway and ranked by fatalities (Tricky454, #1979).

- Add Vegagerðin Iceland road weather stations (`vegagerdin-road-weather`) to
  the Data Library, proxying live air and pavement temperatures, wind speed
  and gusts for ~200 stations under CC BY 4.0 (git-crackin, #1925).

- Add NOAA Aviation Weather Center global airport METAR/SPECI observations
  (`noaa-awc-metars`) to the Data Library, proxied from NOAA's public CSV
  cache and coloured by flight category (git-crackin, #1924).

- Require a grant from the camera catalog to open a live HLS session, so a
  web page on the same network can no longer hold both sessions on an instance
  served over plain HTTP (Kevin Rajan, @kvnloo, #1912).

- Judge again, once a second and after each catalog update, whether a tracked
  vehicle is docked to a station, so one that undocks leaves the STATION and
  LIVE sections and one that docks gains them. A docked object stays so until
  15 km apart, so a pair whose elements swing about 5 km does not flip (Denis
  Groshev, @ZloyS, #1881).
- Keep a tracked satellite's orbit ring through the 5-minute catalog update,
  which removed it (Denis Groshev, @ZloyS, #1881).
- Show "Telemetry incomplete · computed values" while the ISS relay has signal
  but lacks an array or radiator joint, keep the last whole pose through a
  relay reconnect, and read a busy relay as connecting. The relay now admits
  240 requests a minute per address and 12,000 in all, so a reverse proxy or
  the Docker bridge, where every browser shares one address, fits about 20
  tabs instead of 5 (Denis Groshev, @ZloyS, #1881).
- Keep a station joint set by hand before the model is drawn, give back every
  dot a station stood in for when its orbit will not propagate, and build the
  STATION section only when something it shows changes (Denis Groshev, @ZloyS,
  #1881).

- Draw vessels on lakes, rivers and locked docks at their water's own level
  instead of at sea level, where they sat under the visible water (about
  27 m under the Seine in Paris, 176 m under Lake Michigan) and floated over
  water below sea level. The layer reads the terrain service's heights
  around the vessels in view, takes the level several cells agree on, and
  keeps the geoid at sea; icons, ship models, the selected trail and the
  bridge view follow. On a globe drawn without terrain, vessels sit at its
  sea, height 0 (Denis Groshev, @ZloyS, #1811).

- Add 15 Data Library entries: German waterway gauges (PEGELONLINE), DWD
  weather warnings, rain radar and lightning density, the BfS gamma dose rate
  network, Brandenburg and Berlin aerial photos, Hamburg traffic camera
  positions, EMODnet offshore wind farm areas and sites, oil and gas
  installations and 2023 vessel density, Digitraffic AIS vessel positions in
  the northern Baltic, GEBCO 2026 ocean depths, and NASA GIBS drapes for
  half-hourly precipitation and sea surface temperature (Herr-Enklo, #1784).

- Add the NOAA Storm Prediction Center's Day 1 convective outlook to the Data
  Library: today's US severe-thunderstorm risk areas, from general
  thunderstorms to high risk, coloured as SPC colours them (quanticsoul4772, #1728).

- Add Singapore traffic cameras from the Land Transport Authority, through
  data.gov.sg, as a keyless CCTV pack. The camera list is one JSON request to
  `api.data.gov.sg/v1/transport/traffic-images` per catalog refresh, with a
  deadline, a 1 MiB cap and no redirects; frames are pinned to
  `images.data.gov.sg/api/traffic-images/`. The feed lists 8 cameras today
  (Woodlands, Tuas, Sentosa Gateway), named from LTA's OneMotoring camera
  page. Frames arrive as `application/octet-stream`, so the frame proxy reads
  that type as JPEG for this one directory only, when the body starts with
  `FF D8 FF`. Frame links change every 1 to 2 minutes, so the proxy looks up
  the current link at frame time, at most once a minute, and falls back to the
  catalog link. The Singapore Open Data Licence v1.0 notice is in the Data
  attribution popover. `CCTV_SINGAPORE_ENABLED=0` turns the pack off;
  `CCTV_SINGAPORE_MAX_SOURCES` sets the cap (pmxlr8, #1684).

- An aircraft first seen in the air that never reported a barometric altitude
  reads "Alt unknown", and the Cockpit shows its altitude as unavailable,
  instead of showing the 10 km render default as FL328 or 32,808 ft. For
  tracked military aircraft, the Cockpit and voice use the reported altitude
  instead of the height the aircraft is drawn at (@quanticsoul4772, #1639).

- Spain's DGT road cameras join the CCTV mesh: the national DATEX II camera
  document is read at runtime, so the pack stays keyless and never ships a
  scraped snapshot (T3mpux, #1623). A still that more than one device record
  publishes becomes one camera, and is left out altogether when those records
  disagree on where the camera is by more than 500 m.

- Add two read-only MCP tools over existing layers: `get_air_quality` lists
  the air-quality stations in an area with the US AQI the Air quality layer
  computes from OpenAQ (the app server needs an OpenAQ key), and
  `get_gnss_integrity` reports navigation-integrity cells from one adsb.lol
  aircraft snapshot around a point. An anomalous cell shows low aircraft-reported
  accuracy or readsb-inferred GPS loss, not confirmed interference. Neither is
  offered on voice yet (dvilrgamerz, #1550).

- Add four Data Library entries for live USGS water gauges: river and stream
  levels, river and stream flow, lake and reservoir levels, and springs. They
  read the public-domain USGS Water Data OGC API straight from the browser,
  split by gauge type and measurement to stay under the library's 20,000
  feature cap (Byrd-IT, #1316).

- Add the opt-in Auckland NZTA CCTV pack (`CCTV_AUCKLAND_ENABLED=1`),
  now reading the documented Traffic and Travel REST API instead of the
  Journeys map-data-cache site asset. Filter `response.camera[]` to
  Auckland region 2, exclude offline and under-maintenance cameras, and
  synthesize JPEG frame URLs from validated camera ids. The nearest 120
  cameras share the existing catalog ceiling; the pack cap remains configurable.
  Document API terms, required attribution, and the operator permission needed
  for projecting frames into 3D. (mvanhorn, #1126; review by samehkhamis)

- API-key voice, typed chat, places, news and the other key-spending routes
  work behind a reverse proxy you list in `GEV_TRUSTED_PROXY_IPS` by address
  or CIDR block. It may add one `X-Forwarded-For` and one `X-Forwarded-Proto`.
  Other recognized forwarding headers and foreign origins are refused.
  Mistyped entries grant no access. Provider Settings, ChatGPT sign-in and the
  Street View camera fallback still serve only direct requests (VG31OP, #1013).

- Opening a v2 share link whose layer selection is malformed now says
  `Shared layer selection could not be restored`; the `l=` layer selection
  is skipped, as before (kvnloo, #834, thanks @daikaginza).

- From and To in Directions' Setup look like the form's other fields again. They
  were the browser's own white boxes (Denis Groshev, @ZloyS).
- A line of text that changes, such as the place under the map or a clock, no
  longer has the browser style the whole page again, which took about 10 ms and
  dropped a frame each time. Nine `:has()` rules now name what they style, and a
  test keeps new ones doing so (Sameh Khamis, @samehkhamis).
- Weather radar and satellite pictures are no longer given up on while the page
  is in the background, nor while their tiles keep arriving, as they do when the
  view keeps moving; a view outside the area a product covers waits for nothing.
  A picture is still shown only once all its tiles are in (Sameh Khamis,
  @samehkhamis).
- A vessel request has 30 seconds, not 10, before it is given up, so a slow
  connection finishes downloading the worldwide snapshot instead of failing
  every minute. Flights' refresh of the known military aircraft has the same 30
  seconds, and works in browsers without `AbortSignal.any` (Sameh Khamis,
  @samehkhamis).
- The Cockpit's Regional News lists the 24 hours before the world time its
  brief was asked at, with headline ages counted from that time, so a brief
  asked at a past time keeps its headlines; a seek clears them until the new
  brief arrives. A News read refused with `noNews` (a time with no news)
  clears the map, the list and Local's reports, and Local drops what it read
  once the clock moves back before that read (Sameh Khamis, @samehkhamis).
- Street Level's coverage lines no longer blank for a few frames on a zoom
  across bands: the lines drawn before stay until the new tile's draped lines
  are on screen (where the renderer says when a set is drawn), not only
  loaded, and through quick zooms (z14 to z13 to z12) the last lines drawn over
  an area stay until newer lines cover it, a failed tile included, at most
  twice the tile budget. A Mapillary photo dot whose ground could not be read
  is drawn on the ground meanwhile, so it shows and a map click finds it, and
  is lifted once the read is asked again after its wait. A map click finds a
  dot across the date line (Sameh Khamis, @samehkhamis).
- Street Level's Mapillary layer shows its photos as dots at street zoom:
  click a dot to draw its sequence and open that photo, or the map for the
  nearest photo within about 50 m (from the dots drawn, else a lookup); line
  clicks work as before. Each dot stands on its own cell of the shared ground
  floor, as fires do (drawn once that cell is warm, moved when it changes),
  rather than being clamped. The tile proxy keeps the z14 `image`
  layer, thinned to the newest photo and newest 360° photo per ~20 m cell with
  only the fields drawn (a dense city tile ~1.2 MB instead of ~10 MB),
  walking the layer in place; a tile it cannot read is a 502, never served
  whole. Its
  lines no longer blank on a zoom across bands (the band drawn before stays
  until the new one has loaded, only that one, and only where the camera
  still looks) nor load again on a pan back (decoded tiles are kept 10
  minutes), and a tile always keeps the same newest whole lines within its
  vertex budget, never a line cut short (Sameh Khamis, @samehkhamis).
- No more "an image is a URL, SVG, blob, canvas or atlas slot" in the console
  while transit vehicles turn into views of their models: a vehicle draws its
  flat glyph until the icons have moved to the GPU (Sameh Khamis,
  @samehkhamis, #2176).
- A tracked aircraft's trail no longer stalls the globe for up to a second
  every few seconds: as it grows, only its newest line is drawn again, not the
  whole trail. A dense trail (a fix every few seconds over hours) rebuilt all
  its lines each time the aircraft passed a report or its track was read again
  (Sameh Khamis, @samehkhamis, #2174).

## [0.4.0] — 2026-12-03 — Ask the Globe, Ride a Satellite, Tell a Story

- A helicopter's box keeps its shape as its rotor turns, instead of being sized
  from another aircraft's model on two of every three rotor frames; and a
  selected card, its leader and its box no longer shake a pixel while the view
  holds still (Sameh Khamis, #2140).

- `resolve_area` outlines a US city by its plain name: "San Francisco",
  "Austin" and "Denver" were refused because the boundary source "did not
  verify the administrative level". A bundled outline now says which level of
  unit it is (a Census place is a city), and a natural request takes a place
  at whatever level it is (Sameh Khamis, @samehkhamis, #2136).

- Find a selected vessel's photo on Wikimedia Commons by its IMO number or
  MMSI, and say "Looking for a photo…" or "No photo available" in the Context
  card's Photos view for vessels and aircraft (samehkhamis, #2135).

- A named city, county, state or neighbourhood is outlined by the boundary the
  geocoder found, not one matched by name: "Kathmandu" draws the metropolitan
  city, not the district of the same name. Place search answers carry the
  OpenStreetMap element they are (Sameh Khamis, @samehkhamis, #2134).

- A city's outline is never a numbered ward inside it: "Kathmandu" drew ward
  Kathmandu-28. Number words now count when names are matched (Sameh Khamis,
  @samehkhamis, #2130).

- Following an aircraft in busy airspace draws more frames a second: dimming the
  icons beside it no longer works out where every aircraft in the world is on
  screen (samehkhamis, #2122).

- Brackets and callouts are kept off the HUD by erasing its regions once, not by
  a full-screen clip for each: panning a busy map and the Cockpit draw more
  frames a second (samehkhamis, #2121).

- The Cockpit camera stays with its aircraft on a slow page, where it fell
  further behind every minute, and moves on every rendered frame instead of at
  most 20 times a second (samehkhamis, #2120).

- At a past time an aircraft is on the ground, and at its altitude and speed,
  when its own fixes say, so one landing is no longer drawn on the ground a
  minute early (Sameh Khamis, #2109).

- Google 3D tiles refused in a burst (403 or 429) are asked for again, so a
  blurry area sharpens by itself instead of staying blurry until a reload
  (Sameh Khamis, #2108).

- Following an aircraft over 3D tiles with an application's camera controller
  runs at a higher frame rate: the ground under the camera is read when it has
  moved, not on every frame (Sameh Khamis, #2107).

- Aircraft at a past time keep a fix every 5 seconds, not 20, with its reported
  track, so a circling helicopter flies its circles, and a selected aircraft's
  loaded history is drawn along its turns (Sameh Khamis, #2101).

- KartaView photos open and step in about a second again: every photo, and
  the check that a photo still exists, goes through KartaView's image proxy,
  as its storage hosts no longer answer browsers (each photo waited 8–15 s
  before). A photo with only its full file or only its thumbnail is shown
  (Sameh Khamis, #2088).

- An aircraft and its trail follow one path: no Catmull-Rom; reports the biarc
  cannot join are joined straight, and an aircraft drawn between two reports
  faces along its motion once they are clearly apart, helicopters included
  (Sameh Khamis, #2087).

- Voice: turning the radio on says which call plays a station, and an
  unreadable time names dayOffset (Sameh Khamis, #2086).

- Voice: "take me to Boston" goes to Boston; fly_to_location takes the place by
  name, and turning the Radio layer on says nothing is playing (Sameh Khamis,
  #2085).

- Street-level cones sit at heights read once instead of clamped to the
  ground, so stepping through photos over 3D tiles no longer stalls frames
  for seconds (Sameh Khamis, #2084).

- Radio replies are the model's own words: it no longer repeats a scripted
  "Turning on the radio" (Sameh Khamis, #2082).

- The radio tool says what each action does: play and select start sound,
  enable and disable only show or hide the stations (Sameh Khamis, #2080).

- Voice stays open while Radio plays: Radio is muted while you or the
  assistant speak, a reply is owed or a tool runs, and fades back in once voice
  is quiet (Sameh Khamis, #2079).

- Voice reads "yesterday" as a move back one day, and a fly-to that names a
  place that is not a city preset searches it as a place name (Sameh Khamis,
  #2075).

- Voice answers ordinary area, city and history questions: a plain count over a
  named area or radius on a layer that loads around the view answers with the
  live feed's count and says what it covered; city counts fall back to the
  Nominatim outline; a preset with a different place name searches that name
  near the preset; a field the current-state layers lack says they hold no
  history (Sameh Khamis, #2074).

- Voice runs the tool calls of one reply in the order the model made them,
  each after the one before it has answered, and asks for one follow-up once
  the last has finished. Before, they started together, so "turn on rain
  radar and go back a day" moved the time before the layer was on. Each
  reply keeps its own order when replies overlap. A call not finished 35
  seconds after it started (time spent waiting for an earlier step does not
  count) no longer holds the calls after it or the follow-up: if it has not
  answered by then, it is answered as still running, its own result, if it
  comes, is not sent, and the calls waiting for it go ahead. A call still
  waiting well past that is answered as not run and does not run. A call
  cancelled, or a voice session reset, while it waits its turn does not
  run, and the follow-up is told about the first call that failed, was not
  run or was still running, even when a later one completed
  (Mazeyar Moeini Feizabadi; Sameh Khamis, #2066).
- Cockpit entry on a named aircraft searches every loaded aircraft: a busy sky
  holds more than the first 2,000 it read, so an aircraft voice had just
  selected could come back as not loaded. `track_entity` naming an aircraft,
  vessel or satellite layer that is off turns it on and searches it (Sameh
  Khamis, #2066).

- Restore the cockpit’s left panel for aircraft and satellites, with Previous,
  Next, Closest satellites and a collapse button in the orbital view. The
  Contact card lists nearby airline flights (major passenger carriers from
  every region) for a Live Flights aircraft and says "Contact data
  unavailable" for a military one. The bridge radar moves to the left, steps
  between civilian vessels with Previous and Next (Previous skips vessels it
  cannot select now) and lists the nearest ones beyond its range. Cockpit Radio
  uses the shared mini player and station list, with distances from the
  ridden satellite. Flights and Local ADS-B list aircraft overhead within the
  Overhead range, count those past the first 20, and count them, with the
  aircraft in view, on a folded Flights card and its category bar; a satellite
  without a known sensor uses the Context radius. Context keeps its worldwide
  summary whenever nothing is selected and opens a new pick at the top. Showing
  the summary can fill an empty provider cache once per 30 minutes per layer
  on a self-hosted server
  (the camera catalog, the CelesTrak core groups and, with OAuth credentials,
  one OpenSky snapshot). Vessel cards show type, speed, course and destination,
  and their Nearby rows show type, speed and destination; the selected item's range ring is a dashed
  amber line centred on the drawn aircraft; the flown part of a route is
  filled; layer suggestions are switched off for now. The tactical HUD's
  bottom-right readout lines up with the bottom-left one again, without the
  4rem lift (manjunath22466, #2065).

- After a count within a radius of a given place, a follow-up sorted by
  distance keeps measuring from that place to the same point the first
  answer used (a fire's `analystPoint`), not from the view centre to where
  the record is drawn (German, @gekh, #2064).

- Air quality reads the ground under at most the 40 station dots nearest the
  view's centre, one read every 200 ms and none from above 200 km, so a
  tilted regional view with flights and satellites on no longer queues
  seconds of ground reads (samehkhamis, #2059).

- Google 3D tile requests carry the current token after a renewal instead of
  being refused once first (Sameh Khamis, #2057).

- Voice tools report what they found so the model can choose the next step: a
  named place found only far from the view comes back with its full name and
  distance (flyTo places it), a failed arrow or route says nothing was
  measured, an outline with no source says the mark stays a point, Cockpit
  entry with nothing tracked lists the nearest loaded aircraft (or says the
  layer is off) and can name the aircraft to ride, also while already in the
  Cockpit, an empty in-view question counts the matches outside the view, and
  pausing a radio that is not playing succeeds; applications can supply
  annotations' outline lookup (Sameh Khamis, #2056).
- Voice prompt, tool and follow-up text describes what tools and results mean
  instead of scripting when to call them: a question on a layer that is off
  names `enableLayers: true`, which turns the layer on and waits for its first
  data in the same call; a count beyond the view on the flights or vessels
  layer names the `aircraft_in_area` or `vessels_in_area` call for that area,
  and both are offered to voice; place names in route, weather and nearby
  lookups are looked up near the current view (Sameh Khamis, #2056).

- Turning Air quality on no longer holds the page for seconds with 3D tiles
  on. The layer reads the ground under the station dots in view one at a time,
  keeps each height, and stands the dots and their labels on it, instead of
  each clamped dot reading the ground from the GPU as it is added and again as
  tiles stream in (samehkhamis, #2054).

- Voice: "stop moving the camera" stops and says so; "rotate the globe" from
  close in zooms out to the whole globe and rotates; "turn on Bloom" gives it a
  visible strength; a request with several parts does every part, and no reply
  claims an action no tool performed (Sameh Khamis, #2053).

- Jump between far places the way the opening does: the camera rises until
  both places are in view, the planet turns under it to the new place, and the
  camera closes in. Places nearer than 50 km and reduced motion keep the
  direct flight (gekh, #2052).

- An arrow drawn by voice from two points ("mark the Golden Gate Bridge to
  Stanford") is drawn from them instead of failing to find its ends
  (Sameh Khamis, #2050).

- Voice moves the world timeline ("show me yesterday at 6 pm", "rewind an
  hour", pause, play, speed, back to live) and filters the Flights layer by
  category, airline and type, which the Flights row also shows and share links
  keep. A request whose layer is off turns that layer on and answers, instead
  of asking the person to turn it on first (Sameh Khamis, #2049).

- Context's hazards near a spot read the sources the application gives its
  Earthquakes, Cyclones, Fire Perimeters and FIRMS layers, rather than each
  feed's default, so they no longer read Unavailable where those layers draw;
  a feed the application was not given reads as unavailable
  (samehkhamis, #2048).

- Aids to navigation keep their mark until their buoy model is drawn about as
  large. With 3D models on, a buoy's model took over at the fixed 3 km range,
  where it is a pixel or two wide, so the mark vanished; it now hands over by
  its drawn size, as every other vehicle's does (samehkhamis, #2047).

- Show each Near block's layer name in a camera card again, let a map
  registry choose the imagery of a hazard card's close-up and a satellite's
  ground view, and label archived FIRMS hits with their 24 h window and hide
  fire perimeter times later than the snapshot in Context's nearby hazards
  (German Khokhlov, #2046).

- Air quality's station dots draw whole over the ground: depth-tested against
  the ground they are clamped to, they showed as crescents or not at all on
  slopes and 3D tiles. Dots on the far side of the globe stay hidden. Each
  station's label stands on the ground under it, so its leader ends on its
  dot in a tilted view (samehkhamis, #2045).

- Follow-ups to the whole-project cleanup: the `./sources/live` package
  subpath exports `normalizeReadsbAircraft`, `normalizeOpenSkyAircraft` and
  `normalizeVesselObservation` again, `TIANGONG_VEHICLE_NODES` is exported
  again, the adsbdb proxy releases the response body on a 404 or an upstream
  failure, and the range ring band paints a word per pixel again (gekh,
  #2044).

- Fix three unit tests that failed at random on loaded CI runners: the traffic
  navigation test waits on the requested tile rather than a fixed count of
  timer turns, the layer panel contract holds the wall clock still so a retry
  countdown cannot repaint a row mid-test, and the analyst engine's 250k-row
  timing budget moves to `npm run test:perf` (samehkhamis, #2039).

- Grow vessels, transit vehicles and trains to their true size as you zoom
  in, as aircraft do, with 3D models on or off, then dissolve into the 3D
  model when 3D models are on. A train with a course is now drawn as the
  shaded view of one of its cars, in its category colour and along its
  course, instead of its round badge, and grows to that one car's length;
  only its 3D model shows the whole train (samehkhamis, #2037).

- `@gods-eye-view/core/fleet` exports the aircraft, transit, satellite and vessel view
  sheets the fleet layers draw from, with their refs and registration
  (samehkhamis, #2035).

- Draw a timed-imagery video tile only once its video has presented the frame
  asked for, not as soon as its seek ends: on a busy machine the tile could
  be drawn before any frame was shown, leaving it blank while `frameReady`
  said it was ready (samehkhamis, #2034).

- A flight feed that judges positions itself can say which fix it is holding
  back as an implausible jump (`heldByIcao` beside state vectors, `held` on a
  readsb-style row) and which jumps it confirmed (`jumpedByIcao`, `jumped`).
  Live Flights and Military Flights take its word: a held fix is held with the
  usual faded look and "position unconfirmed" card, never marked stale, also on
  a page opened mid-hold, and a confirmed jump is taken at once with the trail
  broken there instead of being held a second time.

- Keep a selected military aircraft's trail on the ground at its bases, as a
  selected flight's trail is. A trace point marked as on the ground used to
  be drawn at sea level, under the field at an inland base, wherever the
  ground under it had not been looked up yet; it now stands on the floor
  under it, and while that is still unknown it is left out, never drawn at
  sea level, and appears once its floor arrives. The take-off roll and the
  end of an approach with no altitude join the ground only within two
  minutes and 3 km of it; a longer dropout breaks the line instead. The
  rendered 3D surface is read only under points marked as on the ground,
  never where a live aircraft reads it, and a spot the surface check keeps
  refusing is given up after three tries. For military and civil flights
  alike, live reports on the ground stand on the floor the same way instead
  of at the height the aircraft is drawn at (a stand-in at sea level or a
  neighbouring spot's ground), and are left out while that floor is unknown,
  as is the line to an aircraft on the ground; a floor that arrives later,
  or new surface readings, redraw the trail on it. Following the world
  clock, each fix a snapshot carries says whether it was on the ground
  (`onGround`), and the trail stands it on the ground by that, not by what
  the aircraft is doing now, so a trail across a landing or a take-off keeps
  the approach and the climb in the air (samehkhamis).

- An aircraft of an unlisted type is named "Aircraft" on its card in its own
  context, so a translation of "Aircraft" as a plural label elsewhere no
  longer replaces the card's singular word (samehkhamis).

- The Rail layer's metro badge draws its "M" from a fixed path instead of the
  browser's bold sans-serif, so the letter looks the same on every machine; it
  keeps the shape and place Arial Bold gave it (samehkhamis, #2027).

- Buses, coaches, vans, ferries and gondolas on the map are shaded sprites
  that show the vehicle from where the camera is, instead of flat top-down
  glyphs, on a renderer that draws view sheets: each is the view of the 3D
  model it hands over to up close, laid flat on the ground along its course
  and tinted in its mode's colour. Trams, metros and trains, under a pixel
  wide at icon size, keep their glyphs and badges, as does a vehicle with no
  known course (`samehkhamis`, #2026).

- Aircraft and transit no longer hold a frame to read the ground under them.
  On the photoreal stack, each poll read the 3D-tiles ground height under up
  to forty nearby vehicles in one frame, each a render read back from the GPU,
  so the frame after a poll took 100–500 ms at an airport; the reads now go
  one a frame, a poll's forty within a second (samehkhamis, #2025).

- Expand multi-layer AR detection annotations with unified density budgets,
  fixture half-brackets, and weighted allocation (bilawalsidhu, #2021).

- The satellite view sheet is redrawn: imaging, telecom, Starlink, probe,
  rocket-body and fragment sprites are now drawn from spacecraft models, at
  the same sizes as before (Sameh Khamis, #2019).

- Add scale- and time-aware Smart Layers across Globe through District view with
  `AUTO` pinning chips, a 7 s settled transition toast with `Undo`, hysteresis
  deadbands, geographic coverage and memory budget filtering, Cameras proximity
  probing, pause guards across scenes/Cockpit/stories, dormant share-link
  restoration, and a persisted Data Layers switch; fix stray left-edge wheel,
  tour, and style-reveal writes that reopened the Visual panel on cold start
  (bilawalsidhu, #2017).

- The Keyhole HUD's summary caret blinks from the HUD's timer instead of an
  endless CSS animation, so the page no longer redraws every frame for it; it
  looks and blinks the same (`samehkhamis`, #2014).

- Bike share stations no longer freeze the page when a city comes into view,
  and no longer sink under the 3D tiles: each dot starts on the terrain height
  already known, and one terrain request per city moves the city's dots onto
  the ground in place (Sameh Khamis, @samehkhamis, #2004).

- Keyhole HUD now offers four selectable visual styles (`Dual Reg` default,
  `Vault`, `Dual Bezel`, and `Classic`) under Visual → Overlay → HUD → Style
  with aligned CSS corner registration marks, real `LIVE` / `REPLAY` / `REC`
  clock states driven by the world clock and recording controls, and a host
  identity hook (`bilawalsidhu`, #2003).

- A city or town's centre node from the place search (`place=city` or
  `place=town` with no extent) frames as a city, not as a neighbourhood:
  picking "Manchester" no longer lands about 800 m up (Sameh Khamis,
  @samehkhamis, #2002).

- Picking a place from the search suggestions lands at the place's own scale
  instead of 250 m over its point: a city or region frames its extent, a strait
  or other natural feature its extent or a regional swath, an airport is seen
  from 3 km, a park or neighbourhood from 1.4 km, a street from 900 m and a
  house or shop from 250 m, the same on every map. "Go to Manchester" no longer
  ends about 90 m above the ground with nothing in view. Typed coordinates keep
  250 m (Sameh Khamis, @samehkhamis, #2000).

- Tracked satellites, nearby orbital payloads, and approaching space stations (ISS and Tiangong) now transition smoothly from catalog dots into camera-angle-selected shaded view-sheet silhouettes, matching the 3D station models at close range.

- Live Flights and Military Flights hold or flag an aircraft whose surface
  position was decoded in the wrong 90° longitude window, instead of drawing it
  in mid-ocean as if it were there. A fix that jumps farther and faster than an
  aircraft flies is held back until a newer fix confirms or drops it (the same
  fix re-sent confirms it only after two minutes). Meanwhile the aircraft
  carries on along its last course and speed, as if the feed had missed an
  update, never toward the held position. A low contact with
  fewer low neighbours than busy airport traffic 90° or 180° of longitude away
  at its latitude is flagged. Either way the aircraft is drawn faded, its card
  reads "position unconfirmed", and a tracked one reads POSITION UNCONFIRMED
  instead of STALE. Played back on the timeline, positions are taken as
  reported (Denis Groshev, @ZloyS, #1996).

- The orbital view draws the ridden satellite's imaging Swath and Reach on the
  ground along its track, in place of the strip painted over the picture: the
  Swath is what its sensor sees in its standard mode (straight down for
  optical, to one side for radar), the Reach a fainter dashed band as far as it
  points; a radar whose standard mode can be placed anywhere in a wide range
  draws only its Reach. Parts on the night side dim for sensors that need
  daylight, split along the day/night line where it crosses a band's width.
  The bands hide while the clock runs faster than 480× real time. The HUD
  reads the standard mode's swath, the width drawn on the ground, also while
  the view is tilted, and a REACH line, marks values no source confirmed
  with `~`, and says when a satellite images only where it is tasked.
  Every imaging sensor entry now records how it images, with its sources
  (Denis Groshev, @ZloyS, #1995).
- When the full Starlink catalog fails to load, the STARLINK chip in the
  Satellites row goes back to its normal off look with a small `⚠` and the
  reason on hover, instead of a red `STARLINK ✕` that looked on and broken
  while Starlink was off. A click still tries again (Denis Groshev, @ZloyS, #1995).

- Unified Cesium and WorldFX map attribution into a single quiet bottom-left `#gev-credits` bar (`CreditsView.vue`) with predictable single-line width, hover/focus popover for clipped supplier lists, and a bottom-left split "Map & Data Sources" drawer separating active view sources ("On the map now") from the startup catalog ("All sources").
- Displayed Google Photorealistic 3D Tiles per-tile copyright attributions (`showCreditsOnScreen: true`) and Esri World Imagery's mandatory "Powered by Esri" credit inline while those basemaps are active.

---
area: render
kind: added
---

Smooth true-size 2D-to-3D zoom handoffs across Flights, Military Flights, Local ADS-B, Vessels, Transit, and Rail, matching sprite and model dimensions with wall-clock dissolves, early hidden pre-warming, and strict 1:1 scale at deep zoom.

- Keep orbital 3D stations and satellites in front of surface GPU sprites
  (vessels, flights, military, rail, transit) without affecting wheel-zoom
  ground depth picks, and smooth ISS and Tiangong close-up dot-to-model
  handoffs, centered orbit rings, and per-frame ring rotation (bilawalsidhu,
  #1992).

- Draw contact sprites and 3D models above flight, military, vessel, transit,
  rail, launch and satellite trails by routing default-blend line sets at or
  below `TRAIL_DRAW_ORDER` into Cesium's pre-opaque pass (bilawalsidhu,
  #1989).

- Keep a selected flight's history trail out of the ground at its airports.
  The track history sends 0 for a waypoint with no altitude, including the
  take-off roll and the end of an approach, and the trail drew those points
  at sea level, under the field. Taxi, roll and the last of an approach now
  run along the ground floor in one line with the climb or descent, only
  within two minutes and 3 km of the ground; a longer dropout, or one in
  mid-flight, breaks the line instead of running along or diving to the
  ground. Each point stands on the floor under it; while that is still
  unknown, the point is left out, never drawn at sea level or at a
  barometric height, and appears once its floor arrives. The floor is the
  rendered 3D surface where the flights layer has sampled it, as for the live
  aircraft, else bare-earth terrain. The surface is read only under the
  history's reports marked as on the ground, so a runway deck that bare-earth
  terrain puts metres lower lifts those reports onto it; a roll with no
  altitude stays on the bare earth unless a live aircraft has read its spot.
  The surface is never read under a report in the air (with an altitude or
  without one), never in place of a live aircraft's own reading, and a spot the surface check keeps refusing is given up after
  three tries. A floor that arrives after the trail's 1.2 s wait, a
  failed lookup that succeeds on a later poll, or new surface readings
  redraw the history once on it (Denis Groshev, @ZloyS, #1986).

- Add category toggles to the Live AIS Vessels row: Tankers, Cargo,
  Passenger, Fishing, Service (tugs, offshore and work vessels, government and
  safety), Leisure and Other (untyped ships, stations, platforms and
  navigation aids), all on by default. A shown chip carries its category's
  live count and a representative colour dot (each vessel keeps its own
  kind's colour), and Context splits vessels by these categories before ship
  type. A vessel is classed by its detailed type, then its broad type, then
  its AIS code, so every tanker subtype is a tanker; the toggles are kept in
  share links. The selected or followed vessel stays drawn and selected when
  its category is hidden, as a tracked flight does. Vessel traffic service and
  coast stations, platforms and navigation aids are no longer drawn as ships:
  they get no ship model, are left out of vessel counts, and draw as the
  existing ground-station mast or buoy. A coast station stands on the
  ground, is lifted onto the 3D tiles on the photoreal stack once they are
  read under it, has no trail, and is not drawn, nor restored from a share
  link, until its ground is known. MMSIs
  that AISStream sends as a number get their leading zeros back, so a `00`
  station is known; a `111` search-and-rescue aircraft draws as the turboprop
  glyph at its reported altitude, with its trail at that altitude, and a
  `970`/`972`/`974` distress beacon as a red buoy. The server keeps at most
  5,000 stations, a tenth of its cache (Denis Groshev, @ZloyS, #1985).
- Draw offshore platforms, rigs and fixed offshore structures as fixed marks
  under Other: the aids' buoy, with no model except the special-mark buoy for
  the aid types that also mark wind farms. Lightships, light vessels and
  LANBYs are navigation aids. A distress beacon is the red can under 3D (Denis
  Groshev, @ZloyS, #1985).

- Show or hide Flights by category: the layer row has a chip each for
  Airliners, Regional, Business, Light, Helicopters, Ground and Other
  (gliders and balloons among them), with live counts, kept in share links.
  Ground transmitters (`TXLU` callsigns, feed types `TWR` and
  `GND`, readsb `C0` non-transponder emitters on the ground) now read as
  ground stations, and test callsigns on
  the ground (`ADSTEST`, `TEST`) as test transmitters, even when a feed or a
  lookup types them `ZVEH`; Local ADS-B and Military Flights class them so
  too while they report on the ground, and draw their 3D model as the
  mast. A contact a lookup finds to be a ground station moves onto the drawn
  ground as soon as the ground under it is known, without waiting for its
  next report. The selected or followed
  flight stays drawn while its category is hidden. An aircraft type the
  classifier does not know takes the feed's emitter category (a light
  `KODI` is Light, a rotorcraft one a helicopter), unless that category
  only gives an airliner's weight or is missing; then it reads as Aircraft
  in Other instead of Airliner. A contact with no type and no category
  still reads as an Airliner; more light, turboprop,
  business-jet and balloon types are known. Voice and Cockpit filters take a
  category word too: "next regional" takes regional jets and turboprops,
  while a class word such as "turboprop", "glider" or "unknown" takes that
  class only, whatever the type name says. A live Flights poll that started
  before one already applied is dropped, answer or failure, so polls never
  apply out of order (Denis Groshev, @ZloyS, #1984).

- Let vessel models float on a moving sea surface.
  `createApplicationCatalog({ seaSurface })` takes an optional sea surface,
  asked once a frame for its height and slope at a longitude and latitude:
  each AIS vessel model is raised by the height under it and tilted so its
  deck lies on the slope (`fleetModelTilt`). Without one, models stand level
  as before (samehkhamis, #1981).

- `find_submarine_cables` rows carry the facts a cable's or landing point's
  data gives, as `facts` (samehkhamis, #1977).

- The height-service, input-ownership, Cesium-internals and renderer-contract
  tests compare paths with forward slashes, so they no longer fail on Windows
  (djabhi31, #1975).

- A whole-project cleanup removes about 19,400 lines of dead code, duplicate
  helpers and tests that only restated constants, and fixes a few small bugs:
  Local ADS-B lookups retry after a temporary failure, adsb.lol categories
  C1-C5 map to their OpenSky codes, a level CCTV camera sends 0 degrees pitch,
  the Rail prompt shows its real activation altitude, the launch landing label
  follows the current language, the HUD sun elevation uses the real sun
  position, and an oversized key-setup request gets 413. Voice context no
  longer guesses a country from overlapping boxes: without reverse geocoding,
  or above 750 km, it describes the view by latitude and longitude. Google
  Places searches and the HUD summary give up after 10 s and read at most
  256 KiB, and the HUD summary refuses redirects. Panoramax asset links must
  be public HTTPS, and AIS reports only `live` as healthy. Vessel search
  matches upper-case UUIDs and needs a 1-10 digit MMSI, shipwreck links with
  embedded credentials are no longer links, Retry-After parsing is stricter
  for Panoramax and GNSS, and cyclone diagnostics count `items` instead of
  `entities`. Package subpaths drop helpers nothing imported, such as
  `pointInRing`, `kartaViewZoomFor`, `panoramaxZoomFor` and
  `getSnapshotDetail` (gekh, #1974).

- Submarine cables draw as 8 px lines with darker edges, easier to see and
  click, and a Context card's long facts wrap across the card instead of
  being cut short (samehkhamis, #1972).

- With Esri World Imagery as the map, Data attribution names Esri once, with its full credit line, instead of twice.

- The credit line at the bottom left shows only Google's attribution, while Google content is shown, and the "Data attribution" link. Cesium's logo, the map source's credit (e.g. Esri), the OpenStreetMap and OpenMapTiles credits, Street Level providers other than Google and ALPR camera sources are in the Data attribution list, which now opens over every panel and player.

- Fire Perimeters no longer blink out between timeline steps, and a step
  redraws only the newest fills and the edges of the fires that changed.
  Each fire draws as one bright orange area with a light amber edge over a
  dark halo, with no lines between its growth bands. From 80 km out each
  fire has a flame marker sized by its acres, drawn under aircraft. From 80
  to 1,200 km it also has a "name · acres" label; at most 64 labels show at
  once, the largest fires in view. The legend is one row, Burned area.
  Ground draw sets now stack by `drawOrder` too; trails and rail routes
  still draw over other ground sets. Renderers can advertise `setDrawn`.
  Their shape and line sets (`DrawnSet`) notify `on('drawn')` listeners
  once the latest write is drawn. The `draw.sets.drawn` check covers it.
  **Breaking:**
  `gods-eye-view/layers/perimeters` no longer exports
  `PERIMETER_AGE_BANDS`; use `PERIMETER_LEGEND` (German, @gekh, #1969).

- A Fire Perimeters source may list the analyst fields its fires carry
  (`analystFields`). Analyst queries then refuse any other field
  (`FIELD_UNAVAILABLE`) instead of answering zero. A fire may also carry a
  fixed `analystPoint`, which analyst queries over an area or around a given
  place use in place of the card anchor, so such a count no longer changes
  with the camera. In view and around the pointer a fire still counts where
  it is drawn. WFIGS is unchanged (German, @gekh, #1968).

- Bring layer lists, item cards and pinned views into Context. Cameras, Radio,
  Weather, News, Recent Imagery and Space Missions open in Context instead of
  panels of their own, a Street Level photo gets the same card as any other
  pick, and Context is the only right-rail panel. Below globe height, with
  nothing selected, item layers count what is in view and Satellites what is
  overhead within their range; a selected item's Nearby is measured from it.
  Old share links still open (manjunath22466, #1967).

- The page loads only the translation catalog for the language it starts in,
  instead of all thirteen. It loads another language's catalog when you pick
  that language, and switches once the catalog has loaded. If you pick again
  before it arrives, your last choice wins. If a catalog fails to load, the
  page keeps its current language. At startup, the page uses English if its
  language fails to load or takes longer than 4 seconds. The loading screen's
  status line stays hidden until the language applies, so English text no
  longer shows first. `startPageLocale` and `switchLocale` from the `./i18n`
  entry now return promises: await `startPageLocale` before views render, and
  await `switchLocale` before relying on the new language. `switchLocale`
  resolves `'superseded'` when a later choice replaced it, and rejects when
  its catalog fails to load (Sameh Khamis, @samehkhamis, #1966).

- Any Context card shows an item's description as a paragraph instead of a
  cut-off line, and a Wikipedia, Wikidata or website field shown as a link is
  no longer listed as a fact too. Custom layers can open and close the
  Context card and hear the map selection through `ui/context/card`.
  Submarine cable records keep the facts a source gives in a feature's
  `facts` (samehkhamis, #1965).

- Join every data layer to the layer panel through one interface: the layer
  describes its row as data (`getRowControls()`) and calls `panel.invalidate()`,
  handed to it at `init`. One scheduler paints the rows and the Weather, News
  and Recent Imagery readouts once per frame, only where they are displayed,
  with one catch-up paint for what changed while hidden. Layers whose row reads
  the scene time declare `panelFollowsTime` instead of following the timeline.
  A layer that defines the old `setRowControlsListener` is refused, and data
  layers can no longer import the panel UI (samehkhamis, #1964).

- Satellite orbit rings, including the ISS's red ring, no longer show
  through the Earth: the part of an orbit behind the planet is hidden (#1963).

- The idle globe with Satellites and Flights on allocated about 130 MB/s, most
  of it in the detection overlay's paint: a new position object per aircraft
  per paint, a copy of every icon id, and new arrays, maps and strings in the
  label solve. Positions are now written into kept vectors
  (`motionPosition`'s optional result) and the overlay reuses its arrays,
  maps and query objects, with nothing drawn differently (samehkhamis, #1960).

- A click on a submarine cable or landing point names it in a card on the map
  (CABLE · name, LANDING POINT · name), where the click met the line or at
  the reference of a pin or stem, and centres the camera there once at the
  same height, in place of a dive to 6.5 km that left the cable out of
  sight. The card stays until a click lands elsewhere, another layer selects
  something, or the layer is turned off (samehkhamis, #1959).

- Stop the hidden world timeline from redrawing at every clock tick: while no
  layer with time to show is on, the bar no longer renders each time the world
  clock moves (samehkhamis, #1958).

- Let a camera source give each frame's time: a source that sets
  `framesCarryTime: true` answers its frame URLs with the capture time in
  epoch milliseconds in an `X-CCTV-Frame-Time` header, and the CCTV panel, the
  camera's card and its bigger view show that time with the picture. A frame
  without the header shows no time, and other sources load frames as before
  (samehkhamis, #1956).

- An `entityLookup` answer may carry `at` (epoch ms), the world time its
  position is from when the host placed it at another time than the one
  asked. Choosing it moves the timeline there (`worldClock.seek`) before its
  layer is switched on and it is centred and picked, so it is drawn and its
  card opens where the lookup placed it (samehkhamis).

- Air quality follows the timeline. Away from now the layer asks for the hour
  the timeline is in and draws its stations once the provider answered for
  that hour, aged against it; ahead of now no station is drawn. The OpenAQ
  route takes `at` for a past hour, read from OpenAQ's hourly means up to it,
  and a host's source receives `atMs` and reports the time it answered for in
  its coverage (samehkhamis, #1954).

- Stop repainting the Data Layers and Utilities rows, and the Weather and News
  readouts, while their panel is collapsed or hidden. A scene whose time
  advances (e.g. playback) refreshed them on every time step, re-rendering the
  whole layer list about every 1.4 s. They now repaint once, with current
  content, when the panel is displayed again, and a list whose rows have not
  changed is not rendered again (samehkhamis, #1953).

- Airport vehicles in Flights and Local ADS-B are a shaded car seen from the
  camera's angle, in their amber tint, instead of a flat van (Mazeyar Moeini
  Feizabadi, #1951).
- The aircraft view sheet is redrawn from the same fleet models, and an airport
  vehicle drawn as the car is sized by the car, so it matches its 3D model up
  close (Sameh Khamis, #1951).

- Letting go of a followed satellite (a click on empty space, Escape or closing its card) flies to the globe view straight down over its ground point, upright and north up, at 18,000 km or the eye's own height when farther out, instead of leaving the camera tilted in the follow's pose with the Earth at the edge of the screen.

- Give every `flyToBounds` sphere an ECEF centre, as the renderer contract
  types it: a drawn mark's Fly to, an installation's focus, a launch's site
  focus and roster preview, and street level's photo framing passed lon, lat
  and height, which only the Cesium camera port converts, so a camera that
  reads the contract's type flew to a NaN eye and the globe stopped drawing.
  Cesium flies to the same places as before (asturksever, #1948).

- Phones and tablets without a mouse, trackpad or pen draw the overlay canvases
  and the scope mask at CSS pixels instead of the full device pixel ratio, and
  the hidden detection surface holds no memory until a detection layer draws,
  cutting the opening globe's canvas memory on a phone by over 100 MB (#1945).

- An app embedding the viewer can give the search box an optional
  `entityLookup` (`createApplicationControls`): it is asked with the typed
  line once typing pauses, and the aircraft, ships, cameras and satellites it
  answers with are listed as rows, one named exactly by the line first.
  Choosing one switches its layer on if need be and picks it there as a
  Context row does, waiting for the layer's next load when it is not there
  yet; it is never followed. While the timeline is held away from live the
  lookup is asked as of that time (`at`), and an answer it marks
  `placed: false` (no position then) is listed with its detail and, when
  chosen, centred on where it was last seen with that detail under the
  field. The CCTV layer gains `pickById` (samehkhamis, #1944).

- With detection on, every live vessel on screen gets its corner brackets, on its icon or its 3D model, as every aircraft does. Before, a wide view loaded vessels worldwide and only about one ship in twenty in view was bracketed, and the selected ship often was not.

- Imagery layers of kind `vector` in the renderer contract: a MapLibre style's vector map at `styleUrl`, draped as any imagery layer, its labels drawn as text; `overlay` draws its lines and labels alone over other imagery. They need `vectorBase`.
- A map source whose imagery resolves to null shows the globe with no imagery layer; a source registered beyond `MAP_STACKS` and marked `presented: true` gets a Map Source chip; `publishMapLayer(id, row)` shows a select under Map Source in the Visual panel.

- The vector base painter (`gods-eye-view/render/vectorBase`). The Cesium renderer no longer claims `vectorBase` and refuses a vector base.

- The opening (`playOpeningIntro` and its helpers) can be imported from the package as `gods-eye-view/application/opening`, next to `application/chrome`, whose `playOpening` option it fills. The view over the visitor's country that it flies to (`homeCountryView`, `homeCountry`) is `gods-eye-view/application/home-country`.

- The search box no longer holds back typed text it guesses is private (an
  email address, a card, phone or account number, a password, key or
  recovery phrase): every line goes to place suggestions, the place search
  and Ask GEV like any other, and the "Looks private" note and the
  "search as a place anyway" row are gone. A callsign such as BAW15K or
  EZY12AB is no longer mistaken for a secret (samehkhamis, #1940).

- The Display panel has a Frame rate setting: the most frames a second the globe draws, moving or parked, from 30 to 240 or Unlimited (the display's own rate). It is 60 until you set it, and your choice is kept across visits.

- A click on any moving thing (aircraft, military aircraft, satellites,
  ships, transit, local ADS-B, trains) selects it and centres it once, at
  every zoom; nothing is followed, and the selection stays while the map is
  dragged. A second click on the selected aircraft, military aircraft,
  satellite or ship follows it, as its card's Follow does; a click on the
  followed one keeps following; the trail drawn up to the selected thing
  never takes that click from it. Ships can now be followed: the camera rides
  the ship where the vessel layer draws it, a ship's card offers Follow, a
  spoken "track" on a ship follows it, and a share link made while
  following one opens following it (a new thing field; links with a ship
  only selected, and every older link, still open selecting it). Picks
  from the Context panel and search select the same way, and closing a
  card deselects its item. Following is a second click, the card's
  Follow, a spoken "track" or a share link (samehkhamis, #1938).

- Cmd/Ctrl+K and "/" focus the search field again on a page that keeps a
  closed modal dialog inside a hidden container: a modal now holds the
  shortcut only while it is shown (samehkhamis, #1937).

- Phones, tablets without a mouse or trackpad, and devices reporting 4 GB of
  memory or less keep at most 384 MiB of photorealistic 3D tiles (plus 128 MiB
  of overflow) instead of 1.5 GiB plus 1 GiB, so a few city fly-tos no longer
  push a phone browser past its memory limit; going back to a place
  re-downloads what was dropped (#1935).

- Phones use the desktop search dock: microphone, Omnibar and chat in one row
  above the World Timeline, with touch-sized controls; the Omnibar no longer
  sits at the top, the separate voice card and the Search tab are gone, and
  More shows the Visual panel alone. The old location and visual-preset trays,
  which no layout showed any more, are removed; place, coordinate and landmark
  search stay in the Omnibar (#1934).

- GNSS Integrity cells no longer streak through photorealistic 3D tiles at
  globe scale: they draw as a flat layer over the tiles and terrain, hidden
  only past the Earth's horizon. Draw sets take a new `clampTo: 'overlay'`
  for this (Sameh Khamis, @samehkhamis, #1933).

- On macOS, Command+drag tilts and rotates the globe as Ctrl+drag does, since
  Ctrl+click is a right click there. Ctrl+drag still works and Ctrl+wheel (the
  trackpad pinch) is unchanged (samehkhamis, #1931).

- Fire Perimeters redraws only the pieces that changed when the timeline
  steps: with an id on every piece (WFIGS now gives one), new pieces are
  added, gone ones removed and aged ones recoloured in place. An hourly step on
  a synthetic peak day of 1,000 pieces rebuilds only the draw sets it changes
  (German, @gekh, #1922).
- Hosts can place fire-perimeter cards and cancel stale reads without
  workarounds: the package's `./layers/perimeters/records` export carries
  `perimeterAnchorDegrees` with no rendering code, so a server or worker
  stands a card where the map does, and `refreshLayer(id, { supersede: true })`
  cancels a read in flight instead of waiting for it (German, @gekh, #1922).

- Air quality now reads every provider together as one station set, reviewed
  by kvnloo. OpenAQ is the bundled station source, worldwide (khanmjk, #1291).
  m3ayush's CPCB feed (#1204) was dropped because OpenAQ carries those
  stations: it republishes national networks such as India's CPCB and South
  Africa's SAAQIS, so they are not read separately. Every station is rated
  from its concentrations: the default view is a US AQI that GEV computes per
  station with the US EPA's breakpoints (not an official reading), and one
  view per pollutant uses the
  European Air Quality Index bands (carbon monoxide on WHO-based bands). The
  computed US AQI is the one index worldwide: Canada's AQHI is retired, as it
  covered Canada only, Canadian stations come through OpenAQ like every other
  country's, and no network's own index is requested or shown. Stations
  cluster at far zoom, and the Weather panel gets a slim tile card for the
  index and each pollutant. A host can supply a gridded model field with its
  forecast, drawn under the stations and spanned by the timeline, with the
  field's own credit shown in the data credits; a stand-alone install can read
  one from a local folder (`AIR_QUALITY_FIELD_DIR`) for development. Enter the
  OpenAQ key in Provider Settings (or set `OPENAQ_API_KEY`) to use OpenAQ. A
  stand-alone install without it therefore shows no stations: the layer still
  turns on, its Layers row says KEY REQUIRED and names the key it needs instead
  of reading unavailable, and its card says which key to add. Installs with
  the key are unaffected. A host can replace the provider list with its own
  station networks (`createAirQualitySource({ providers })`); a host's
  provider returns pollutant concentrations, one row per station and
  pollutant. For example:

  ```js
  const row = {
    id, provider, stationId, name, lat, lon, observedMs,
    parameter: 'PM2.5', units: 'µg/m³', value: 9,
    kind: 'observation', averagingMinutes: 60,
  };
  ```

  Rows of the previous index contract (`scale`, `value` and `band` without
  `parameter`) draw no stations. A host using the reference source needs the
  `/api/air-quality` routes or its own providers, or should withhold the layer.
  `createEcccAirQualitySource` is removed from `./layers/air-quality` and
  `./layers/air-quality/source`, as are the AQHI helpers `./layers/air-quality`
  exported (`AIR_QUALITY_BANDS`, `AIR_QUALITY_PROVIDERS`, `airQualityBandById`,
  `airQualityColor`, `aqhiDisplayValue`, `bandForValue`, `bandRiskText`,
  `valueLabel`, `normalizeAqhiStations`, `normalizeAqhiObservations`). A layer
  source without provider definitions is read as one station network, and an
  empty list of them is refused. A layer's `requiresKeyId` may now be a string
  or an array of key ids, all of which the Layers row names.

  The US AQI rates each pollutant on the EPA's averaging period: PM2.5 and
  PM10 on the NowCast of their last 12 hourly means (two of the last three
  needed), ozone on the EPA's ozone NowCast over two weeks of hours (its
  surrogate when they are too few) and on the 1-hour rows from 0.125 ppm, CO
  on its 8-hour mean (six of eight hours), NO2 and SO2 on their 1-hour
  values, with SO2's 24-hour value above 304 ppb; a 24-hour SO2 rates on its
  own where no 1-hour value of its time is usable. Ozone's 1-hour mean and
  SO2's 24-hour value count only within three hours of the value they go
  with, and an hour above its fault ceiling counts as missing. A pollutant without its
  period gets no sub-index, and the station's details say why. A host's rows
  change meaning accordingly: one hourly PM row alone no longer gives an
  index (send the last hours for a NowCast), rows stating `averagingMinutes`
  1440 for PM or 480 for ozone and CO are rated as they are, and a PM, ozone
  or CO value without a stated period is not rated. Low-cost sensors (OpenAQ's
  `isMonitor` false, `monitor: false` on a host's rows) get no US AQI; the
  pollutant views keep them, their rows and details marked as sensors. Where
  two networks report one site, the AQI view pools their pollutants, each the
  freshest value, and names the network a pooled value came from; matching
  sites works across the antimeridian and near the poles. OpenAQ asks each
  sensor's hourly means at most once an hour, one view spends at most a
  quarter of the hourly request budget and asks less often while nothing new
  arrives in it, re-checking the stations it shows before their readings age
  out so a wide view holds a stable set, and only a refusal naming the key (a 401, or a 403 that
  says so) stops the key being sent.

- Moving layers no longer hold the globe at the display's refresh rate.
  Satellites, flights, military flights and vessels draw as often as their
  fastest mark in view moves on screen, about half a pixel a draw: never
  fewer than 3 draws a second, never more than 30. Following a contact draws
  at 30; steering the camera still draws at the display's rate. On a still
  camera the whole globe with flights went from 132 to 10 draws a second, and
  with satellites from 162 to 6. Placed flights replan spread over time (far
  or off-screen ones about every 4 s), a new report that moves one eases it
  there instead of jumping, and a tracked aircraft's trail head ends where it
  is drawn in that frame (samehkhamis, #1919).

- Merge the Satellites row's class chips and its list of counts into one pill
  per class. A class that is on shows its point colour, its name and how many
  are loaded; a class that is off shows only its name (Sameh Khamis,
  @samehkhamis, #1918).

- Icons keep their glyph when a stylesheet brings jQuery UI's `.ui-icon`
  rule into the page, as some browser extensions do on every site: it pushed
  each icon out of its box, leaving empty buttons (Sameh Khamis, @samehkhamis, #1917).

- Leave the clock at live when Play is pressed at live. Play used to jump to
  the start of the track and play the whole range from there; paused in the
  past it still plays from that time (samehkhamis, #1915).

- Stop restyling the whole page on every DOM change. Rules that checked
  `body:has(...)` now read classes on the page root that the components owning
  that state set, and the Intel HUD runs no timers and writes nothing while it
  is not displayed (samehkhamis, #1911).

- Color Fire Perimeters by how recently each area was mapped instead of by
  containment: each burned-area piece is yellow under 6 hours old, orange at
  6–24 hours, red at 1–3 days and dark red when older or of unknown age, with
  no line along the cuts between pieces. The legend counts fires by their last
  growth, the card adds "last growth … ago" and keeps containment, and
  `get_fire_perimeters` returns `last_growth`. A perimeter source now has one
  `getSnapshot` method, and `perimeterOptions: { inciweb: false }` turns off
  InciWeb links (gekh, #1910).

- The app opens with the loading screen's logo turning into the globe: the eye
  flies at you and opens onto the app as it grows, and the planet in the pupil
  becomes the real globe, which grows to the whole planet, turns and stops over
  your country, taken from the browser's time zone. The title's logo goes back
  to that view. A link to only a view plays it too, closing in on that view
  after the turn; a link that follows or selects something or opens Street Level
  photos, a link that cannot be opened, a Stories link, an embedded view,
  reduced motion and `?intro=0` open as before. The address keeps out of the
  flight, so a reload during it reopens on the view it ends at (gekh, #1909).

- With nothing selected, Context shows the place and local time in view,
  plus local weather and a radius for finding nearby items. Globe view
  shows loaded layer totals, and when all layers are off, Context can show
  last-known counts. Suggested Layers opens a filtered Data Layers list.
  The Bhote Koshi reconstruction keeps its dedicated evidence panel
  (manjunath22466, #1908).
- Keep the UI shell compatible with custom Intel HUDs that omit
  `setDisplayed()` (manjunath22466, #1908).
- Remove the sundial from Context. Globe view keeps the UTC clock, and the
  zoomed-in view shows daylight (manjunath22466, #1908).

- Vessels on the map are shaded sprites that show the view of the ship from
  where the camera is, instead of flat top-down hulls: each hull shape (the
  ten vessel kinds, a dredger and a pilot boat) is drawn from a sheet
  rendered from straight above down to the horizon, laid flat on the water
  along its course, so a ship seen at an oblique angle looks solid. A
  vessel keeps its kind's colour; aids to navigation keep their upright buoy,
  and a renderer without view sheets draws the flat hulls as before
  (Mazeyar Moeini Feizabadi, #1907).
- The vessel sprites keep each hull's true shape and grow to the vessel's true
  length up close, as aircraft do, so they meet the 3D models at the same size
  (Sameh Khamis).

- Far-away aircraft in Flights, Military Flights and Local ADS-B are shaded
  sprites seen from the camera's angle, so an aircraft seen obliquely looks
  solid. The TR-3B, airport vehicles, ground stations and Cockpit's far pips
  stay flat, as do aircraft on WebGL 1 or while the sprite sheet is unavailable
  (Mazeyar Moeini Feizabadi, #1903).

- Quantized-mesh terrain can supply its tiles through `fetchTile`, as `xyz`
  imagery does: Cesium still reads `layer.json`, schedules, cancels and
  decodes the tiles, and a `missing` tile draws its parent's terrain there
  (samehkhamis, #1902).

- A click on a camera's projected image or its view rays opens that camera's
  card with the camera's name and its latest frame when available, instead of a
  card for the drawn geometry (manjunath22466, #1901).

- Clearing the selected camera while Cameras is turning on now leaves the
  globe in place and the camera unselected (manjunath22466, #1899).

- Add receive-only HackRF One support to the Radio panel over WebUSB. The
  receiver works with broadcast FM and Local ADS-B at 1090 MHz, with live LNA,
  VGA and RF amplifier controls (musithang, #1898).

- A line can be drawn as several runs (`LineItem.breaks`, capability
  `lineBreaks`): the segments across its breaks are not drawn nor picked,
  and each run has ends of its own, so many lines in one style, such as
  many moving objects' trails, can be sent as one item; the Cesium renderer
  draws it, draped or not (samehkhamis, #1895).

- A line can show only the part of it within a span of the scene clock
  (`LineAgeFade.showMs`, capability `lineTimeWindow`): the renderer cuts it by
  time on the GPU as the clock moves, so a moving trail can be sent once as
  its whole track; the Cesium renderer draws it, draped or not (samehkhamis,
  #1894).

- Opening the phone Context tab with an aircraft tracked shows its card and no
  longer switches Contacts on (samehkhamis, #1893).

- Lines can fade with the age of their points (`LineItem.ageFade`, capability
  `lineAgeFade`), drawn by the renderer on the GPU on the scene clock, so a
  moving trail is not re-sent each frame; the Cesium renderer draws it, draped
  or not (samehkhamis, #1892).

- Cyclone advisories show the Joint Typhoon Warning Center's storms beside
  NHC's: the western Pacific, the Indian Ocean and the Southern Hemisphere.
  JTWC's 34-knot wind danger area is drawn where it publishes no cone, its
  cards say the regional centre's warning is the official one, and each storm
  now ages out on its own (samehkhamis, #1891).

- A voice or chat selection opens its card in the Context panel, as a click
  does, and a docked assistant panel steps down so the card shows; the reply
  stays until the next one (samehkhamis, #1890).

- Voice Cockpit entry no longer switches Contacts on; a request for a class
  such as a military helicopter finds the nearest matching aircraft itself
  and switches on only the layer it needs (samehkhamis, #1889).

- Live traffic works with TomTom keys that are only assigned the Orbis Maps
  traffic product: when TomTom refuses the key on the TomTom Maps flow tile
  endpoint (HTTP 403), the proxy uses the Orbis one and keeps it. A key both
  endpoints refuse now reads "TomTom key rejected" instead of "TomTom upstream
  unreachable", and stops spending the daily tile budget on retries (#1809).

- A plane that lands and is reported on the ground with no altitude stays on
  the ground, instead of hanging at its approach height until it takes off
  or its 3D model appears; its labels read "On the ground" (samehkhamis,
  #1877).

- On desktop the search dock sits above the World Timeline, which takes the
  dock's floor (Sameh Khamis, @samehkhamis, #1876).

- Weather imagery and shells say what they show (`shows`, such as
  `'clouds'`), so a renderer can tell such a layer apart; nothing draws
  differently (samehkhamis, #1875).

- Satellite clouds draw again in a built app instead of showing "Weather
  imagery unavailable": the weather shell read its texture limit in a
  parameter default, which esbuild compiles for older browsers into code that
  throws. A test now refuses the form under `src/` (samehkhamis, #1873).

- On a phone the search field is centred when no language picker sits beside
  it, instead of keeping the picker's room empty on its right (samehkhamis,
  #1872).

- Street Level's photo viewer settles every open and mount, draws one
  viewer at a time and states its view contract (manjunath22466,
  samehkhamis, #1871).

- A selected vessel or aircraft can be found again from its card: while it is
  off screen or has left its feed (the clock moved, or the view moved away),
  Find it flies back to it, looking it up where it was at the clock's time
  when the feed no longer has it (samehkhamis, #1870).

- The view scan now forbids any hand-written button, Material glyph,
  checkbox or range in the views, and any control built in script
  (manjunath22466, samehkhamis, #1869).

- Street Level's photo viewer is a Vue view with kit step buttons, and a
  provider switch always gets a fresh panorama canvas (manjunath22466,
  samehkhamis, #1868).

- An application can name the layers a bare address starts with
  (`startLayers` on `createApplicationControls`; none by default): they turn on
  without being saved as the user's own choice, and a link's own layers always
  win (samehkhamis, #1867).

- Tapping the search box or any other text field on an iPhone no longer leaves
  the page zoomed in: the page stays at its own scale and the map does the
  zooming (samehkhamis, #1866).

- The Bhote Koshi panel's buttons are kit controls, CINEMATIC's pressed
  state is Vue state, and its media cards are a Vue view (manjunath22466,
  samehkhamis, #1865).

- Space Missions', Contacts', Radio's, the RTL-SDR card's and key setup's
  buttons and glyphs are now kit controls (manjunath22466, samehkhamis, #1864).

- Draw's and Import's buttons and glyphs are now kit controls
  (manjunath22466, samehkhamis, #1863).

- The AI chat panel's and voice control's buttons and glyphs are now kit
  controls (manjunath22466, samehkhamis, #1862).

- Opening the bare address starts with the default layers again, instead of
  bringing back the last session's: a link still restores everything it
  carries, so clearing the address always resets the view (samehkhamis,
  #1861).

- The Cockpit HUD's buttons and glyphs are now kit controls, and its rim
  pointers are hidden from screen readers (manjunath22466, samehkhamis, #1858).

- Wheel and trackpad zoom no longer freeze below 150 km while an aircraft or
  vessel icon is under the centre of the view: icons drawn over depth write a
  depth of exactly 0, which the camera's depth pick ignores (asturksever, #1857).

- The small views' buttons and glyphs (locale picker, phone tabs, globe
  actions and compass, News and rail cards, credits, the Omnibar guide's
  rings and others) are now kit controls (manjunath22466, samehkhamis, #1856).

- The command dock's and Context's buttons and glyphs are now kit controls,
  and the style buttons say whether they are pressed (manjunath22466,
  samehkhamis, #1855).

- The remaining selects, pressed toggles and close buttons in the views are
  kit controls, and a test now keeps every view that way (manjunath22466,
  samehkhamis, #1854).

- The Stories views' buttons and Explore's filter checkbox are now kit
  controls, with the same look and behaviour (manjunath22466, samehkhamis,
  #1852).

- The Layer Finder's buttons and glyphs are now kit controls, with the same
  look and behaviour (manjunath22466, samehkhamis, #1851).

- The entity card's buttons and glyphs are now kit controls, with the same
  look and behaviour (manjunath22466, samehkhamis, #1850).

- The Visual panel's buttons and glyphs are now kit controls, with the same
  look and behaviour (manjunath22466, samehkhamis, #1849).

- The welcome card's buttons and glyphs are now kit controls, with the same
  look and behaviour (manjunath22466, samehkhamis, #1848).

- The Omnibar's mic, suggestion strip chips and glyphs are now kit controls,
  with the same look and behaviour (manjunath22466, samehkhamis, #1847).

- The Omnibar's guided walk is now a single-file component with the kit's
  close and buttons, and a walk started while the page is still drawing no
  longer fails (manjunath22466, samehkhamis, #1846).

- The Québec CCTV camera window and its map marker are now a single-file
  component with the kit's close and buttons, and the window's labels follow
  the language at each update (manjunath22466, samehkhamis, #1845).

- The data credits line and its list are now a single-file component. The
  close button is the kit's, and a focused link keeps focus when the list
  redraws (manjunath22466, samehkhamis, #1844).

- The Data Library and scene sharing dialogs are now one kit component,
  `UiDialog`. A scene sharing dialog the browser closes on its own now
  cancels through its owner, so the next share is not blocked, and a late
  close event no longer shuts a dialog opened again since (manjunath22466,
  samehkhamis, #1843).

- The Visual panel's toggles, the voice settings, the Data Library's
  "available only" box and the welcome screen's "Don't show this again" are
  now one kit component, `UiCheckbox`, with the same look and behaviour as
  before (manjunath22466, samehkhamis, #1842).

- The Context panel search and the Layer Finder search are now one kit
  component, `UiSearchField`, with the same look and behaviour as before
  (manjunath22466, samehkhamis, #1841).

- Every close, dismiss and clear button in the views is now one kit
  component, `UiCloseButton`, with the same look and behaviour as before
  (manjunath22466, samehkhamis, #1840).

- The Vue kit's button, chip, badge, empty state and segmented control now
  carry Core's standard looks, so controls can be built from the kit without
  restyling them; nothing in the app changes look (manjunath22466,
  samehkhamis, #1839).

- "Villages near" a name picks the place of that name in view over a far
  bigger namesake, a place lookup reads the detail tiles within 500 km at
  most, and rebuilding the places pack never leaves it half removed
  (manjunath22466, samehkhamis, #1838).

- Keep the left and right panel rails clear of obstacles across the middle
  of a short window, such as the World Timeline or a card: both rails put
  the panels on the side with more room, whatever order the obstacles come
  in (manjunath22466, samehkhamis, #1837).

- The delayed-live aircraft icon test holds the clock still while it compares
  drawn and read positions, so it no longer fails on a busy machine
  (samehkhamis, #1836).

- Icons drawn over depth (aircraft, vessels) no longer vanish for a frame now
  and then in dense far-away clusters: they sit just past the near plane instead
  of exactly on it, where rounding could discard them (samehkhamis, #1835).

- Renderer contract: a timed imagery source can be `decoded` (the
  `imageryDecoded` capability), tiles the application makes itself and hands
  over as finished images, slot by slot; the Cesium renderer draws each slot
  as an imagery layer of its own, and the check `globe.imagery.decoded` covers
  it (Sameh Khamis, #1834).

- Keep the HUD's bottom corners, the Omnibar dock and the corner row clear of
  the map credits at every desktop width, also right to left and when the
  credits wrap onto several lines; and carry Sonar with the Minimal HUD layout
  in share links and scene shots (manjunath22466, samehkhamis, #1833).

- The fire layer's marker stand-in can set how far the camera stands from a
  fire it draws (`focusRangeM`), and a world focus request may carry its own
  range (samehkhamis, #1832).

- The Omnibar reads more lines the way they are meant: a country named with
  "and" stays whole ("flights near Trinidad and Tobago"), places show as they
  were typed, "hide everything except flights" switches off every other
  layer that is on, "remove flights from the map" and a doubled verb are
  understood, a grid reference after "near" is the place, and a layer word
  that begins a name ("Fire Island") no longer offers a plan to the rest of
  it (manjunath22466, samehkhamis, #1831).

- More private text typed into the Omnibar or Location search stays off the
  place service: emails spelled out or spaced, IP addresses, wallet recovery
  phrases, door, alarm and lockbox numbers, codes after their labels,
  document and ID numbers, SSNs, more API token shapes and codes in links.
  More real places get through: "Boise ID 83702", house numbers in the
  order their country writes them, addresses of up to ten words, and long
  questions for Ask GEV (manjunath22466, samehkhamis, #1830).

- Space Missions going off no longer acts on a launch hovered, selected or
  replayed meanwhile, and Satellites keeps the state it was saved with when
  it is still busy (unless it was switched on or off by hand meanwhile); a
  Satellites setting changed during a mission, such as a place search ending
  tracking, is kept when the mission ends. A click on a mission label is a
  click on the card on top, so no layer selects, turns on, flies to or opens
  the link of what lies under it; in the cockpit a mission chosen by its
  label, its dot or the row's arrows is selected without moving the camera
  (manjunath22466, samehkhamis, #1829).

- The fire layer takes a stand-in for its markers (`setMarkerStandIn`), for an
  application that draws the same detections another way: the markers,
  heatmap and ambient cards hide, and a click on a fire the application draws
  selects it and moves the camera to it, with its card, as a click on its
  marker does (samehkhamis, #1828).

- Replace the first-run launcher with a three-step welcome: an introduction to
  the modes, where to start (Space Missions, Environmental or Explore
  manually), then quick tips and links. The Live Contacts starting choice is
  gone. GEV Stories opens in the app from the last step, and a light tint (no
  blur) sits over the globe while the card is up (manjunath22466, samehkhamis, #1827).

- Space Missions moves out of the Context panel into its own right-rail panel,
  with its own tab on phones, and becomes an ordinary layer. It no longer
  switches other layers off or refuses them while it runs, and Context leaves
  it and Satellites alone, so it runs beside Contacts in either order
  (Contacts no longer switches Satellites off). On desktop, opening Context or
  Space Missions collapses the other. Mission labels on the globe are
  clickable and select their mission, even where they sit over aircraft or
  ships, and picking a mission on the globe opens the panel. The Data Layers
  row gets previous and next mission controls. Share links keep the panel
  open or closed (a short link made from an older long link, which does not
  mention the panel, is two bytes longer), voice can open it, and Cockpit
  folds it away like the other map panels. An explicit user or voice
  Satellites off request made after Space Missions was switched on ends it
  and keeps Satellites off afterwards; scene, story, preset and other
  programmatic Satellites changes leave Space Missions running
  (manjunath22466, samehkhamis, #1826).

- Remove the Cyber HUD layout and keep its sonar as a visual style. Display >
  HUD > Sonar turns it on over Tactical or Minimal; it is off by default and
  ON reveals its five sliders. Share links, scenes and saved views that name
  Cyber open in Tactical with Sonar on, links and scene shots carry Tactical
  with Sonar the same way, and the `set_cyber_sonar` voice action works under
  any layout. A newer Sonar choice takes precedence over a pending share-link
  restore. From 1200px wide the command dock and World Timeline sit 74px up,
  the map attribution sits on the Power Up baseline, and the coordinates start
  level with the bottom-right readout instead of overlapping the attribution
  and Power Up (manjunath22466, samehkhamis, #1825).

- Add the Omnibar: one field for places, coordinates, map items, layers
  and commands, with a strip of nearby places, guided walks through the
  real controls (found by everyday wording such as "how do I change the
  map style"), plans such as "go to Austin and show flights", and Ask GEV
  for questions. On desktop the dock rises to a bar above the bottom with
  the map credits below it on the Power Up row, World Time hides while
  suggestions or chat are open, and the dock's Location and Visual trays
  and the HUD's mode readout give way to the Omnibar and the Visual panel.
  Phones get the field too, with the HUD readout under it on short
  screens. The last 20 places you went to from the Omnibar are kept in
  this browser (`localStorage` `gev:omnibar:recent-places`)
  (manjunath22466, samehkhamis, #1824).

- The fire layer module exports the FRP and Confidence filter its markers use
  (`filterFires`, `DEFAULT_FIRE_FILTER`), so an application that draws the same
  detections another way can apply the same filter.

- The fleet model set and its loader, the aircraft and vessel model
  resolvers, the icon-to-model handover distances, model lighting and part
  posing, and the vessel hull sprites are part of the package's public entry
  points as `gods-eye-view/fleet`, with declarations, so contacts can be drawn
  exactly as the Flights and Vessels layers draw them (Sameh Khamis,
  @samehkhamis, #1820).

- Place suggestions keep more private text to the browser (a capital
  after "@", keys after "=" or in quotes, letter codes after a code label,
  phone numbers that looked like a postcode), and a house is suggested by
  its number and street (manjunath22466, samehkhamis, #1819).

- Read a typed search line into places, layers, actions and questions,
  and pick what Enter runs, ready for the search bar; coordinates after
  "go to" are flown to, and text that may be private never leaves the
  app (manjunath22466, samehkhamis, #1818).

- An aircraft feed can mark estimated positions (`estimatedByIcao` beside state
  vectors, `estimated: true` on a readsb-style row). Such a position still
  places the aircraft, but stands in on the tracked trail only until the next
  received one, so oceanic trails no longer zigzag (samehkhamis, #1817).

- Bundle a pack of 137,662 smaller Wikidata settlements (1,000 to 14,999
  people, CC0) in 5° tiles, read only for the tiles a lookup touches, so
  nearby places and small places by name can be found without a place
  service (manjunath22466, samehkhamis, #1816).

- An application built with `createApplicationTools` can leave the Data Library
  out with `library: false`: no catalog is asked and no Browse button is drawn
  (samehkhamis, #1815).

- The place suggester asks Photon for candidates while a place is typed: at
  most one request every 500 ms per tab, none for a minute after a refusal
  or a failed request, and never text that may be private (an email address,
  long numbers, an IBAN shape, a password, PIN, token or key). An empty
  `PHOTON_URL` turns it off along with the place search. The search box that
  uses it follows (manjunath22466, samehkhamis, #1814).

- An application can ask the Data Library's catalog with its own fetch
  (`createApplicationTools({ library: { fetchImpl } })`), for a server that
  wants the application's credentials on its library routes (samehkhamis,
  #1810).

- Zoomed out, a CCTV ground cell with two or more cameras is now one round
  marker with a camera icon and the count (`999`, `1.7K`, `12K` in every
  language). It grows with the count, merges with markers it would overlap,
  takes in a lone camera right beside it, and zooms in on click until the
  group splits. Idle cameras and markers are green. The active camera stays
  amber and video cameras violet. Cameras on one mount draw side by side, and
  a camera the terrain height service never answered for stands on the drawn
  terrain (gekh, #1808).

- The Data Library's proxy is a fetch handler any server can mount
  (`createLibraryHandler`, `sources/library`). A server can hide catalog
  entries or route browser-direct ones through its proxy, view-bounded entries
  ask it for a grid-snapped box, answers are cacheable for `cacheSeconds`, and
  an application can fetch library tiles and datasets through its own cache
  (`createApplicationTools({ library })`) and offer only what the server's
  catalog names, nothing while it does not answer (`requireCatalog`). Tile
  paths and view boxes have one spelling, and partitioned reads can be capped
  per process and per request (samehkhamis, #1807).

- Renderer plugins can hand the application their own engine (`ApplicationHooks.engine`,
  Cesium's is `{kind: 'cesium', viewer}`) for drawing beside the contract
  (samehkhamis, #1806).

- The world timeline's speed control names its real-time speed **Real-time** instead of `1×`, beside `1 min/s`, `1 h/s`, `1 d/s` and `1 wk/s` (Sameh Khamis, @samehkhamis, #1805).

- `gods-eye-view/sources/places` also exports `normalizeOsrmSteps`, so a route
  proxy outside Core's dev server can serve the same turn-by-turn steps the
  Directions layer asks for with `steps=1`.

- Clicking a shot row anywhere (its number, title or summary), or pressing
  Enter or Space on its title, now goes to the shot, as LOAD did; the LOAD
  button is gone. In its place, up and down arrows swap the shot with its
  neighbour, saved with the project (Sameh Khamis, @samehkhamis, #1803).

- Bike Share marks every covered city on the globe above the height its
  stations draw at; clicking a city's marker flies down into it
  (samehkhamis, #1802).

- The title logo goes back to live at the starting view: the clock goes live
  and the camera flies to where the app started (`homeView` of
  `createApplicationControls`, the start view unless given) (samehkhamis,
  #1801).

- Pass the host's live placement the ground under each aircraft (`groundM`),
  where the layer already knows it, so landings can be judged above the ground
  (samehkhamis, #1800).

- Draw a feed's airport vehicle as a vehicle only while it drives on the
  ground, and stand a ground station on the ground whatever height it reports
  (samehkhamis, #1799).

- Selecting or tracking a contact no longer recolours it: a tracked aircraft's
  icon and 3D model keep the colours they have untracked (no cyan, or lighter
  amber in Military Flights), a selected vessel or aid to navigation keeps its
  type colour instead of turning white, and a tracked satellite's dot keeps
  its class colour instead of turning yellow. An emergency stays red while
  tracked (samehkhamis, #1797).

- Draw civil aircraft with their own class and model from the first fix when
  the snapshot sends a type (`typeByIcao`), instead of as an airliner until
  the type lookup returns (samehkhamis, #1796).

- The followed aircraft's trail runs to where the aircraft is drawn when an
  application places live contacts, instead of ending far behind it, and its
  head no longer drops out after the page loads (Sameh Khamis, @samehkhamis, #1795).

- Keep a tracked or emergency aircraft model's paint visible: its tint now
  mixes in instead of multiplying, which drew red models black under the
  cyan tracked colour (samehkhamis, #1794).

- Show the reported ground speed in the flights and military panels while an
  aircraft's placement waits for its next report, instead of 0 m/s
  (samehkhamis, #1793).

- Fix the model parts conformance check timing out while a part spins: it
  waits for drawn frames instead of a settled scene (samehkhamis, #1792).

- Let AIS vessels turn on and off again when their feed fails; the live
  position load no longer passes the poll's answer to `enable()`
  (samehkhamis, #1790).

- Ship the fleet models with named parts: rotors, propellers, landing gear and
  doors on every aircraft, helicopter, vessel, ground vehicle and transit
  model, so renderers that draw model part state can spin, pose or highlight
  them. Stowed gear and closed doors are built hidden, so models look as
  before without it (samehkhamis, #1789).

- Draw contacts by kind: aircraft icons share one size, helicopters turn a
  three-frame rotor while airborne or moving, ADS-B ground vehicles get one
  amber sprite and ground stations one mast, and vessels get hull sprites by
  type plus one buoy. Going back to live keeps contacts on screen and replaces
  them by id instead of emptying the map, and 1 min/s playback no longer
  stalls waiting for positions. Cesium models move their parts (rotors,
  propellers, gear, doors) from the optional model part state (samehkhamis, #1788).

- Keep an application's Cockpit subject steady. A subject whose entry frame
  gives a height stands there until a later frame or the floor under it gives
  another, so the view no longer ends while the floor loads. The camera keeps
  up when the browser draws few frames: updated every frame at 5 frames a
  second, it used to fall 700 m behind a 30 m/s subject in a minute. A
  provider's Live Signals rows change where they stand, their tone included,
  and rows it drops leave before new ones come in, so a changing ETA or a
  replaced row no longer pushes a steady warning off the list. Progress labels
  give CJK, kana and Hangul names the width they need. Labels, entry face and
  look keep their last good words when a later read fails
  (German, @gekh, #1787).

- Fix application Cockpit rides on Rail trains and Transit vehicles: a held
  parked vehicle no longer leaves its icon under the view, turning Transit off
  ends a hold, a view waits for the ground instead of standing on the
  ellipsoid, and GPS jitter at a platform no longer turns a ride around
  (German, @gekh, #1786).

- Aircraft, vessels, transit and rail vehicles draw as 3D models only within
  3 km of the camera, at their true size, and as icons farther away; Proximity
  and All use the same distance and differ by how many models they allow.
  Deselecting a plane drawn as a model no longer flashes its icon for a second
  before the model returns (Sameh Khamis, @samehkhamis, #1785).

- Make earthquake discs and magnitude labels selectable, with magnitude, USGS
  class, depth, location, time and source details. Labels also fly to the quake;
  the selected disc shows a fading gradient and bounded contour animation. A
  drag ending on a quake does nothing. The card or label painted on top now
  takes a click in every layer: what is drawn under it neither acts nor loses
  its selection, and the Context panel names nothing there
  (Manjunath, @manjunath22466, #1781).

- Launches and satellites stop holding the world clock after they are
  destroyed, so an application started again in the same page no longer keeps
  the old one in memory (Sameh Khamis, @samehkhamis, #1778).

- Switch the base map through the globe port on Cesium as well: Google 3D
  turned off is kept and shown again without reloading, Esri reaches its
  deepest level with the parent's imagery where it has none, and keyless
  terrain that does not answer falls back to the flat ellipsoid (Sameh
  Khamis, @samehkhamis, #1775).

- Preview what Context's card shows: a flight's photo, its route on a small
  globe, its fleet model turning and the view from its cockpit; a vessel's
  photo; and the ground beneath a satellite, with its altitude and speed
  graphed (manjunath22466, samehkhamis, #1774).

- Rebuild Context around one card for whatever is picked (facts, route,
  weather, local news and what is nearby) and a description of the view when
  nothing is; Contacts, Space Missions and Radio stay in it, and the Labels
  and 3D aircraft settings move into its Properties tab while their layers
  are on (manjunath22466, samehkhamis, #1773).

- Draw the ISS as NASA's 3D model of the current station when the camera is
  near it, its moving parts following computed rules: the solar arrays and
  radiators by the Sun, the Ku-band dishes toward the relay satellites, the
  robotic arms in an illustrative sway. The model draws through the renderer
  contract, whose model items gain `nodes` for a model's moving joints
  (Itallo Brandão, @IMBrandao; Denis Groshev, @ZloyS, #1767).
- Draw China's Tiangong station as a 3D model up close, the second station
  after the ISS: an original model of the T configuration with a Shenzhou
  forward and nadir and a Tianzhou aft, its wings following the Sun, its
  antenna aimed at the Tianlian relay satellites and its two arms swaying for
  illustration (computed values; China publishes no telemetry). The model
  stands in for the dots of the entries docked to it (Denis Groshev, @ZloyS,
  #1767).
- Add a STATION section to Context while a space station is selected on the
  map: Automatic says where the moving parts' angles come from, Manual offers
  Sun positions, array and radiator folding as a labelled demonstration, dish
  aim and the arms joint by joint, and Zoom brings the camera to the station.
  Selecting a module or a docked vehicle offers it as selecting the station
  does (Itallo Brandão, @IMBrandao; Denis Groshev, @ZloyS, #1767).
- Let the ISS model's solar arrays, radiators and Ku-band dish take their
  real angles from NASA's public ISSLive telemetry. Off by default: set
  `ISS_TELEMETRY_ENABLED=1` and the server relays the feed over one
  connection, open only while the model is on screen; without signal the
  joints keep their computed rules (Denis Groshev, @ZloyS; Kevin Rajan,
  @kvnloo, #1767).
- Add a LIVE section to Context while the ISS is selected: NASA's two live
  streams (exterior cameras; live video with space-to-ground audio), stepped
  with arrows, in YouTube's embedded player. Nothing loads until you press
  Play, under a line saying YouTube sees your IP address, and collapsing the
  section stops it. In the Cockpit the same stream is the briefing's fourth
  page, LIVE (Itallo Brandão, @IMBrandao; Denis Groshev, @ZloyS, #1767).
- Ride a space station in the Cockpit from views on its model instead of
  the straight-down picture: Nauka, Zarya, Poisk, the Cupola, Kibo and a
  docked vehicle on the ISS; Tianhe, Wentian, Mengtian and a docked vehicle
  on Tiangong. Two arrows step through them, the readout describes the module
  each view is from, and leaving selects the station (Denis Groshev, @ZloyS,
  #1767).
- Let a click on a mapped installation's label box select the site, as a
  click on its 7 px dot does: from orbit the label is what a click lands on.
  The label takes a click only where nothing else is drawn under it, so an
  aircraft or vessel under a base's label stays selectable (Denis Groshev,
  @ZloyS, #1767).

- A grounded aircraft turns from its icon into its 3D model as soon as the 3D tiles under it have loaded. Tiles still streaming no longer count as a failed ground sample, so after a pan the models no longer appear late and in batches, up to half a minute after the view settled.

- Playing the world clock away from live now draws at the display's own refresh rate instead of at most 60 FPS.
- Vessels following a playing clock are moved again once the fastest would have moved half a pixel on screen, at least once a second, and at once when the camera moves or zooms. Before, every drawn vessel moved every frame by a fraction of a pixel, which took most of each frame with thousands of vessels in view.

- A civil or military aircraft whose feed sends neither a ground track nor a true heading now faces the way its newer positions went, instead of north, so a taxiing aircraft no longer appears to move sideways or backwards. An older position from another feed, or position noise on a parked aircraft, never turns it.

- While anything moves (layers in motion, the camera, a followed contact), the globe now draws at the display's own refresh rate instead of a fixed 60 frames a second. A parked scene still ticks at most 60 times a second. Waits that counted frames (a followed contact's first position, a shared follow view, a trail's temporary copy) now count drawn time, so they last the same at any refresh rate. Screen marks over a followed contact fade out over the same time at any refresh rate.

- GNSS Integrity bins aircraft into H3 resolution-4 hexagons, the grid
  gpsjam.org uses, and draws each as its hexagon instead of a 0.5° square. As
  on gpsjam.org, every hexagon with an aircraft is shown: the three-aircraft
  minimum is gone, and discounting one bad aircraft remains the only
  small-sample guard. Cells are keyed by their H3 index and carry their centre
  and boundary.

- Search reads coordinates written the other common ways, with no geocoder
  or key: degrees, minutes and seconds (`40°26'46"N 79°58'56"W`), UTM
  (`18T 585628 4511322`), MGRS (`18T WL 85650 11369`) and full plus codes
  (`849VCWC8+R9`). Before, these went to the geocoders, which matched them
  to some place by name or found nothing. Like decimal degrees, a query
  either reads exactly or goes to the geocoders as before.

- Flights, military flights and vessels move back as smoothly as they move on.
  A source whose snapshots at a time carry each contact's own fixes either
  side of it (`timeline.spanMs`, record `fixes`) lets a seek or a drag back
  within those fixes move every contact along its track, with no blank and no
  wait; the step there then loads in place of every contact. A contact is not
  drawn more than a minute before its first fix.

- A weather feed that supplies its own tiles can name how deep they go for
  each product (`frameMaximumLevel`). Global satellite clouds are then drawn
  from those tiles to that level instead of from one 2048 × 1024 image, so
  they stay sharp when zoomed in; radar and the other tiled products take the
  named level too. Without it, clouds keep the single image and level 3.

- Move vessels every frame. Vessels between fixes, and live vessels a host
  placement places, were redrawn at most every 250 ms with a frame asked for
  once a second; they are now redrawn every frame, and the next frame is asked
  for once the fastest drawn vessel will have moved half a pixel on screen
  (Sameh Khamis, #1747).

- Move satellites every frame. Points were propagated once a second and held
  still in between, so at 1 min/s they jumped about 45 px a second; each now
  glides from its last SGP4 sample (position, velocity, gravity and its rate
  of change) to the world time, resampled every second and whenever time
  moves 30 s from it, within about 10 m of SGP4 (Sameh Khamis, #1746).

- Timeline marks have labels. Hovering a tick shows its label (a launch's
  mission name, or an earthquake's magnitude and place, such as
  `M6.4 · 113 km SSE of Lata, Solomon Islands`), and a tap on or within 6 px
  of a tick goes exactly to its mark rather than to the point tapped; a tap
  elsewhere and a drag work as before. The arrow keys still step from mark to
  mark, and the handle then tells the mark's label with the time to screen
  readers and shows it over the track while focused. A layer's world clock
  coverage may give each mark as `{ time, label, id, kind }` as well as a
  bare time. `worldClock.coverage()` keeps `marks` as the sorted times and
  adds `markDetails`, the merged marks themselves, merged on their whole
  label; a label longer than `WORLD_CLOCK_MARK_LABEL_LENGTH` (60 characters,
  exported from `gods-eye-view/time`) is then cut, ending in `…`, never
  splitting an emoji. A zoom or a pan clears the hovered label, and a label
  is never wider than the track (samehkhamis, #1745).
- The timeline marks only events: launches, and earthquakes of magnitude 6
  and up while the Earthquakes layer is on (about one every two days
  worldwide). It no longer draws a tick for every weather frame, which came
  every few minutes and made the track a wall of dashes; the weather frames
  still set the time the timeline covers, and Play still waits at each next
  frame until it loads. With no mark ahead, the arrow keys step along the
  track. The map still draws every earthquake, and an earthquake layer never
  widens the timeline beyond its strong quakes' own times. The Earthquakes
  layer registers with the world clock (`gods-eye-view/time`) once it is
  initialised, and has time to show only while on;
  `gods-eye-view/layers/earthquakes` adds `EARTHQUAKE_MARK_MAGNITUDE`,
  `earthquakeMagnitudeTitle`, `earthquakeMarkLabel` and `earthquakeCoverage`.
  A weather row's `step` param goes to the previous or next weather frame
  (samehkhamis, #1745).
- The main timeline is the only time control. The Weather panel no longer
  has a slider, step buttons, Latest or Play of its own; it shows the frame
  time instead: the newest frame and its age while live, the timeline time
  alone at a past time; while live it shows the newest frame even when the
  products are suspended (reduced motion, a hidden page, no imagery host).
  The timeline's Play runs the world clock at the chosen speed for weather
  too, stopping at each next frame until it loads, rather than stepping the
  observed frames every two seconds and going round from the last to the
  first. A weather row's `play` and `latest` params move the world clock as
  the timeline does: `play` runs at the timeline's chosen speed, from the
  start when live or at the end, and does nothing while every product the
  row shows is suspended or while there is no time to show. The world clock
  keeps a chosen rate while paused and live (`goLive()` no longer sets it
  back to 1), so any play runs at it, and the timeline's speed shows the
  clock's rate whoever set it (the nearest offered speed for another rate).
  A weather layer made without a weather clock leaves the world clock alone
  until it is first enabled, does nothing once destroyed, and destroying it
  leaves the world clock's time where it is. **Breaking:** the catalog's
  `weatherClock` (`gods-eye-view/application/layers`) no longer has
  `setTarget`, `step`, `latest`, `play`, `pause` or `togglePlay`, its state
  no longer has `playing`, and it no longer attaches itself to the world
  clock as a driver; move time with the world clock (`gods-eye-view/time`,
  also `weatherClock.world`) instead (samehkhamis, #1745).

- A weather source can name its provider for each product with
  `sourceName(kind)`; the Rain radar, Lightning density and Satellite clouds
  rows show it until a manifest names its own, instead of always saying NOAA
  nowCOAST (samehkhamis, #1744).

- Bundle 31,827 cities from Wikidata (CC0) for offline place lookups: the
  nearest city, the cities around a point and a city by name, matched without
  accents (manjunath22466, samehkhamis, #1743).

- Let an application that composes Core use its translator and word Core's
  messages its own way. The `./i18n` entry exports `t`, `tn`, `msg`,
  `translateKnown` and the number and date formatters, and
  `setMessageOverrides({ en: {…}, de: {…} })` shows the application's text for
  any catalog key, in the active locale or else in English (samehkhamis,
  #1741).

- Add a search and a filter (On / Off and category) to the Data Layers panel,
  matching layer names in the UI language, and a section index down its side
  that jumps to each group (manjunath22466, samehkhamis, #1740).

- Give the desktop cockpit the main page's side rails: Data Layers alone on the
  left, and Display and Radio as a right rail that opens one panel at a time
  beside it, at the same height, with Contact and Live Signals restyled to
  match (manjunath22466, samehkhamis, #1739).

- Group the Visual panel into Look, Map source, Overlay and Effects with a
  Reset at its foot, and add a Scope opacity slider (50–100%) that share links
  carry when it is below full; Reset keeps the HUD layout, and the HUD gets
  shadows when Scope is off (manjunath22466, samehkhamis, #1738).

- Let a host application decide where live contacts are drawn.
  `createApplicationCatalog({ placement })` takes a placement provider whose
  `layer(kind)` hands Flights, Military Flights, AIS Vessels, Transit and Rail
  a `place(id, wallMs)` (and optionally `observe(id, fix)`, `forget(id)`):
  each layer tells it every live fix it accepts and draws a contact where it
  places it. Without one, or for a contact it does not place, every layer
  moves as before (samehkhamis, #1737).

- Fix three time readings on the world timeline. A scrub near now goes live
  only within two minutes of now, however long the track: with a layer whose
  source covers years, any time in the last few weeks used to snap to live.
  Fire cards and fire details count a detection's age from the end of the
  24 hours shown, and from now only when live, so a window that ended months
  ago reads "new 3h" rather than "new 105d". Weather and satellite cloud
  frames stay shown, and the latest reads late, for at least one and a half
  of the feed's own frame spacings, so a feed whose frames come an hour apart
  no longer goes blank for half of every hour (samehkhamis, #1736).

- Move Visual to the left rail, after Data Layers, Utilities and Authoring, and
  lead the right column with Context; an open Context or CCTV panel takes the
  column's full height. A switch in each panel header moves that side's panels
  over their rail to the screen edge, and the scroll wheel at a screen edge
  steps through that side's panels (manjunath22466, samehkhamis, #1735).

- Draw transit vehicles as their kind, not one of five: trolleybuses, cable
  cars, funiculars, gondolas and monorails are modes of their own, with their
  own icon, colour, card word and fleet model. A vehicle record may carry its
  route's GTFS `route_type` (`routeType`), which settles its mode before the
  feed's route hints and picks the finer model (a coach for 200, a high-speed
  set for 101). Prague's trolleybuses and Petřín funicular, and Bucharest,
  Cluj and Turin's trams, trolleybuses and metro lines, now read as such from
  the route ids in each operator's routes.txt. Le Havre's funicular, which its
  routes.txt types as a bus, is a named correction that outranks the route
  type (samehkhamis, #1734).

- Draw aids to navigation as buoys instead of ships: a buoy, beacon, RACON,
  light or mark from the vessel feed (or any AIS station numbered 99MIDxxxx)
  is now the fleet set's buoy of its IALA mark (cardinal, port or starboard
  hand, safe water, isolated danger or special mark), standing still with no
  heading, and its icon is a disc rather than a chevron. Its card and readout
  show its kind of mark with no speed or heading. AISStream now subscribes to
  aid-to-navigation reports and names each by its kind of mark and its full
  name; the feed lists every ship ahead of any aid, and `vessels_in_area`
  counts ships only. A virtual aid (a mark broadcast where nothing physical
  stands) keeps its disc, is never drawn as a buoy, and its card says it is
  virtual; vessel sources may mark any record `virtual` (samehkhamis, #1733).

- An aircraft that reports no ground track (parked or taxiing, from adsb.lol
  or a local receiver) now faces its reported true heading instead of north,
  so one taxiing south no longer looks like it is moving backwards
  (samehkhamis, #1732).

- Draw aircraft models in their own mesh colours instead of a 94% flat
  white (amber for military) over the model; the tracked and emergency
  colours now tint the mesh without hiding its paint (samehkhamis, #1731).

- Draw airport ground vehicles as real shapes instead of stacked boxes: the
  car is an operations SUV, the van a high-roof panel van, the fire truck an
  airport crash tender with turrets and the pushback a low tug with a glazed
  cab, all on the ground at their built size (samehkhamis, #1730).

- Draw airport ground vehicles and ground stations as what they are instead of
  the generic plane. An airport vehicle (type `ZVEH`) is a fire truck, pushback
  tug, van or car by its callsign, a ground station (`GRND`) is a new 11.8 m
  radio mast, and one with no altitude stands on the ground instead of at the
  10 km airborne default (samehkhamis, #1729).

- Stories: GEV scenes told as stories on the live globe. A Stories button
  opens Explore, a feed of the scenes GEV ships and the person's own (saved
  from AUTHORING, or drafts) with a pin each and an idle tour between them; a
  story plays with chapters, key moments and its data sources, and Close puts
  the person's view, clock and layers back. Play after a pause, a seek or a
  paused story link goes on from that exact moment. AUTHORING gains
  THUMBNAIL, topic tags and SAVE TO STORIES
  (Manjunath, @manjunath22466; Kevin Rajan, @kvnloo; #1724).

- Collapse the CCTV panel when the layer is switched off. It stayed open with
  an empty frame and a meta line that still described the last camera; the
  meta line of a disabled layer now reads the catalog count. Contacts, Space
  Missions and Clear selected data layers leave the panel as it is
  (asturksever, #1723).

- Satellite clouds on the 3D Tiles map apply their transparency in the shader
  instead of rewriting each image on the page, and changing the cloud filter
  strength no longer builds a new image (mazy1998, #1721).

- The Wind server no longer blocks every other request while it decodes a
  forecast. Decoding runs on a worker thread. A refresh used to block the
  server for 40 to 160 ms, and up to about 1 s when every feed refreshed at
  once. Now it blocks for a few milliseconds. Choosing an overlay after wind
  has loaded fetches only the forecast index and the overlay's field while
  the forecast file is the same (mazy1998, #1717).

- Draw a vessel whose feed sends no length at its ship type's typical size, so
  a cruise ship or container ship no longer shows as its type's smallest model
  (samehkhamis, #1715).

- Draw every 3D model from the project's procedural fleet set: 121 models
  (about 2 MB, MIT like the code) chosen per vehicle by type and drawn life
  size, replacing the eight third-party aircraft models. Flights, Military
  Flights and Local ADS-B pick a model by ICAO type, class and emitter
  category; Vessels, Transit and Rail now draw models too, under the same 3D
  toggle and distances, a ship at its AIS length and beam and a tram, bus or
  train in its mode or category colour. The whole set loads once when a layer
  starts (samehkhamis, #1714).

- Satellite clouds prepare each cloud image about twice as fast, on the globe
  and on 3D Tiles (mazy1998, #1713).

- The AIS vessel store no longer walks every vessel for each position message.
  Expiry runs on the existing 15 s tick and the cap evicts in update order.
  Static data, which used to pile up without a bound, now expires with its
  vessel and is otherwise capped at 50,000 entries, so a vessel heard again
  after 30 minutes silent shows its type and destination only from its next
  static report (mazy1998, #1712).

- `/api/firms` reuses one serialised response for requests that would get the
  same payload instead of rebuilding the whole fire set each time, and gzips it
  for clients that accept gzip. `gods-eye-view/sources/firms-csv` now exports
  `trailing24hWindow`, the trailing-24-hour filter with the span over which its
  result holds (mazy1998, #1711).

- A CCTV camera showing stills no longer keeps the scene rendering 60 times a
  second: the scene redraws when a new image reaches the monitor plane. A video
  feed keeps the scene rendering only while it plays (mazy1998, #1710).

- Shorten the hitch when the Radio directory loads from about 450 ms to about
  180 ms. A station's tags and categories are worked out once instead of for
  every category check (mazy1998, #1709).

- Live Flights aircraft at cruise altitude skip the ground lookup when their
  position is dead-reckoned, and the lookup for the rest formats no numbers
  (mazy1998, #1708).

- Shorten the pause when Submarine cables is switched on from about 0.25 s to
  about 0.13 s. Landing markers are now added a few dozen per frame instead of
  all at once (mazy1998, #1707).

- ALPR cameras no longer take depth samples while the overlay paints, and on
  photoreal tiles a camera's height is remembered once confirmed, so turning
  the layer off and on does not sample it again. On a terrain globe the height
  comes from the loaded terrain. Some badges move a few metres onto the drawn
  surface (mazy1998, #1706).

- Cut the stutter while zooming and panning with Street Traffic on in dense
  cities: loading roads no longer clips and parses the whole road set again
  at once (mazy1998, #1705).

- Fix rendering stopping for good after a wheel zoom with the pointer on the
  centre of a whole-globe view (mazy1998, #1704).

- Switching Shipwrecks on over a loaded globe no longer freezes the page for
  seconds: only the markers in lakes and rivers above sea level read the
  terrain height (mazy1998, #1703).

- Keep the CCTV camera picked with NEAREST, FOCUS or by a scene when it is
  the camera CCTV switched to after the view moved. The pick did not stick:
  NEAREST's own flight, or the next pan, switched to another camera, so the
  panel showed a camera nobody had picked. To keep the camera the list
  already shows, press FOCUS (gekh, #1702).

- Recent Imagery: when the automatic day probes empty, the next ranked day now
  drapes once its probe says present. Focus stayed on the empty day, or moved
  to the nearest card rather than the next ranked day, so the successor never
  reached the map. A day picked while the automatic one was still being probed
  is no longer replaced by that hand-over (gekh, #1701).

- Give counts real plural forms in every language: the wildlife count, the
  Data Library list, the News time window, the GhostMaps event age and the
  bridge radar range now read "1 Tag" and "7 Tage", «0,75 МОР. МИЛИ» and
  «12 МОР. МИЛЬ». Street level words "the view centre" in each language's
  grammar, the News heading Latest agrees with the news it heads, and FOCUS,
  CONFIRMED and the course readout each have their own translation where one
  word served two places (German, @gekh, #1700).

- Generate the Traditional Chinese catalog instead of translating it:
  `npm run i18n -- --zh-hant` writes `zh-Hant` from `zh-CN` with OpenCC `s2tw`
  and its character corrections, and `npm test` fails, naming the key, when
  `zh-Hant` is edited by hand (German, @gekh, #1699).

- Fix the translations of the strings added since the last review (News,
  Data Library, Wildlife Sightings, Shipwrecks, Rail, the vessel and orbital
  cockpits) in all twelve languages: neutral side labels and counts no longer
  break the sentence, terms follow each glossary, and Traditional Chinese
  follows Simplified Chinese again (German, @gekh, #1698).

- Add an `./i18n` entry so an application with its own language menu can
  start, follow and switch the interface language as the globe picker does
  (samehkhamis, #1696).

- Show a selected vessel's photo, credited with its photographer and
  licence, and its MMSI beside its name in the CONTACTS
  view (samehkhamis, #1695).

- End a CCTV camera's monitor plane where its view meets the ground on globe
  maps too, instead of a kilometre-wide plane hundreds of metres up
  (samehkhamis, #1694).

- Show a new CCTV camera's frame the moment it is decoded, with no fade, so
  switching cameras no longer lingers on an empty preview (samehkhamis, #1693).

- Leave browser and system chords alone: a shortcut key held with Cmd, Ctrl or
  Alt no longer runs its single-key shortcut. Copying with Cmd+C or Ctrl+C used
  to turn the CCTV layer on and open the nearest camera, Cmd+F opened the layers
  panel and Cmd+1 to 6 changed the visual style. The Q/W/E/R/T keys of an
  expanded city's points of interest follow the same rule (asturksever, #1691).

- Fix the page freezing for seconds at a time with Transit on over a terrain
  globe, most visibly while zooming over a large fleet. Every reread asked the
  terrain for the height of every trail fix of every vehicle in view; heights
  are now kept per point until the loaded terrain changes, and read within a
  time budget that puts vehicle positions first (mazy1998, review by kvnloo,
  #1688).

- Let an application add its own Cockpit subjects through
  `services.cockpitSubjects`. A provider supplies the subject's position,
  heading and HUD (in the page's language, via `getLocale` and
  `onLocaleChange` from `./i18n`); the camera can follow it without the
  ground clamp, anchored exactly on it, and a generic HUD adds source rows, a
  banner, a veil (its light streaks stand still under reduced motion) and a
  bottom progress line. The Rail and Transit layers expose read and hold APIs
  so a selected train or vehicle can be ridden, and `./layers/rail/paths` is
  exported; that export and the read APIs are experimental.
  `docs/APPLICATION.md` shows a minimal provider. GEV itself registers none,
  and entry to the built-in aircraft, satellite and vessel views is
  unchanged; a provider's subject takes entry when it was selected after them
  (Denis Groshev, @ZloyS, #1686).

- The News layer reads its time from the world clock, so a host that follows
  the clock for News can show a past time's reports with their ages, window and
  counts as they were then. Nothing changes while the timeline is live
  (Denis Groshev, @ZloyS, #1677).

- Show a 999.5–999.9 m camera height as "1.0KM" in the HUD summary and
  "1 km up" in the spoken view state, as at 1000 m. They read "1000M" and
  "1000 m up" (@quanticsoul4772, #1676).

- Add Rail in the Movement group, off by default: live trains from 30 keyless
  operator feeds in the United States, Canada, Australia, Ireland, Finland,
  Spain, Norway, Malaysia, Japan and France, from commuter and long-distance
  rail to the streetcars and trams of Seattle, Cincinnati, Toyama, Bordeaux
  and Montpellier. A new `/api/rail` proxy fetches registered feeds only,
  needs no key and drops buses from mixed feeds. Every train shown is live:
  29 feeds publish GPS positions and Irish Rail its station reports, and 28
  of them show with no setup. No train is placed or moved from a timetable;
  a feed whose live positions fail shows as unavailable. Packs are an opt-in
  extra: `node scripts/build-rail-paths.mjs --feed <id>` (or `--all`) builds
  a feed's path and schedule packs into `.cache/rail-paths/`, which add the
  operator's own route lines, stop names, the next stop and trip-update
  delays to its live trains; Renfe long and medium distance and KTMB, whose
  vehicles name no route, appear once their pack is built. Nothing is
  downloaded when the app starts, and lines are only ever the operator's own
  shapes. Trains are coloured by category (urban, local, regional, national,
  international), each with a chip and legend entry shared via token `02`,
  glide between reports with Transit's delayed playback, are drawn once when
  several feeds carry them, and open a card on click. A selected train that
  is moving is followed by the camera, as an aircraft is, and any other is
  flown to once; the selected train and its line stay on the map from orbit.
  No train is placed in Ukraine. Feeds that publish no licence are used on
  the basis each one's entry records, and their credit never presents that
  as a licence (Denis Groshev, @ZloyS, #1675).

- A weather feed can supply decoded frames to the weather layers. With an
  optional `getFrameImage` or `getFrameTile`, Core draws the images and tiles
  the feed returns instead of reading the image and tile routes; a feed
  without them is unchanged (samehkhamis, #1665).

- Flights, Military Flights and AIS Vessels follow the world clock when their
  source declares a timeline, that is, can answer a snapshot at a given time
  (`source.timeline`, read by `readSnapshotTimeline` from
  `gods-eye-view/sources/live`). Away from live they show the snapshot at the
  clock's time and move on with it as it plays; back at live they poll as
  before. A source's `timeline.subscribe` may also tell of a better answer
  for a time it has answered; paused, the layer loads the time shown again.
  A source with no timeline keeps them live, unchanged (Sameh Khamis,
  @samehkhamis, #1662).
- AIS Vessels are keyed by the stable id their live source gives (`id` on a
  vessel record), not by MMSI: vessels can share an MMSI, through spoofing,
  reused numbers or defaults such as 0, and a number can move to another
  hull. Two vessels sharing an MMSI are now two vessels, each selected,
  followed and carded on its own. The MMSI is an attribute (`mmsi`), shown
  when known and `--` otherwise, up to ten digits; looking a vessel up or
  selecting it by MMSI (an older link, say) still finds a vessel with it, and
  a vessel with no name is no longer named by its id. `vesselSnapshot` takes
  `idFor(row)` for a source whose rows carry an id of their own. Tool and voice results carry the vessel's id beside its MMSI
  (`id`, or `vesselId` where `id` is a display label), and `get_vessel_track`
  also takes an `id`. AISStream has only MMSIs, so its vessels are keyed by
  MMSI and nothing changes there (Sameh Khamis, @samehkhamis, #1662).
- A share link made while a vessel is selected (and the camera follows
  nothing) now opens that vessel: the link names it, opens with the camera
  where it was, looking at the vessel, and selects the vessel once the feed
  has it, at the link's world time when it has one. A vessel id that is a
  source's stable id, such as a UUID, travels as its 16 bytes in a new thing
  field (13), so the link stays short (62 characters where a followed
  aircraft's is 44). MMSI and other ids, and links already shared, are
  unchanged; an app that predates the field opens such a link at the same
  camera, without selecting the vessel. A camera that no follow offset can
  carry (below the vessel's horizon, say) still makes a place view.
  A shared flight, military flight, vessel or satellite that is not reporting
  now says so in a sentence ("The shared vessel isn't reporting now — showing
  where it was at 14:05"), with its id on a second line under it (ICAO,
  NORAD, MMSI or vessel UUID) instead of at the head of the sentence (Sameh
  Khamis, @samehkhamis, #1662).

- Gemini voice messages follow a language change. A Gemini Live status or
  error, such as "Gemini quota is unavailable", is shown in the new interface
  language after you switch it, instead of staying in the old one, as OpenAI
  voice messages already do (Sameh Khamis, @samehkhamis, #1661).

- Keyless Gemini voice no longer blames the microphone. Without
  `GEMINI_API_KEY`, the voice control shows only "Add a Gemini API key in
  Provider Settings", without the microphone-permission hint, as OpenAI voice
  already does (Sameh Khamis, @samehkhamis, #1660).

- Hide street-vehicle brackets and callouts behind buildings and terrain. A
  Street Traffic contact behind a building, a 3D tile, a hill or a tunnel roof
  now loses its bracket and "VEH-nnnn" callout along with its dot, instead of
  having them painted over the facade; aircraft, vessels and satellites keep
  their labels over the scene as before (Sameh Khamis, @samehkhamis, #1659).

- A tracked aircraft's Planespotters photo is shown even when the answer names
  no photographer, linked to its Planespotters page with no credit line,
  instead of no photo at all (Sameh Khamis, @samehkhamis, #1657).

- A tracked aircraft is dimmed as STALE while the whole flight feed is
  stalled, as it is after a missed update, instead of staying at full
  brightness (Sameh Khamis, @samehkhamis, #1656).

- A long flight keeps its origin and destination when weather or airways take
  it far off the great circle: the route check now allows 200 km or 15% of the
  route's length, whichever is larger (623 km for JFK–SFO), while a short hop
  still allows 200 km (Sameh Khamis, @samehkhamis, #1655).

- A tracked flight's trail splits at feed gaps, impossible jumps and reports
  without altitude instead of joining a day of history into one line, keeps
  every history point, and follows the path the aircraft was drawn along so it
  no longer cuts across turns. A tracked aircraft that stops reporting shows
  STALE, keeps flying on its last heading for five minutes, then stops dimmed
  as SIGNAL LOST and is kept ten minutes after its last report; aircraft on or
  near the ground hold instead (Sameh Khamis, @samehkhamis, #1654).

- A FIRMS snapshot that ends at a set time (`at`, epoch ms, from a source that
  serves one) is no longer labelled live: the Active Fires row reads
  `NASA FIRMS · 24 h to 10-21 15:00 UTC`, and `get_active_fires` says "in the
  24 hours to" that time and reports it as `window_end` (samehkhamis, #1650).

- Show a photo of the tracked aircraft. Tracking a civil flight asks
  Planespotters for that aircraft's photo, and the CONTEXT panel's CONTACTS view
  shows it with the photographer's credit and a link to the photo's page. A
  flight lookup (type, route or photo) that failed temporarily is now asked
  again after a minute instead of staying empty for the session, and a callsign
  change drops the previous callsign's route (Sameh Khamis, @samehkhamis, #1647).

- Street Traffic Lines build one set at a time while a city loads, instead of
  one per paint, so panning with Lines on no longer piles up line builds
  (Sameh Khamis, @samehkhamis, #1645).

- Keep buses and trains off rooftops and out of bridge decks on the photoreal
  3D tiles: the ground floor probes the rendered mesh where each vehicle is,
  keeps each reading at the point it was taken (up to sixteen a cell) and
  answers from the reading nearest the vehicle, instead of one probe at each
  110 m cell's centre that lifted every vehicle in the cell onto whatever lay
  there. Transit probes each vehicle's latest point, and grounded flights read
  the floor at their own position (Sameh Khamis, @samehkhamis, #1642).

- A sun just below the horizon reads `SUN 0°` in the HUD summary and
  `SUN: 0.0° EL` in the corner readout, not `SUN -0°` or `SUN: -0.0° EL`
  (@quanticsoul4772, #1640).

- Voice on OpenAI connects again: OpenAI Realtime refused every session, so
  the mic failed with "Failed to create Realtime token", because
  `resolve_area`'s area-id pattern uses Unicode classes it no longer accepts.
  Voice leaves those patterns out, as typed chat does; area ids are still
  checked before the tool runs (avaldini, #1638).

- Keep the orbital cockpit's sensor strip steady through a zoom step, load the
  satellite owner flags at startup from one generated 15 KB sheet, and name
  "Place names" in the loading status while the place-name packs load on first
  lookup (Sameh Khamis, @samehkhamis, #1637).

- Draw rows take an application's own actions: `createApplicationTools({
  drawMarkActions })` adds buttons to drawn areas' and lines' rows, each given
  the shape's `[lon, lat]` geometry, with what it answers shown under the row.
  The standalone build passes none and is unchanged (samehkhamis, #1636).

- An application built with fewer layers no longer restores, saves or shares a
  layer it does not have when a link or saved state from a full build names it
  (samehkhamis, #1634).

- Earthquake counts on the map, in the Context card and from `get_earthquakes`
  exclude events USGS classifies as explosions, quarry blasts or other
  non-earthquake types (@ariannamethod, #1633).

- Add Swedish (sv) to the language picker: the whole interface in Swedish,
  with Swedish number and date formats and a style guide and glossary in
  docs/translations/sv.md (Kaj Obst, @Kajjan7610, #1630).

- Add 34 keyless feeds to the Transit layer, the first in Central and Eastern
  Europe, Italy, Spain, France, Japan and Malaysia: Szczecin, Lisbon (Carris
  Metropolitana and the city's Carris), Prague, Warsaw, Kraków, Poznań,
  Gdańsk, Rzeszów, Vilnius, Bucharest, Cluj-Napoca, Iași, Rome, Turin, Venice
  (buses and waterbuses), Bordeaux, Montpellier, Rouen, Toulon, Le Havre,
  Tours, Málaga, Sendai, Johor Bahru, Kota Bharu, Adelaide, Atlanta, Denver,
  Edmonton, Halifax and Victoria. Each feed records its licence, or that none
  is stated, in the registry and DATA_SOURCES.md. Speeds published in km/h
  (Lisbon, Montpellier, Toulon) are converted to m/s by the proxy; route ids
  read as the line on the vehicle; Prague metro, trains, trams and ferries,
  Bordeaux trams and boats, the Rouen Métro, Le Havre trams and Venice
  waterbuses take their own mode. The Warsaw and Poznań credits carry the
  data date their terms ask for, and the data.gov.my feeds are fetched at
  most twice a minute to stay inside the API's rate limit (IMBrandao).

- Turning CCTV on opens the camera nearest you instead of the first camera in
  the catalog, which showed a Sydney camera in London. A share link opens on
  the camera nearest the shared view once its flight lands (samehkhamis, #1620).

- Add an optional Giroc / Webcam Romania CCTV source pack with corrected
  coordinates, live HLS, a snapshot fallback and provider attribution. Allow
  HLS segments up to 8 MiB so high-resolution cameras whose segments exceed
  4 MiB can play, while retaining the 24 MiB per-session cache and existing
  origin and session limits (NeoXrated23, #1619).

- Add Icelandic road cameras from the Icelandic Road and Coastal Administration
  (Vegagerðin) as a CCTV pack. The camera list is one keyless JSON request to
  `gagnaveita.vegagerdin.is/api/vefmyndavelar2014_1` (about 500 views at 166
  stations); frames are JPEG stills in `www.vegagerdin.is/vgdata/vefmyndavelar/`,
  and only links inside that directory are registered. The catalog is fetched
  over https with redirects refused and a 2 MiB body cap. An explicit facing in
  the view description ("til vesturs", "í suður", "séð austur") sets a
  high-confidence heading; other views keep the low-confidence fallback pose.
  IRCA publishes the images under CC BY 4.0, credited in the Data attribution
  popover. Loads the 250 views nearest Reykjavík, Akureyri, Egilsstaðir,
  Ísafjörður and Selfoss; `CCTV_ICELAND_MAX_SOURCES` changes that cap and
  `CCTV_ICELAND_ENABLED=0` turns the pack off (daikaginza, #1617).

- Typed chat on OpenAI answers again: OpenAI refused every message because
  `resolve_area`'s area-id pattern uses Unicode classes Chat Completions does
  not accept. Chat leaves those patterns out; area ids are still checked
  before the tool runs (samehkhamis, #1616).

- French catalog review: missing narrow no-break spaces, apostrophes, one
  mistranslated message and the Starlink shell wording (abiyeenzo, #1611).

- Street Traffic offers separate Lines and Dots toggles while live flow is on:
  Lines draws each road with flow in green, amber or red, and Dots shows or
  hides the moving dots. A host can choose which road modes it offers; without
  OpenStreetMap the layer never draws simulated roads (#1609).

- Add the Data Library. New regional and niche sources no longer join the
  Data Layers panel: **Browse data library** at its foot lists live entries
  (a manifest each in `src/library/entries/`, fetched from the provider, never
  bundled) with their licence, coverage and what this instance needs to serve
  them, and **Add** puts one under a Library heading. Datasets (GeoJSON, CSV,
  ArcGIS), raster tiles and host-layer packs are supported; selections persist
  and travel in share links as `lib=`, separate from the layer tokens; one
  generic `/api/library` proxy serves entries without CORS. Seeded with NASA
  EONET events, EIA and WRI power plants, NWS alerts, NOAA tide stations,
  Smithsonian volcanoes, NASA Black Marble, and the
  opt-in IMF PortWatch and CCTV packs, plus the City of Amsterdam's
  traffic and ANPR camera positions (opt-in; contributed by @Maher-Reven in
  #251). FEMA USA Structures and the
  National Bridge Inventory load what is in view once you zoom in, and
  Addresscloud's EPC ratings stream from Source Cooperative's GeoParquet on
  S3, coloured A–G with live legend counts. Open tile overlays (geology,
  biodiversity, surface water, national aerial photos and maps)
  join GDACS alerts and EPA Superfund and TRI facilities. 57 aerial photo
  layers from the Open Imagery Register (national programmes across Europe,
  NSW, NAIP and US state, county and city services, WMS and ArcGIS export
  included) show their resolution, true-ortho flag, years flown and refresh
  cycle in Browse; aerial photos stay above every other drape, are clipped to
  their coverage, and the providers' blank fill no longer whitens the globe.
  Kartverket's open Norwegian maps (topographic, nautical charts, hillshade,
  terrain relief, sea depths, boundaries and the cadastre) and Mapterhorn's
  global terrain, drawn in the browser as shaded relief with an elevation
  legend, are in the library too. Stat tiles head the dialog. A library layer's row has
  Zoom to layer and Remove icons, and the dialog has Zoom and a confirmed
  Remove all (asturksever, #1604).

- MCP and voice tools resolve place names through the keyless Photon geocoder
  when the server has no geocoder configured, instead of failing for every
  name. `PHOTON_URL` chooses its endpoint or turns it off, as for the search
  box (asturksever, #1603).

- The CCTV Street View fallback answers only for cameras the server lists, at
  their catalog position; a request sets only the view. Bundled seed cameras
  get the placeholder. A per-IP limit on `GEV_RATELIMIT_GOOGLE_PER_MIN`
  (default 120) keeps the Google key from serving as an unmetered Street View
  service (asturksever, #1602).

- Without a Mapillary token, Street Level starts on the first keyless source
  (KartaView) instead of opening on Mapillary's `KEY REQUIRED` with nothing on
  the globe. A share link that turns a source off is respected
  (asturksever, #1601).

- Without `OPENAI_API_KEY`, the mic now says the key is missing and to add it in
  Provider Settings, instead of showing the raw server error with a hint to
  check microphone permissions. `/api/realtime/token` returns
  `code: "API_KEY_MISSING"` with its 503 (asturksever, #1599).

- `F` now collapses and reopens the Data Layers panel the way the panel's own
  button does, and its rail entry stays. Before, `F` hid the panel together
  with its rail entry, so only another `F` brought it back. When `F` or a
  panel's collapse button hides a panel that holds the focus, including one
  the opened panel folds away, the focus moves to that panel's rail entry;
  in Cockpit, focus in the Contact card it folds moves to the card's expand
  button (asturksever, #1598).

- Add Hebrew (he), the second right-to-left language: the title, rails, dock
  and corner row mirror, numbers keep Western digits, and plurals use the
  one/two/other Hebrew forms. Noto Sans Hebrew joins the font stacks and the
  style, plural and glossary notes arrive in docs/translations/he.md
  (Hebrew, @meirm, #1594).

- Add the News layer (Events ▸ News) and its right-rail NEWS panel: the last
  24 hours of news, narrowed in the panel to the last 12, 6, 3 or 1 hours with
  the hotspot counts read for that window. Markers are coloured by severity
  only, with hotspot beacons, outlines with disputed areas, picture cards for
  major events and a continuous feed whose cards fly the globe to the event.
  An open card plays the post's clip on request. The panel has two sections.
  Conflicts lists the hotspots' news. Local, below 3,000 km, lists every
  report in the area at the view centre, newest first, names and outlines that area on the
  globe, and shows those reports on the map instead while it is chosen; a
  disputed area is named as itself and read from no country's outlets. Set
  `GEV_NEWS_ORIGIN` to a news server and the local server forwards the
  layer's three read routes there. Unset, Core answers them itself:
  Conflicts from the last 24 hours of GDELT 2.0 event exports with no key
  (physical violence only, one report per story at GDELT's place for it,
  titled from GDELT's GKG files for the newest 3 hours), plus Liveuamap's
  mapped items with `LIVEUAMAP_API_KEY`; Local from World News API with
  `WORLDNEWSAPI_KEY`, at most `WORLDNEWSAPI_DAILY_READS` reads a day
  (default 30), each country's news kept for at most 1 hour. The routes
  refuse cross-site and proxied requests. A section says when its key is
  required, refused or out of its daily allowance. The Data attribution popover credits the GDELT
  Project, World News API and, once its items show, Liveuamap
  (Denis Groshev, @ZloyS, #1593).
- Cockpit Regional News holds its list to the last 24 hours, newest first, on
  the server and in the client, and labels its four states apart: fresh
  results with no banner and a `LAST 24 H` footer, earlier results kept after
  a failed refresh near the same place as `CACHED · REFRESH FAILED`, `NO NEWS IN THE LAST 24 H`,
  and `REGIONAL NEWS UNAVAILABLE`. The banner is now really hidden over a
  populated list, and the footer no longer reverts to a static `RECENT` on a
  page change (Denis Groshev, @ZloyS, #1593).

- Add Wildlife Sightings in the Wildlife layer group, off by default, using
  keyless iNaturalist observations within 48 h (whales 7 d) and Acartia Salish
  Sea marine mammals. CONFIRMED and taxa filters share via token `9`.
  A noninteractive density glow accompanies real-sighting taxon badges,
  decluttered species labels and credited ambient photos. Selection stays
  pinned across camera and sample changes and opens an anchored photo card
  with a contained image, creator/licence and one iNaturalist source link.
  Obscured and Acartia sightings use text-only cards; private records and
  Acartia comments are excluded. Attribution appears in the layer row and
  Data attribution popover. Cached progressive tiles, bounded image/billboard
  work and a paced queue preserve iNaturalist's 60/minute and 8,000/day limits.
  All 11 locales supported. (lyehe, #1591)

- Keep keyless place search on a nearby exact match for names written in
  non-Latin scripts instead of discarding the match and retrying without its
  proximity ranking (mertkayacs, #1585).

- New Shipwrecks layer (Events): about 8,000 wrecks from EMODnet (CC BY 4.0)
  and Wikidata (CC0). Each has a card with deaths, date, vessel, cause, depth,
  position quality and a source link. Markers grow with the death toll, and
  a start and end year picker filters by period (IMBrandao, #1583).

- Fix the translations of the voice area cards, the fire confidence filter,
  the drone airspace layer and Sea Marks: one word for "landmark" per
  language, the airspace layer names the airspace again, and Traditional
  Chinese follows Simplified Chinese again (German, @gekh, #1581).

- Hold the orbital camera on a mapped site as the satellite passes over it,
  from a click on its marker or its Live Signals row, and list nearby sites
  and satellites in orbit's Live Signals, where a row focuses a site or rides
  a satellite (Denis Groshev, @ZloyS, #1580).

- When the globe stops drawing after a render error or a lost WebGL context,
  an alert dialog says so instead of leaving a frozen or black globe behind
  working controls. Retry restarts drawing (Reload after a lost context), and
  Reset view reopens the app without the view restored from the address bar.
  Cesium's "Rendering has stopped" panel no longer appears in the app
  (German, @gekh, #1579).

- Space Missions no longer locks the workspace when its mission index fails to
  load (429, timeout or bad payload): entry rolls back to the previous layers
  and camera view and a toast says the index could not load (German, @gekh,
  #1578).

- A vessel whose ambient card is on the map no longer gets a Detection callout
  showing through the card and covering its speed and course. A vessel whose
  card the overlay did not paint keeps its callout (German, @gekh, #1577).

- Say why Transit and Bike Share are empty outside coverage. Over a city with
  no feed or system (London, Tokyo) their Layers rows say so and count the
  covered regions or systems, or say how low to fly, instead of `never`;
  leaving coverage clears the last-update time (German, @gekh, #1576).

- Give transit vehicle icons a readable front: the bus, tram, metro and unknown
  glyphs now carry a nose or cab in their outline, so the direction of travel
  shows at fleet size and survives the sensor profiles. A vehicle with no known
  course gets a symmetric outline instead of one that points north, and
  switches to the pointed glyph once a course arrives (IMBrandao, #1574).

- Stop the browser caching a refused Google Places or Geocoding answer, so a
  fixed key works at once (Rudy Celekli, @rudycelekli, #1570).

- Show a fire perimeter under one acre at its reported size. The incident card
  rounded WFIGS sizes to whole acres, so a 0.25-acre fire read "0 ac"
  (Rudy Celekli, @rudycelekli, #1569).

- Chat autocomplete finds Arabic suggestions typed without short vowels or
  shadda, so «تتبع» now suggests «اعرض تتبّع الرحلات المباشر»
  (German, @gekh, #1561).

- Zoom imaging satellites past 8×, up to 128×, as far as their sensor's
  confirmed swath allows at the live altitude, with a to-scale swath strip, a
  SENSOR step, mouse-wheel zoom, imagery pre-loaded ahead of the ground track and
  the TLE's age (Denis Groshev, @ZloyS, #1560).

- Ride a tracked satellite in an orbital view: a track-up nadir camera, 1–8×
  zoom, off-nadir tilt with an approximate swath, a CURRENTLY OVER line, and the
  owner's flag, operator and TLE identity. `C` no longer enters or leaves first
  person; double-click and the entry buttons do (Denis Groshev, @ZloyS, #1559).

- File satellites under six classes, Stations, Imaging, Telecom, Starlink,
  Probes and Debris, each with a toggle; all but Starlink show by default.
  Classes come from CelesTrak SATCAT, the UCS Satellite Database and name rules
  (Denis Groshev, @ZloyS, #1558).

- Ride the selected AIS vessel from its bridge: an eye height by vessel type,
  dead reckoning between fixes, a bridge HUD with a 3–24 NM radar, look-around
  with the arrow keys, and a waterline read from the scene so river boats sit on
  the river rather than at sea level (Denis Groshev, @ZloyS, #1557).

- Enter Cockpit with only the ridden aircraft's layer on. Contacts is no longer
  required, and ending Contacts mid-session keeps the view and the layer it
  rides; turning off the aircraft's own feed ends the view, a missing other
  feed reads `… FEED OFF · PARTIAL PICTURE`, and double-clicking the followed
  aircraft or the entry beside its readout enters it (Denis Groshev, @ZloyS,
  #1556).

- Stop requesting Suomi NPP in Active Fires. NASA stopped delivering its data
  on November 2, 2026, so `VIIRS_SNPP_NRT` returned no rows while still costing
  a MAP_KEY transaction on every refresh; the layer now merges VIIRS NOAA-20,
  VIIRS NOAA-21 and MODIS (IMBrandao, #1552).

- Keep the phone Cockpit's Display and Radio launchers off the flight
  instruments. In the phone layout (720 px wide and below), the collapsed row
  of the flight and bridge views now sits centred on the Reset/Exit axis
  above the reticle, clear of the destination cue, instead of right-anchored
  over the ground speed and altitude readouts. On short landscape phones it
  stays on screen and tappable below the vision controls, though it may cover
  the top of the readouts. Very short or narrow split-screen windows keep
  the old place above Reset/Exit. The first-visit Stories announcement waits until
  Cockpit closes (Denis Groshev, @ZloyS, #1549).

- The Nominatim disk-cache test checks the cache directory and file modes
  only where POSIX modes exist, so it no longer always fails on Windows
  (quanticsoul4772, #1547).

- Keep typed chat's view when switching AI Provider: Settings opened from
  chat stay chat's Settings for the new provider instead of falling back to
  voice and widening the dock. Opening chat or closing the
  voice panel now also clears a voice error left on the dock (Manjunath,
  @manjunath22466, #1546).

- Finish the typed AI chat translations. The "Reset to globe view" and "Show
  earthquakes" quick commands are now translated, Traditional Chinese follows
  Simplified Chinese again, Arabic docks the panel to the side it actually
  lands on, and the new strings use each language's glossary terms
  (German, @gekh, #1545).

- Stop fetching the active CCTV camera's pictures when nobody can see them. The
  monitor plane skips its 10 s still while it is off screen or below the
  horizon, and the still preview waits for a visible tab and an open panel or
  Context camera card (on phones, the open Cameras or Context sheet) (Byrd-IT, #1543).

- Recent Imagery takes a box dragged across the dateline as the short box across
  ±180° instead of refusing it as about 360° wide. A day counts when either side
  has imagery. A side confirmed empty is not draped, and the VIIRS overview
  drapes only a side confirmed to have data. Voice accepts named areas across
  the dateline. EXPORT and `get_recent_imagery` refuse such a box, since
  Worldview Snapshots cannot draw one (Byrd-IT, #1540).

- Keep retained Active Fires heat imagery hidden when an empty filtered layer is
  re-enabled while a new snapshot is pending (radianx, #1535).

- Keep the globe in view from orbit. Cesium's free look (Shift+drag) turned
  the camera in place, so a few drags from the whole-globe view left only
  stars, and the pose stayed in the share link. Free look now works only below
  1,000 km, and above it a drag that starts on the stars orbits the globe
  instead of turning the camera; a camera move that ends above it with no
  planet surface in view (inside the scope keyhole when the scope is on) turns
  straight down; and voice tilt and turns from orbit stop while the planet is
  still on screen and say so instead of reporting a turn they could not make.
  Thanks to [Chad Elliott](https://github.com/THEtheChad) for the review that
  closed the drag path and kept authored scenes framed (Manjunath,
  @manjunath22466, #1532).

- FIRMS fire ages round to whole hours before choosing a unit, so an age of
  47.5–48 hours reads "2d", as exactly 48 hours does, not "48h". Detections
  are filtered to the trailing 24 hours, so this shows mostly in the
  `STALE · cached {age}` stats line after about two days without a successful
  refresh (@quanticsoul4772, #1531).

- Add an adjustable event-age filter across S2 GhostMaps products, defaulting
  to seven days with 1-, 3-, 14- and 30-day choices and an All markers option.
  Preserve undated features, save the selected window and expire old events
  while the map stays open. Thanks @dylanmaniatakes (#1528).

- The agent and voice query tools wrap whole-degree directions into 0–359, so
  a vessel course or heading, aircraft course, transit bearing, camera heading
  or satellite azimuth that rounds to 360 reads 0 (@quanticsoul4772, #1524).

- Keep the globe on screen when zooming out from a tilted view. User zoom is
  capped at 40,000 km, and above 300 km outward zoom pitches the view down so
  Earth stays framed. Correction finishes when zoom stops, respects tilt
  gestures and stricter host limits, and yields to other camera actions
  (asturksever, #1522).

- Cockpit Contact counts and the Contacts list name the provider that
  answered, marked `FALLBACK` or `STALE` as in the Layers panel. Flights from
  the adsb.lol fallback no longer read OpenSky, and vessels no longer always
  read AISStream (German, @gekh, #1521).

- Voice "tilt the camera" works from the top-down view a fly-to lands on: the
  camera swings about the place under the crosshair, keeps its heading, and can
  tilt to a spoken angle ("tilt 45 degrees") or a default oblique view. A tilt,
  orbit, pan or rotate said with a fly-to ("fly to Paris and orbit it") now
  waits for the flight to land, and is dropped if you move the map meanwhile
  (Manjunath, @manjunath22466, #1520).

- The Global Context range ring pulses like a sonar: three dim rings with a
  soft inward glow grow from the subject to 250 km, and the ring flashes as
  each one arrives. Flights, military aircraft and AIS vessels a pulse crosses
  get a brief echo around their brackets. The pulses run for about 9 s after
  a selection or camera move, dimming the ring between flashes, then rest
  with the ring steady on screen, so a parked view stops repainting. Under
  reduced motion there are no pulses and the ring stays on screen
  (manjunath22466, #1519).

- Draw the Global Context 250 km range ring as a 4 px line with a dark halo,
  so it stays visible over desert, snow, ocean and forest and under the FLIR,
  NVG and CRT styles, where the old 1 px outline disappeared (manjunath22466,
  #1518).

- The timeline brings launches up as the time passes them, offers play
  speeds from real time to a week a second, and plays smoothly, holding only
  when the next weather frame has yet to load, with a spinner by the time
  while it waits. The time rides in a bubble over the handle. The track zooms
  with a scroll or a pinch, drags along, and goes to the time under a tap, on
  a phone as on a desktop. Zooming out on the globe stops while the globe is
  still in view instead of leaving it a speck (samehkhamis, #1513).

- One world clock now drives everything with a time of its own: the sky,
  the HUD clock, satellites, launches and weather. A timeline along the
  bottom of the screen, shown while one of those layers is on, plays, pauses
  and scrubs it, with a tick for each launch or frame and a way back to
  live. Share links made away from live carry the time (samehkhamis, #1512).

- Routing outages report "Routing service unavailable" in voice route planning
  and "Routing unavailable" in Directions instead of "no route found"
  (quanticsoul4772, #1509).

- Add a typed AI chat beside the voice mic in the command dock. Replies are
  silent and never use the microphone; messages run the same map actions as
  voice through OpenAI Chat Completions (`OPENAI_CHAT_MODEL`) or Gemini
  `generateContent` (`GEMINI_CHAT_MODEL`). Chat is throttled per IP by
  `GEV_RATELIMIT_OPENAI_CHAT_PER_MIN` or `GEV_RATELIMIT_GEMINI_CHAT_PER_MIN`,
  which default to that provider's voice throttle, and `GEV_PREFER_CODEX_OAUTH`
  turns OpenAI chat off. The chat and voice panels minimize to a bar or dock
  beside the right rail, and step aside for the Location and Visual Presets
  trays (Manjunath, @manjunath22466, with Darren Dignam, @darrendignam, #1507).

- Expand CCTV coverage with a keyless Taiwan Highway Bureau fallback, 1,120
  Québec camera locations, City of Ottawa traffic cameras (needs a free city
  access certificate, `OTTAWA_CAMERA_CERTIFICATE`), and 2,230 curated
  image-backed cameras from Oregon and Japan (InoukT, #1506).
- Québec 511 in-browser video is opt-in (`CCTV_QUEBEC_VIDEO_ENABLED=1`) and
  loads only after the viewer presses Play; enforce provider-specific frame
  refresh limits, and report recognized MLIT maintenance images as degraded
  instead of healthy camera snapshots.

- The side panel rails show each panel as a labelled pill while no panel on
  that side is open, and fold to icons once one opens. `UiRail` takes
  `collapsible` for this (samehkhamis, #1501).

- `build/register-vue` loads components on the test thread and keeps compiled
  components between test processes in a per-user cache directory, so Node
  tests that import views run about twice as fast. `GEV_VUE_CACHE=0` compiles
  every time (samehkhamis, #1500).

- The language picker switches language in place instead of reloading the
  page. Views re-render; code that publishes translated text words it again
  through `onLocaleChange` (`src/i18n/index.js`), and `<html lang>`/`dir` and
  the page's `data-i18n` markup follow. `persistLocale` replaces
  `persistLocaleAndReload`, and `registerUnsavedWork` and the switch's
  unsaved-work prompt are removed, since a switch no longer loses anything
  (samehkhamis, #1499).

- A map source's `unavailableReason` may be a function, read when the reason
  is shown so it follows the locale; the sources from `createDefaultMapSources`
  (`./maps/defaults`) give functions. `MapSourceController` reads either form
  (samehkhamis, #1499).

- The application views translate their text with `t()` as they render,
  so it follows the active locale; they no longer carry `data-i18n*`
  attributes, and `npm run i18n` rejects those in a Vue template. The boot
  pass (`applyDocumentTranslations`) still translates static page markup
  such as the loading screen and a host's own markup (samehkhamis, #1499).

- The page's locale lives in a vue-i18n instance installed in every
  application view, and `t()`, `tn()` and the Intl formatters read it from
  there, so a view that translates while rendering renders again when the
  locale changes. `bindLocale` (`src/i18n/index.js`) keeps the locale in a
  given ref; Core's Vite config builds vue-i18n without its message
  compiler. Catalogs, messages and call sites are unchanged
  (samehkhamis, #1499).

- Cockpit's Display popover shows the Display panel's own HUD, Detection,
  Parameters and 3D groups through Vue teleports: `CockpitDisplayPortal`
  publishes the popover's slots (`publish`, with `afterRender` to lay out once
  they have moved) instead of moving the groups itself (samehkhamis, #1499).

- The Cockpit utility strip's measured layout renders from the `gev-cockpit`
  store: the layout pass publishes `utilityLayout` (the HUD's
  `--cockpit-utility-*` lengths, `primaryOnly` and `hideCollapsed`), and a host
  constructing `CockpitController` passes `publish.utilityLayout` beside its
  other publishers (samehkhamis, #1499).

- The Cockpit Contact and briefing cards' collapse renders from the
  `gev-cockpit` store: the controller publishes `contextCollapsed` and
  `signalCollapsed` in its presence, and each card's `data-collapsed` and its
  toggle's state, words and icon follow it (samehkhamis, #1499).

- The panels' own state classes (`collapsed`, `dock-pinned`, `dock-pinned-top`,
  `layout-auto-collapsed`, `accordion-collapsed`) render from the
  `gev-panel-chrome` store: the shell, the rails and the accordion present each
  panel's state there instead of writing its classes. `layoutLeftPanelRail` and
  `layoutRightPanelRail` (`./ui/layout`) now call
  `onCollapse(panel, {collapsed, auto})` and leave drawing it to the host.
  Without a shell to own the panels, the voice tools' `set_panel_open` now
  reports that there is no panel to open instead of writing its classes
  (samehkhamis, #1499).

- The shell's panel chrome no longer writes the panels' collapse buttons, the
  dock tray toggles' names or the dock pins' pressed state: it presents each
  panel's open and pinned state to the `gev-panel-chrome` store, and the
  buttons, now views, call it there. `bindPanelDisclosure` (`./ui/panels`) binds
  only a panel's Escape; it no longer takes `buttons` or `onChange`. `UiButton`
  joins the component kit (samehkhamis, #1499).

- `SceneControls` (`./ui/scenes`) no longer takes `elements` or writes the Scene
  panel's buttons, status, progress or runtime chip: it presents them to the
  `gev-scenes` store and the panel's buttons call its actions there.
  `sceneElements`, `presentSceneButtons`, `presentSceneProgress` and
  `presentSceneRuntime` give way to `sceneButtonsDisabled` and `scenePercent`.
  It no longer stands down when the page has no Scene panel: ESC still stops a
  playing scene and the runtime chip still shows (samehkhamis, #1499).

- `initFirstRunExperience` (via `./application/chrome`) no longer writes the
  launcher's classes, attributes or text, or removes the card: it presents them
  to the welcome view's `gev-first-run` store (its new `store` option) and
  connects the controls the view's buttons call (samehkhamis, #1499).

- `IntelHUD` (`./ui/hud`) no longer builds or writes `#intel-hud`: it hands its
  readouts, visibility, layout variant and style colors to its `publish` option,
  and Core's `intel-hud` view renders them. A page places that view with
  `<div class="gev-view" data-gev-view="intel-hud">` instead of a bare
  `#intel-hud` element. `./layers/vessels` shows the selected vessel's HUD
  readout through `services.readouts.presentSelectedVessel()` instead of writing
  `#hud-ais-vessel`; the application passes `src/hudReadouts.js`, which IntelHUD
  follows (samehkhamis, #1499).

- `LocationControls` (`./ui/location`) no longer builds the city and landmark
  pills or writes the mini status: it presents the tray, including the search
  error (`setSearchError()`), and hands it to its `publish` option, and Core's
  dock renders it and calls `chooseCity()` and `choosePoi()`. Its `elements` are
  now only `search`: `resetButtons` and `searchToggle` are gone, and the reset
  buttons and the search toggle call its new `reset()` and `toggleSearch()`. It
  presents the search field's open and searching state too (`searchExpanded`,
  `searching`; a `searchExpanded` option starts it open), set through
  `setSearching()`, `settleSearch()` and `closeSearch()`, and a host renders the
  field's `expanded` and `searching` classes from it; `LocationSearch` takes a
  `setSearching` option in place of writing the field's class, and
  `NavigationController` a `settleSearch` option in place of `searchInput`.
  `createOrbitIndicator()` is replaced by `showOrbit(active)`, which adds the
  ORBIT indicator to the presented tray as `orbit: { active }` (null until
  offered) (samehkhamis, #1499).

- `createMapSourceControls()` (`./ui/maps`) no longer renders the map source
  chips into a `container` or writes a `statusElement`: it presents the chip row
  and status badge and hands them to its `publish` option, and Core's dock
  renders them and calls `select()`. `renderMapStackChips`, `syncMapStackChips`
  and `MAP_STACK_CHIP_CLASS` are removed (samehkhamis, #1499).

- `./layers/launches` no longer writes the Space Missions roster or the selected
  mission panel into `#space-mission-panel-host`: the layer publishes both
  through `subscribePanel(listener)` and Core's Space Missions views render
  them, calling the layer's panel commands (`selectMissionAt`,
  `selectPreviousMission`, `selectNextMission`, `deselectMission`,
  `focusSelectedLaunchSite`, `startSelectedReplay`, `toggleReplayPause`,
  `cancelReplay`, `setReplaySpeed` and the `roster*` preview inputs). The
  `bindMissionRosterItemKeyboardPreview`, `captureMissionRosterFocus` and
  `restoreMissionRosterFocus` helpers are gone; the roster keeps focus itself
  (samehkhamis, #1499).

- `./layers/awareness` no longer writes the Contacts panel into
  `#military-awareness-panel`: the layer publishes a plain panel view through
  `subscribePanel(listener)` and Core's Contacts view renders it, calling the
  layer's `navigatePrevious`, `focusCurrent`, `navigateNext` and `focusTarget`.
  The `awarenessPanelControlKey`, `captureAwarenessPanelFocus` and
  `restoreAwarenessPanelFocus` helpers are gone; the view keeps focus itself
  (samehkhamis, #1499).

- `./ui/cctv` and `./ui/radio` import Vue and Pinia: their controllers publish
  the panel's state to a store that the CCTV and Radio views render, instead of
  writing the panel's markup themselves (samehkhamis, #1499).

- `./ui/display`'s `bindDisplayControls` is gone: the Display panel's controls
  and the dock's style buttons call their owner through the display store's
  `connect`/`act`, and its allocation and 3D model choices are the kit's
  `UiSegmented`. `initDrawTool` takes `connect(actions)`, which returns their
  disconnect, and no longer listens on the Draw controls; its view publishes
  `color` and `label` too, and the shape choice is a `UiSegmented`.
  `initGeoFileImport` takes `connect(actions)` the same way and no longer
  listens on the Import button, picker or list, nor restores focus itself: the
  `GeoImport` view does both, and its `publish` need not settle once the list
  renders. Street Level's fit and panorama filters and Recent Imagery's mode are
  `UiSegmented` too: the Street Level store's owner answers `setPano` and
  `setRenderMode`, and `RecentImageryReadout` takes `onSetMode`. The Radio
  panel's and Cockpit's internet radio controls and the tuner slider's events
  call `RadioControls`, and the local RTL-SDR card's controls
  `LocalSdrControls`, through the radio store's new `connect`/`act`; the card
  labels its gain options itself. `act` returns what the answering action
  returned. The Display, Radio, RTL-SDR, Cockpit, mission replay, style
  parameter, rail card, observation timeline, imagery opacity, Street Level date
  and Bhote Koshi sliders are the kit's `UiSlider`, a native range input that
  emits numbers, and the pressed toggles are the kit's `UiButton`, which gains
  `pressedClass`; so are the rail card chips, map source chips and location
  pills (which now report `aria-pressed`), and the voice card's chips are the
  kit's new `UiChip`. The selects are the kit's new `UiSelect`, the status
  badges its new `UiBadge` and the one-line empty states its new `UiEmpty`. The
  top-center clear, share, tilt, north-up and reset buttons, and the cockpit's
  reset, call the shell through the new globe actions store, which also carries
  the camera's tilt and compass heading. The recording safe frame renders what
  `RecordingControls` publishes to the new recording store. `syncScopeControls`
  (`./ui/display`), `shouldHideCollapsedRightPanels` (`./ui/layout`),
  `bindClearLayersControl` (`./ui/layers`) and `createStyleParameters`
  (`./ui/input`; the Display panel renders the style parameters VisualSettings
  publishes to the display store) are deprecated: the Display view, the rail and
  the globe actions view now own what they did. `./ui/input` imports Vue
  (samehkhamis, #1499).

- `./scenes` presents the scene sharing dialogs and the EDIT DETAILS / SHARE
  SCENE bar through a store that the scene panels view renders, so a page that
  omits `layer-panels` shows neither (samehkhamis, #1499).

- `./voice/control`'s `createVoiceControl({ panel })` returns the voice
  control's presenter instead of element handles: owners write it by part
  (`update('detail', { text })`) and listen with `on('button', fn)`, and the
  command dock renders it from a store. `createVoiceCommands`' `createControl`
  and `VoiceCardControls` (`{ ui }` instead of `{ root }`) take the same
  presenter; the `reset` option is gone, since a newer control replaces the
  previous one (samehkhamis, #1499).

- Pages place each view with a `<div class="gev-view" data-gev-view="NAME">`
  host and write their own loading screen; the `build/html` template expansion
  and its `gev:template` markers are gone. `createApplication` takes `omitViews`
  (for example `['provider-settings']`) for views an application leaves out
  (samehkhamis, #1499).

- The page's panels, dock, cockpit and dialogs are Vue views with the same
  markup as before. Hosts that do not initialize Core's locale pass
  `localePicker: false` to `createApplicationControls` to drop the language
  picker, and Node tests that import application modules register the component
  loader with `--import=<core>/build/register-vue` (samehkhamis, #1499).

- The Data, Authoring, Weather, Recent Imagery, Context, CCTV, Street Level and
  Radio panels are one component, `UiPanel` (`src/ui/kit/`), with the same
  markup plus the kit's `ui-panel` classes, their titles translated by `t()`
  rather than `data-i18n`; `RailPanel` binds it to the panel chrome store.
  `PanelCollapseButton` drops its `initial` and `initialTitle` props and takes
  `startCollapsed`, so before startup presents a panel its button already shows
  that state's glyph, words and `aria-expanded` (samehkhamis, #1499).

- The Authoring, shot list and CCTV buttons and Street Level's nearest button
  are the kit's `UiButton` (danger buttons in the `alert` tone, primary ones the
  `primary` variant), keeping their classes; the CCTV on/off, coverage,
  auto-hop, projection and adjust toggles now say their state with
  `aria-pressed` (samehkhamis, #1499).

- Each desktop sidebar has an icon rail that lists every panel on that side and
  opens one with a click. One panel is open per side in every HUD layout, so the
  collapsed panel headers no longer take up the sidebars. Phones keep the bottom
  tab bar. The rail is the first view built with Vue and Pinia, which now ship
  with the app; see docs/VUE-MIGRATION.md (samehkhamis, #1499).

- Street Traffic gives the two TomTom `one_side` lines of one two-way street
  a two-way direction's half share of simulated vehicles each, so the street
  is no longer drawn twice as dense as the same street from OpenStreetMap
  (quanticsoul4772, #1495).

- Let a weather source describe its own products through an optional
  `display` object in each manifest (source, credit, units, coverage, info,
  legend and extent). Each valid field replaces the built-in value, and
  manifests without it render as before (samehkhamis, #1494).

- Let a GNSS integrity source set the layer's evidence window (`windowMs`). A
  missing or invalid value keeps the 30-minute default, and the layer row now
  names the window in use instead of a fixed "30 min" (samehkhamis, #1491).

- Write the AI HUD summary in the interface language, led by the HUD's own
  translated feed-state warning. A partial layer no longer reads as off or
  nominal in the HUD, voice and analyst answers (German, @gekh, #1488).

- Draw only the CCTV cameras in view, and thin them to one per ground cell when
  zoomed out. Dragging the globe with the default 4,000-camera catalog no
  longer stalls, and the camera picker lists the cameras in view with a count
  of the ones outside it (samehkhamis, #1485).

- Add Rio de Janeiro to the Transit layer: municipal buses and the Mobi-Rio BRT
  from SMTR's keyless GTFS-Realtime feeds (CC BY 4.0), the layer's first Latin
  American region. Rio's internal route keys are joined to SMTR's published
  GTFS `routes.txt`, so a card reads "Route SN731" rather than
  "Route O0731AAN0A" (IMBrandao, #1481).

- Add Arabic (ar), the first right-to-left language: the title, rails, dock and
  corner row mirror, numbers keep Western digits, and plurals use all six
  Arabic forms. FIRMS cards and Space Missions landing labels are now
  translated in every language. Based on translations by @abiyeenzo (#915)
  (German, @gekh, #1479).

- Add Japanese (ja) to the language picker, with year-first dates, Japanese
  counters, unit words joined to their numbers (5分前, 1時間5分) and CJK label
  rules for Japanese text. Based on translations by @abiyeenzo (#913)
  (German, @gekh, #1478).

- Add German (de) to the language picker, with a full translation of the
  interface and a German style guide in docs/translations/de.md. Based on
  translations by @abiyeenzo (#908) (German, @gekh, #1477).

- Add French (fr) to the language picker, with French typography and plural
  forms. With nine languages the picker now shows its search field. Based on
  the translation by @abiyeenzo (#907), checked against @meirm's French
  catalog (#312) (German, @gekh, #1476).

- Add Brazilian Portuguese (pt) to the language picker, with every screen
  translated and Portuguese plural forms. The CCTV summary line now names its
  calibration, source and view in the page language. Based on translations by
  @abiyeenzo (#909) (German, @gekh, #1475).

- Radio Next, Previous and the tuning dial no longer start a broadcaster stream
  before Play is pressed; while a stream plays, it follows the new station.
  Play reads Pause while a stream connects, and a tuner release onto a station
  the directory removed or changed no longer leaves a Resume for another
  station (gekh, #1474).

- Add Italian (it) to the language picker: the whole interface in Italian,
  with Italian plural forms and labels shortened to fit the panels. Based on
  the translation by @abiyeenzo (#912) (German, @gekh, #1473).

- Rename the Scenes panel to Authoring and lay it out in steps (Scene, Shots,
  Preview, Save & share) with larger, higher-contrast text, numbered shots, a
  tooltip on every action and buttons that are disabled when they would do
  nothing (asturksever, #1472).

- Remove the Radio icon from the Context panel header, along with the compact
  Radio player it opened; Radio stays in Context as its own section, and
  Cockpit's compact Radio is unchanged. Context is also easier to read: the
  Contacts / Space Missions modes are one segmented control, labels and
  guidance are larger and higher contrast, the standby hint is plain text
  instead of a dashed box, and the panel draws no glow halo. Cyber keeps its
  own framed buttons and red titles (asturksever, #1471).

- Add Ukrainian (uk) to the language picker: the whole interface in Ukrainian,
  with its four plural forms and Cyrillic HUD units. Based on the Ukrainian
  translation by @meirm (#312) (German, @gekh, #1470).

- Gather Directions, Draw and Import in a new UTILITIES panel in the left
  column, between Data Layers and Scenes. Draw and Import leave DISPLAY, and
  Radio stays in Data Layers under "Audio". Each drawn shape now gets a row
  under Draw, like an imported file: name it, recolour it, hide it, fly to it
  or remove it there. Area, Line and Pin are icon buttons, and the colour for
  the next shape is a row of swatches (asturksever, #1469).

- Remove the Snow visual preset. Visual Presets, keyboard shortcuts, the
  Cockpit vision carousel and the visual-style voice action now offer Normal,
  CRT, NVG, FLIR, Anime and Noir; share links and scene shots that name Snow
  open on Normal (asturksever, #1468).

- Remove the Operator HUD layout. Display > HUD > Layout and the HUD voice
  action now offer Tactical, Minimal and Cyber; share links, scenes and saved
  views that name Operator open in Tactical (asturksever, #1467).

- Give the side panels one look. Every panel title now uses the command dock's
  label type in a brighter colour; a panel's edge and title light up on hover,
  as the dock's trays do; and in the default theme each collapse button sits
  19px from its panel's edge (plus the scrollbar's width in an open, scrolling
  panel where the system always shows scrollbars) (asturksever, #1466).

- Ground-sample Data Centers and Dams markers only when the camera sees the
  ground under them. Unseen ground read through the Earth and retried every
  2 s; over Ashburn, Virginia on the Esri map, slow frames reached 2 s
  (quanticsoul4772, #1464).

- Update the development tools to Vite 6.4.4 and Puppeteer 25.16.0, which
  clears the open npm advisories for the dev server and the browser test
  tooling, and remove the unused local screenshot helper `scripts/shot-sink.mjs`
  (samehkhamis, #1463).

- Leave layer aliases the layer id already spells, such as "dams" for
  `local-dams`, out of the voice layer hint. The Realtime prompt is 305
  characters shorter, leaving room under the 52,000 gate for new
  voice-toggleable layers; every alias is still accepted (@quanticsoul4772,
  #1462).

- Export saved Director scenes as camera-only USD (`.usda`) stages that Blender
  imports natively, with ENU meter coordinates, lens in USD units, rational fps
  and the same runtime shot timing as Director seeking (UBN606, #1460).

- Cut the Google requests the HUD's AI summary makes on its own. It no longer
  looks up place names when no OpenAI key is configured, reverse-geocodes at
  most two points instead of up to four, and looks up again only once the view
  shows a different area, not after every small pan, so a small pan no longer
  asks OpenAI for a new summary either (samehkhamis, #1459).

- The Docker image and CI now pin Node 24.22.2, the current 24 LTS patch. It
  carries the October 21, 2026 security fixes first released in 24.22.1,
  including CVE-2026-111497 in the Brotli decoder (Luis Ortiz, @anobjectn,
  #1458).

- Between 721px and 900px wide (tablet portrait, phone landscape), the
  Location and Visual Presets dock wings show only their icons, so their
  labels no longer spill over the voice control or take taps meant for the
  mic button. The full name stays in the tooltip and accessible name, and the
  Cyber layout keeps its labels (Denis Groshev, @ZloyS, #1457).

- A terrain request the proxy can only partly answer (a 429 pause, or a point
  the upstream returns without a height) now keeps the real heights it has
  instead of putting the whole chunk on the geoid (quanticsoul4772, #1456).

- Describe a selected flight or military contact on 359.5° or more to the
  voice assistant as heading 0°, not 360° (Aditya, @Rohilalala, #1454).
- Heading and bearing readouts share one rounding helper, so the Cockpit's
  TRACK ACQUIRED course no longer reads 360°, and a negative bearing wraps
  instead of printing a minus sign (#1454).

- Space Missions no longer shows an older satellite with a similar name and a
  different known launch year as a new payload's orbit: the launch-year check
  on loaded satellites now runs (Aditya, @Rohilalala, #1453).
- Satellite launch years come from one TLE designator parser for both the
  loaded catalog and the active-TLE fallback; a blank designator is an
  unknown year instead of 2000 (#1453).

- Show a transit vehicle's reported bearing of 359.5° or more as 0°. The
  selected-vehicle card rounded it without wrapping, so a bus heading 359.6°
  read "reported hdg 360°" (Aditya, @Rohilalala, #1452).

- Show an ALPR camera's mapped bearing of 359.5° or more as DIRECTION 0°
  rather than DIRECTION 360° (Aditya, @Rohilalala, #1451).

- Show a route of 9.95 km or more as 10 km. The Directions row and step
  cards kept one decimal until the raw distance reached 10 km, so 9.96 km
  read "10.0 km" (Aditya, @Rohilalala, #1450).

- List each submarine cable once in find_submarine_cables. TeleGeography
  splits 17 cables (2Africa, Echo, Hawaiki) into several features, so a
  search for Echo read "3 submarine cables" (Aditya, @Rohilalala, #1449).

- Local ADS-B decoder feeds now carry a GNSS-sourced vertical rate
  (`geom_rate`) when no barometric rate is sent, so the card shows V/S
  instead of a dash (Aditya, @Rohilalala, #1448).
- Local ADS-B, military and the adsb.lol flight fallback read the vertical
  rate through one shared readsb field reader, so all three prefer the
  barometric rate and fall back to the GNSS rate the same way (#1448).

- Bike Share stations whose feed publishes no capacity now take it from each
  status poll's bikes and docks instead of keeping the first poll's value or
  the placeholder 15 (Aditya, @Rohilalala, #1447).

- Show a drawn area of 9,999.5 m² or more as 1.0 ha, and of 999,500 m² or
  more as 1.00 km². The draw hint picked the unit before rounding, so it read
  "10000 m²" and "100.0 ha" (Aditya, @Rohilalala, #1446).

- Label a route, arrow or drawn line of 995 m or more as 1.0 km, and of
  9,950 m or more as 10 km. The placed label picked the unit before rounding,
  so it read "1000 m" and "10.0 km" (Aditya, @Rohilalala, #1445).

- Keep Space Missions' replay countdown in real time when the replay speed
  changes before liftoff; 0.25× had stretched T−8 to T−32 (Aditya,
  @Rohilalala, #1444).

- Run Space Missions' Replay Ascent countdown from T−10 after the five-second
  tile hold; the hold ran 10 s and the countdown started at T−05 (Aditya,
  @Rohilalala, #1443).

- Keep Street Traffic's flow status honest at the edges. A few TomTom-matched
  dots among hundreds rounded to 0% and read "(no matches)", and a few
  simulated dots rounded to "100% cov"; coverage now stays within 1–99% while
  both are shown (Aditya, @Rohilalala, #1442).

- Show a CCTV camera facing 359.5° or more as HDG 0°. The HUD heading token
  and the camera panel rounded the bearing without wrapping, so a camera
  facing 359.6° read "HDG 360°" (Aditya, @Rohilalala, #1441).

- Military aircraft whose transponders report a GNSS vertical rate now carry it
  in analyst and tracked-aircraft data instead of null (Aditya, @Rohilalala,
  #1436).

- Military aircraft that leave the adsb.lol feed fade and are removed again.
  The feed's routine position-less rows no longer mark every snapshot partial,
  which kept vanished aircraft at full opacity for up to five minutes; those
  rows keep only their own aircraft, and a likely-landed one still leaves on
  the landed limit (Aditya, @Rohilalala, #1435).

- Selecting the nearest aircraft by voice no longer says "0 feet" for a contact
  whose feed reported no altitude; the reply and card leave the altitude out
  (Aditya, @Rohilalala, #1434).

- Show a Contacts marker 999.5 m or more away as 1.0 km. The on-globe marker
  chose metres before rounding, so 999.6 m read "1000 m" while the panel read
  "1.0 km" (Aditya, @Rohilalala, #1433).
- Distance labels share one formatter that takes each unit cut after rounding,
  so the Contacts panel and markers, the drawn-line measure and the Cockpit
  show 9.96 km as 10 km rather than 10.0 km (#1433).

- Show a vessel course of 359.5° or more as 0°. Vessel cards and the AIS HUD
  rounded the course without wrapping, so a ship with no reported heading on
  a 359.7° course read "360°" and "HDG: 360DEG" (Aditya, @Rohilalala, #1432).

- Add Traditional Chinese (zh-Hant) with language selection and localized
  Chinese readouts: the Simplified Chinese catalog written in Traditional
  characters, based on translations by @abiyeenzo (#914) and @EDIT-Aeterna
  (#979) (German, @gekh, #1430).

- The military-installations proxy (`/api/military-installations`) now refuses
  cross-site and reverse-proxy-forwarded browser requests with 403 before any
  Overpass work, through the same shared gate as `/api/overpass`. Same-origin
  app requests and local tools such as curl still work (@Sunil56224972, #1427).

- Color every Active Fires detection by fire radiative power on a six-stop
  ember → white-hot ramp (ember · red · flame · orange · gold · white-hot at
  0 · 5 · 20 · 50 · 100 · 300 MW, brighter as power rises), and add a
  log-scale minimum-FRP slider whose track is the ramp, an All / Nominal+ /
  High confidence switch and an "N of M shown" counter to the layer row. Far
  zoom shows a Snap Map–style heatmap in the same colors instead of squares,
  one distinct spot per fire, empty where nothing burns, and cross-fades with
  the markers around 4,500 km with no gap, keeping weak fires as markers. The filter applies once before
  rendering, so markers, cards, the heatmap, context and the top-fires query
  agree; share links keep it (`w` token: `f`, `c`), and `get_active_fires`
  takes matching `min_frp_mw` and `confidence` arguments. Default 0 MW / All
  (gekh, #1426).

- The Traffic layer reads STALE instead of LIVE when the TomTom proxy serves
  cached flow tiles (budget spent or TomTom failing), and the row dates them by
  the oldest cached tile (quanticsoul4772, #1405).

- Fire Perimeters and `get_fire_perimeters` say when WFIGS is unreachable and
  the last snapshot is being shown (STALE, its age, "data may be stale"), and
  that snapshot is served for at most 24 hours (quanticsoul4772, #1404).

- The terrain proxy stops asking the upstream for a while after a 429
  (its Retry-After, at most 10 minutes, or 60 s) instead of retrying on every
  page request, and a Retry-After longer than its 10 s retry budget now ends
  the retries at once instead of sleeping the budget out (quanticsoul4772,
  #1402).

- A "place, region" search such as "Paris, Texas" now lands on the place in
  that region instead of a namesake elsewhere (quanticsoul4772, #1401).

- Restore a shot's declared layer visibility when seeking within it after manual
  layer changes, including toggles still in flight. Only changed layers are
  reconciled; refused restoration reports a failed seek and keeps the last
  position, while undeclared operator layers are preserved (@oneill9, #1374).

- Mapped ALPR cameras whose OpenStreetMap `model` tag names known hardware
  (Motorola Solutions Vigilant, Genetec AutoVu, Axis, Verkada, Bosch MIC) show
  a datasheet spec line on their card, from 16 vendored CCTV Camera Database
  records, when their source supplies `model` (an Overpass-backed source or an
  integration adapter; the default hourly extract does not yet); unknown,
  generation-ambiguous or mis-attributed models show nothing
  (bassem chagra, @ch-bas, #1360).

- Pause the HUD's camera readout while the page is hidden, as polled layers
  already do. An app embedded inline in a panel keeps both updating, because the
  panel's host can report the page as hidden while it is on screen (nu-stats,
  #1344).

- Vendor the Bosch MIC PTZ datasheet records that the City of Amsterdam camera
  register names (MIC-7522, MIC-7502, MIC-7130), with the register's `x` colour
  wildcard as an alias, from the CCTV Camera Database v2.29.0 (ch-bas, #1319).

- Keep Overpass-backed layers working behind a reverse proxy: `/api/overpass`
  now uses the keyless same-site gate, admits forwarding headers and still
  refuses cross-site requests. Direct loopback requests keep their own
  admission window; proxied requests, including those a local reverse proxy
  relays over loopback, are admitted as remote traffic keyed by their socket,
  and IPv6 peers are keyed by /64, so neither LAN peers nor proxied users can
  exhaust the owner's admission. The upstream budget stays shared, so an owner
  cache miss can still be rate-limited (asturksever, #1308).
- Give the tracking arrival check a wall-clock budget per observed frame and
  retry only an inconclusive timeout: a timeout keeps every angle it
  measured, including a late frame's, and a wrong one fails without retry, so slow software-rendered
  frames no longer fail the check and a real violation is never retried into a
  pass (asturksever, #1308).

- Keep outside text in voice and MCP tool results to one line of 180
  characters: ALPR tags, station names and other display fields (asturksever,
  #1280).

- Drawing a large board of screen annotations no longer stalls the app for
  seconds: marks behind the camera, past the horizon or out of view no longer
  sample the surface height under them, and marks still waiting for the map
  surface to load share a small sampling budget and retry once a second
  (asturksever, #1277).

- Stop reporting a live HLS camera as degraded when a viewer is refused because
  every viewer or session slot is taken: the refusal answers 503 with
  `Retry-After`, the frame shown in its place leaves the camera's health
  as it was, and that viewer's panel labels the frame `FALLBACK · DEGRADED`
  rather than live (asturksever, gekh, #1267).

- Refuse Ontario 511 catalog redirects and keep the key-bearing request URL
  and upstream error text out of failure logs, which now name only the error
  class and system code; release the body of an error response. Credit
  Ontario 511 with the Open Government Licence – Ontario attribution statement
  (asturksever, #1266).
- Abort the other Tarktee (Estonia) DATEX request as soon as one fails, before
  its headers or while its body is read, instead of waiting out the shared
  30 s deadline; a response that arrives after the failure is released too.
  The Lithuania pack reads its two catalogs through the same helper
  (asturksever, #1266).
- Frame the calibration gizmo before the CCTV QA drag regression drags it;
  default autofocus could leave the arrow shorter than the 10 px grab
  threshold (asturksever, #1266).

- Return the Mapped Installations status (site counts, Overpass retries) to the
  voice analyst in English; the Layers panel, the nearby-search toast and the
  awareness panel translate it where they show it (daikaginza, #1210).

- Keep Directions route errors, the Local ADS-B receiver error and Global
  Context cohort reasons English in layer data; the Layers panel, Radio card
  and awareness panel still show them in the interface language. The route
  proxy's "routing busy" and "route proxy error" refusals are now translated
  too (daikaginza, #1209).

- Add optional keyless Radio priority-country coverage with up to 40 stations
  per configured country inside the existing 750-station cap; the UK alias uses
  the canonical GB code. Country query
  failures do not block a healthy global catalog. Bound mirror attempts to three
  and retry failed or partial refreshes after 60 seconds on all installations,
  including those without priority countries configured (m3ayush, #1206).

- Satellites catalogued since July 2026 now appear. CelesTrak serves catalog
  numbers above 99999 only as OMM, never as TLE, so the CelesTrak proxy now
  fetches OMM JSON and gzips it for the browser; TLE caches written before the
  switch still load as stale fallbacks. Satellite classes, the server layer
  count and the Cockpit's element-set epoch and COSPAR ID read either format
  (Marco Scheffler, @marco-scheffler, #1191).

- Transit adds TransLink Cairns, a keyless feed under CC BY 4.0. TransLink
  trains, Gold Coast light rail and ferries, and Adelaide Metro trains, trams
  and the SeaLink ferry, now show as their own modes instead of buses.
  TransLink route labels drop the GTFS version and Cairns's `C` prefix, so a
  bus reads "Route 123", not "Route C123-33" (willrenzo39, #1169).

- Add the Acaray and Yacyretá dams from OpenStreetMap to the Dams layer, and
  credit the layer to OpenStreetMap / OpenInfraMap instead of USACE (radianx,
  #1152).

- Add Houston traffic cameras from Houston TranStar as a CCTV pack. The camera
  list is one keyless JSON request to
  `traffic.houstontranstar.org/data/layers/cctvSnapshots_json.js`; frames are
  stills synthesized from each numeric camera id on `www.houstontranstar.org`,
  so a catalog field cannot steer the proxy off-host. Cameras without a
  snapshot id, and cameras outside Greater Houston, are dropped. TranStar's
  `dir` field (the side of the freeway the camera sits on) seeds a
  low-confidence heading along the nearest lanes' travel direction. TranStar's
  Content Usage terms (traffic.houstontranstar.org/disclaimer.aspx) prohibit
  copying, distribution and external framing of its images without TxDOT's
  written permission, so the pack is off by default; operators should set
  `CCTV_HOUSTON_ENABLED=1` only if they hold that permission. Frames are
  relayed on demand with `no-store` and not archived. Once enabled, it loads
  the 250 cameras nearest downtown, Uptown, the Medical Center, IAH and
  Galveston; `CCTV_HOUSTON_MAX_SOURCES` changes that cap.
  Snapshots update about every 3 minutes. The catalog-wide ceiling is
  unchanged; extra cameras share it round-robin with the other packs
  (mvanhorn, #1125).

- "Show me X on Street View" (or on Mapillary, KartaView or Panoramax): a
  `show_street_level` voice and typed action flies to the place, switches to
  Google 3D when the source needs it, lights that source in Street Level,
  turns the layer on and opens the nearest photo, saying which step failed.
  With no place named it looks under the screen centre, as OPEN does. Views
  and share links carry the same request (`street_level`, `sl=`). A plain
  `sl=google` link never loads a billed panorama by itself: it arms Street
  View and leaves the load to OPEN GOOGLE STREET VIEW; embedded views open it,
  and so does the God's Eye View panel for a result issued in the last five
  minutes; a link whose source has no working key says so. A request stops
  when the user navigates, or enters cockpit, clean view, recording or scene
  playback, before its photo loads (collapsing the panel does not stop it: the
  photo reveals it); a new photo replaces the open one in place, so EXPAND
  stays. When nothing is found and a 360°, flat or SINCE filter is on, the
  answer names the filter. Failure cards are in the interface language. An
  unavailable map stack now reports the
  controller's own reason instead of always asking for a Cesium ion token
  (Said Turksever, @asturksever, #1113).

- Keep every submarine-cable segment associated with its source feature after
  Cesium expands multipart geometry, correcting segment colors, click destinations
  and horizon culling while retaining one reference stem per feature
  (@Aliciawque, #1093).

- Add a Prohibited & Restricted Airspace layer for FAA prohibited (P) and
  restricted (R) special-use airspace. The keyless `/api/drone-airspace` proxy
  pages the public SUA FeatureServer, keeps a one-hour snapshot, and serves
  stale data when a refresh fails. Zones draw as ground polygons (red
  prohibited, orange restricted); selection shows name, altitude range, times
  of use and agency, and the row legend states the layer is informational only
  and does not include the UAS Facility Map or UAS flight restrictions. Off by
  default; share-link token `8` (mvanhorn, #1086).

- FIRMS fire data loads on hosts where IPv6 is unreachable and IPv4 is slow to
  connect: a request whose every address fails to connect retries once over
  IPv4, and FIRMS warnings name the underlying connection errors instead of
  only `fetch failed` (jeffblakely, #1078).

- Director clock listeners, interaction observers and scene release failures
  no longer leave the director inconsistent: each scene is released once, and
  a phase error is kept (with the release failure logged) when cleanup also
  fails (deepeshbind, #1014).

- Document GitHub Codespaces as a fourth setup path in the README: a cloud
  workspace runs the dev server while the globe renders in your own browser
  (John Leshan, @johnleshan, #980).

- Add the Autostrada del Brennero (A22, Brenner–Modena) motorway webcams as a
  CCTV pack, the first Italian cameras. The 13-camera list is one keyless
  request to the Open Data Hub (NOI Techpark) tourism API, which republishes
  Autobrennero's own list with coordinates; frames are the operator's stills,
  refreshed about once a minute and pinned to each camera's own `km<N>.jpg`.
  Each camera's ground elevation comes from a per-kilometre DEM table, since
  the road climbs from the Po valley to the Brenner Pass. `CCTV_A22_ENABLED=0`
  disables the pack (Jibran Tahir, @jibraaan, #956). Closes #155.

- Add Troll Housing to the Datacenters layer (4,352 features) by refreshing
  Norway from OpenStreetMap data of 2026-10-05 (trygvehhh, #953).

- Cancel Recent Imagery thumbnail fetches that are no longer wanted when focus,
  the visible strip, pins or sources change; a day already known to have
  imagery stays known. When the automatic day turns out empty, fetch the next
  day again even if scrolling had cancelled it (kvnloo, #881; reviews:
  quanticsoul4772, gekh).

- Let the scene idle with AIS vessels enabled. Vessels no longer hold the
  continuous render loop; they request frames for new data and selection, one
  trailing frame after the camera stops, and hold the loop only while focus
  emphasis animates or a vessel stays dimmed under a tracked target. A parked
  vessels-only scene went from continuous rendering to 0 frames in 5 s. While
  anything is tracked, the vessel focus pass skips hidden sprites at rest:
  about 4 ms to 1.2 ms per pass over 12,000 vessels (waar19, #871).

- An AIS report whose position is "not available" (latitude 91, longitude
  181) no longer places the vessel near the pole or starts its trail there;
  it still counts as the feed being live (waar19, #866).

- Let the voice assistant read the storm you select in Cyclone advisories:
  its official advisory, position, intensity and movement. Clearing the
  selection and the storm leaving the feed are reported apart (kvnloo, #847).

- Voice can reuse what it outlines. `resolve_area` turns a named place into a
  reusable area, keeping every part and hole, from the same sources as voice
  outlines; a name several countries or states share ("Georgia", "Punjab") is
  asked about unless the view is inside one of them. "Draw an area around
  <landmark>" outlines the mapped area enclosing it, or a 250 m buffer marked
  approximate. `analyst_query` counts inside an area, the area you drew or an
  outline on the map, and `find_imagery` shows the best recent acquisition for
  an area, the view or the spot under the pointer (manjunath22466, #846).
- `osm_query` ("hospitals in Kathmandu") lists places of one kind into a
  session-only OSM Places layer. It is offered only when `OVERPASS_UPSTREAMS`
  is set, and `/api/osm/features` refuses before fetching otherwise; public
  Nominatim is never used for it (manjunath22466, #846).
- Analyst counts that combine flights, military aircraft and local ADS-B are
  named "aircraft". Follow-ups keep the displayed scope and the loaded-data
  caveat until a new scope replaces them (manjunath22466, #846).

- Add source-backed voice outlines without public Overpass calls: bundled Census and
  Who's On First boundaries cover places and neighborhoods, OpenFreeMap tiles
  cover streets, buildings, and grounds, and guarded Nominatim lookup handles
  remaining named areas with bounded caching and usage limits (bilawalsidhu,
  #842).
- Preserve standalone server-token maps, project tile outlines only on demand,
  select building components with their holes independently, preserve non-Latin
  street-name marks, and enforce public Nominatim spacing at fetch invocation.
  Nominatim now requires explicit endpoint configuration (manjunath22466, #842).
- Keep Census labels in filled geometry, handle local dateline outlines in one
  coordinate frame, and require whole settlement names or explicit returned
  aliases while retaining landmark shorthand (manjunath22466, #842).
- Harden and integrate voice outlines with main (manjunath22466, #842).
- Wait for the original building installation before reporting duplicate results,
  including deferred outline installs, without restarting probes
  (manjunath22466, #842).
- Carry actual outline provenance to visible geometry and retain inline map
  credits only while the owning outline is displayed (manjunath22466, #842).
- Require a named building's resolved anchor inside its tile footprint, outside
  courtyard holes, while keeping nearby selection for pointed-at buildings
  (manjunath22466, #842).
- Start each queued building's ground-sampling budget when it reaches the head
  of the queue, keep Nominatim outlines that cross the antimeridian, let an
  unnamed school, university, hospital, cemetery, stadium or zoo area answer a
  grounds ask whose head noun names that kind, keep the shared OpenFreeMap tile
  caches within the 64 MiB budget of the single source traffic and installations
  shared before, fold place names in one shared helper, and exclude Who's On
  First sources whose licence is only listed as CC BY or CC0 "equivalent",
  including the Ottawa, Saskatoon, Gatineau and Madrid records
  (manjunath22466, #842).
- Skip Nominatim place and outline lookups when the server reports that no
  Nominatim endpoint is configured, so a default install sends no request it
  would refuse (manjunath22466, #842).
- Keep the phone credit line on screen when map and outline credits make it
  longer, wrapping it within the screen instead of running off the edge
  (manjunath22466, #842).
- Outline nothing from tiles when the tile under the point failed to load, so a
  neighbouring building or area never stands in for it, and match each of a
  Nominatim name tag's ";"-separated names (manjunath22466, #842).
- Keep bent streets outlined when the geocoded point sits beside the
  centreline, never answer a landmark ask with the park or square around it,
  pick the same-name Nominatim outline that holds the resolved place, and keep
  a new outline when an identical older mark fails to clean up
  (samehkhamis, #842).
- Tighten the remaining voice outline review items: Nominatim name checks use
  the bundled packs' place-name key ("St. Paul" = "Saint Paul"), "E Street" no
  longer matches "East Street" while "E St NW" answers "E Street" near it,
  "Burj Khalifa Tower" still finds the tower, no neighbour standing in
  for a building cut at the tile edge, no cut area answering grounds, https-only
  PHOTON_URL, an interrupted Nominatim dispatch reclaimed after ten minutes,
  no node:sqlite startup warning, and lazily decoded shared OpenFreeMap layers
  (samehkhamis, #842).

- The voice debug log now says why OpenAI Realtime did or did not get a
  viewport screenshot or pointer crop. When an entity-context answer reaches
  the image step, the log records a reason-coded decision and, when an image
  was due, one outcome under the same id: sent, or why it was dropped (a stale
  pointer, a camera move, a newer turn). What is captured, sent and kept is
  unchanged, and no image data or user text is logged (Kevin Rajan, @kvnloo,
  Manjunath, @manjunath22466, #835).

- Add a CCTV control method to select the catalog camera nearest an explicit
  WGS84 point, optionally flying to it. Viewer-nearest navigation uses the same
  coordinate lookup (Kevin Rajan, #808).

- Compress the live flight snapshot on the wire. `/api/flights` gzips its
  cached global snapshot and its regional adsb.lol fallback once per refresh
  and sends that frame to clients that offer gzip: about 860 KB becomes about
  250 KB. Other clients get the same bytes uncompressed, and both answers carry
  `Vary: Accept-Encoding` (daikaginza, #795).

- Answer `405 Method Not Allowed` with `Allow: GET` to anything but `GET` on
  `/api/flights`, `/api/military` and `/api/route`, as the other query proxies
  do. They answered every verb with the same body. The refusal comes before
  rate limiting and any upstream call (daikaginza, #794).

- Run the existing GC-bracketed allocation regression gates on Node 26 as well as Node 24. Keep the current byte budgets so CI catches allocation regressions on both supported runtimes (BreezeDelegate, #766; fixes #39).

- Move the tile budget helpers `utcDayKey`, `normalizeBudget` and
  `isOverBudget` out of the TomTom module into `src/data/tileBudget.js`, so
  other keyed tile proxies can share them. `src/data/tomtomTiles.js`
  re-exports them; behaviour does not change (monwiss, #762).

- Bound the adsbdb enrichment proxy. `/api/adsbdb` had no request limit and no
  cache eviction, so a caller cycling through the callsign or hex keyspace
  could drive unlimited live requests at the free community API and grow
  `.gev-cache/adsbdb.json` without end — every distinct key, 404s included, was
  remembered forever. The route now admits 720 requests/minute per client, an
  IPv4 address or an IPv6 /64 (`GEV_RATELIMIT_ADSBDB_PER_MIN`; one tab's two
  enrichment queues top out at 600), and 2,160/minute across all clients, three
  times the per-client cap. The rest are refused with 429 and `Retry-After: 60`
  before any cache, disk or upstream work. Everyone reaching the server through
  one reverse proxy shares a single per-client budget, so such setups should
  raise `GEV_RATELIMIT_ADSBDB_PER_MIN`. Both enrichment queues already asked
  for a refused lookup again after their 60-second cool-down; they now wait the
  refusal's own `retryAfterMs` instead, 45 seconds for a 429, and the same goes
  for a rate-limited Planespotters photo lookup, which shares the Flights
  queue. Each cache holds
  at most 20,000 entries, dropping the least-recently-written first, an order
  the cache file now keeps across a restart. Entries past the existing 24-hour
  TTL are discarded when the file is read back, and requests that arrive while
  it is read wait for it. Cached answers and response shapes are unchanged
  (daikaginza, #689).

- Stop the OpenSky track-backfill proxy from turning a varied `icao24` into
  unbounded upstream spend. `/api/flights/track` carries an always-on
  30-per-minute per-client limiter (90 global) on upstream calls. A client is
  a socket peer, with the addresses of one IPv6 /64 counted together, so
  users who reach the server through one reverse proxy, or through Docker's
  default bridge network, share one budget. A cached answer, a malformed
  request, or a request that joins a lookup already in flight for the same
  `icao24` is not charged. Concurrent misses for one `icao24` share a single
  upstream call. A `429` from OpenSky `/tracks/all` starts a cooldown for that
  credit bucket, whose deadline a later, shorter `429` never pulls in: until
  OpenSky's retry-after passes, any answer still inside its 60-second cache
  window is served (a fresh `404` included), past that window only a track
  fetched in the last 15 minutes is replayed (never an expired error), and
  other lookups are answered `429` locally instead of asking for 4 more
  credits. The route's `400`, `429` and `502` answers carry
  `Cache-Control: no-store`, like its other answers. The `/tracks/*` bucket
  is separate from the `/states/*` one `/api/flights` spends, so a flights
  cooldown does not block backfill. The existing per-key cache bounds memory
  through its 200-entry and 5 MiB-per-answer caps, not spend. Single-aircraft
  backfill, issued once per selected contact, is unaffected (daikaginza,
  #685).

- Contributor docs: CONTRIBUTING lists what each of the three baseline checks
  needs to run, DATA_SOURCES documents loading a local CCTV source pack, and
  KNOWN-ISSUES points the floor-placement note at its verification script
  instead of a missing report (Gaurav Patidar, @gaurav7902, #210).

- Add Sea Marks (OpenSeaMap) and Ski Pistes (OpenSnowMap) as two raster
  overlay layers under Infrastructure. They drape on the globe stacks and on
  Google 3D, and share links keep each one (Tom-Neverwinter, #114).

- Loading the camera catalog no longer asks for the ground height of every
  camera. Cameras with a precomputed height use it, and on a globe map the
  exact height is asked for as a camera comes into view. With a large catalog
  the lookups passed the terrain service's rate limit, and aircraft, trails and
  other layers could not get theirs (samehkhamis).
- An aircraft rolling along a sloping runway or taxiway rises and falls with
  it smoothly; its model stepped by up to a metre every 50 m (samehkhamis).
- At a past time an aircraft landing where its altitude reads low is drawn
  on the runway, not hidden under it until it reports itself on the ground,
  and its trail with it (samehkhamis).
- A double-click on the map no longer follows or zooms to what is under
  it. The globe's own double-click did that for some layers' markers and
  shapes (earthquakes, cyclones, air quality, news, cables, places and
  others); following something is a click, as for aircraft and ships. The
  Cockpit's double-click and a drawing's finishing double-click are
  unchanged (samehkhamis).
- Aircraft no longer jump ahead or back, and their trails no longer kink,
  when the feed is late. The civil and military layers draw as far behind
  real time as their feed is late (the 90th percentile of recent report
  lags plus 5 s, at least 30 s civil and 15 s military, at most five
  minutes), so an aircraft is placed between two real reports rather than
  dead reckoned past them; the delay changes slowly, and the icons, the
  renderer's live clock, labels, the HUD, detection, the tracked camera and
  the trail all read the same one. Between two reports an aircraft flies
  one smooth curve that leaves each report along its track, sent to the
  renderer as `arc` segments; its trail is its reports joined along that
  same curve, so the icon always sits on it. A late report a coasting
  aircraft missed is eased onto, at most 30% faster than it flies; past
  its newest report an aircraft coasts straight on (samehkhamis).
- A bus, tram or train drawn standing still no longer turns its wheels, and
  its doors open while it is drawn at the stop, not when the report of
  stopping there arrives (samehkhamis).
- The Display panel has a Sky group on a renderer with a sky to set: the
  atmosphere, day and night (sun lighting by scene time), the sun, the
  moon, the stars and the Milky Way's brightness. The choice is kept for the
  next visit; what is not set stays as the renderer draws it (samehkhamis).
- The renderer contract no longer ties a renderer's look to the default
  renderer's: `globe.sky` switches parts of the sky on and off, while how
  the sky, atmosphere, haze, lighting, tone mapping and exposure look is
  the renderer's own. `globe.weather`'s `clouds` is the fraction of the sky
  covered, as observed; clouds are placed by scene time and the wind and
  shade the ground under them where the sun lights it. New conformance
  check `globe.weather.sceneTime` (samehkhamis).
- Selecting an aircraft, a vessel, a train or a transit vehicle no longer
  makes it bigger: it keeps the size and form it had and changes colour (a
  transit vehicle only widens its dark ring). A click on an aircraft, a
  vessel or a train no longer moves the camera to a new framing either: the
  camera keeps its distance and viewing angle, the contact slides to the
  centre over one second, and the camera then follows it from there (a
  vessel, which is never followed, is left centred). A
  follow target asks for this glide with `transitionS` (renderer contract,
  conformance check `camera.follow.transition`); without it a follow frames
  at once, as before. An aircraft chosen by voice, search or a shared link
  is still framed as before (samehkhamis).
- The renderer contract's `models` capability draws the procedural fleet
  models: a model item can carry its glTF bytes (`gltf`, drawn without a
  fetch), a per-axis stretch (`axisScale`), a colour for its tinted parts
  (`maskColor`) and a cut below its origin (`clip: 'belowOrigin'`, a hull at
  the waterline). Aircraft, military, local ADS-B, vessel, transit and rail
  models are drawn through it (samehkhamis).
- A tracked aircraft's trail no longer draws a straight line from its track
  history across a landing or take-off that was not seen: a parked or
  taxiing aircraft whose history ends in the air (often its previous flight)
  starts its trail on the ground (samehkhamis).
- Aircraft from adsb.lol that report no ground track (parked or taxiing
  slowly) now face their reported true heading instead of north, so parked
  models line up with their gates (samehkhamis).
- A renderer can draw weather: the `weather` capability adds `globe.weather`,
  with clouds, fog, haze, rain and snow (each 0 to 1) and the wind they drift
  on. `./render/weather` and `./weather/effects` export the shared rules and
  the strengths of a weather observation. The Cesium renderer does not draw
  weather (samehkhamis).
- Groups of toggles, sliders and notes can be added to the Display panel
  under Effects, with `publishDisplayGroup` from `./ui/display/groups`
  (samehkhamis).
- The globe opens at planet level, the whole Earth in view, instead of
  flying in to Austin. A shared link still flies from
  there to its view. The `startView` option of `createApplicationControls`
  starts it somewhere else, a city for instance (longitude, latitude and
  height, and heading and pitch in degrees) (samehkhamis).
- An application's own tool can take the pointer as Draw does, and its click
  handlers can yield while a tool holds it, as the layers' do (`pointer` from
  `createApplicationTools`) (samehkhamis, #1641).
- `gods-eye-view/annotations` no longer reaches Cesium: the world annotation
  renderer draws its areas, building columns, routes, arrows, rings and
  markers through the renderer's draw port (the Cesium renderer now drapes
  arrows, draws clamped rings by camera height and pulses shape alpha), and
  samples a building's ground through the height service. A click on a
  world mark now hits its draw set (`meta: { annotation: id }`) rather than
  an entity. A viewer with no renderer bound needs
  `gods-eye-view/render/cesium/unbound` loaded once first (samehkhamis).
- `gods-eye-view/application/layers` and `gods-eye-view/standalone/catalog`
  no longer reach Cesium: the weather shells and the wind layer's colour
  shell and flow draw through the renderer's `draw.field` (`rasterShell` and
  `windStreamlines`, which the Cesium renderer now draws), and the wind
  relief is the globe port's `hillshade` surface shading. The flow animates
  as before, and still falls back to the canvas where the renderer refuses
  it. A viewer with no renderer bound needs
  `gods-eye-view/render/cesium/unbound` loaded once first (samehkhamis).
- `gods-eye-view/input` no longer reaches Cesium: the dispatcher takes its
  pointer events from the renderer's input port and its picks from the query
  port. A click's `hit`, `topHit`, `drawHit` and `drill()` hits, and
  `pickAt`'s result, are the renderer contract's `Hit`; positions are plain
  `{ x, y }`; `HANDLER_EVENT_TYPES` is gone. Cesium's own picks stay on
  `event.native` (and `event.pick` and `event.pickWindow`). A viewer with no
  renderer bound needs `gods-eye-view/render/cesium/unbound`
  loaded once first (samehkhamis).
- `gods-eye-view/application/operations` no longer reaches Cesium: ground
  snapping and mesh floor sampling ask the renderer's globe, camera and query
  ports, and see through the caller's draw sets by id (the raw
  `excludeObjects` option and exclusion callbacks are gone). A viewer with no
  renderer bound needs `gods-eye-view/render/cesium/unbound`
  loaded once first, or location framing throws and snaps answer nothing
  (samehkhamis).
- `gods-eye-view/layers/traffic` (and `gods-eye-view/application/sources`,
  which reaches it) no longer reaches Cesium: the layer keys cached road
  heights by the globe port's `surfaceVersion()` and waits on
  `isSettled('surface')`. Heat-lines are always asked for draped; a renderer
  that cannot drape draws them over the surface instead of the layer
  dropping them. A viewer with no renderer bound needs
  `gods-eye-view/render/cesium/unbound` loaded once first (samehkhamis).
- Where the Cesium renderer cannot drape (a WebGL context without depth
  textures), every draped line now draws over the surface, as the renderer
  contract asks: along the surface's curve between its positions, in its
  colour where the surface hides it, hidden past the horizon. Segment colours
  are dropped (it draws in its style colour) and it runs from its first shown
  segment to its last (samehkhamis).
- Moving the time on the timeline draws its first frame sooner with vessels
  on: each vessel no longer asks the browser what kind of pointer the page has,
  which was over 11,000 questions in that frame (Sameh Khamis, #2141).
- Moving the time on the timeline back draws its first frame sooner: each
  moved icon is written with only where it is and how it moves, not its
  whole look, and vessels send theirs to the renderer in one write
  (Sameh Khamis, #2142).

## [0.3.0] — 2026-10-27 — Street Level, On Your Phone, in Your Language

- Show a Street Level view facing 359.5° or more as 0°. The viewer caption
  rounded the bearing without wrapping, so a view facing 359.6° read "360°"
  (Aditya, @Rohilalala, #1431).

- The visual styles and their presets mark their labels with the catalog-free
  `msg()`, so the share-link codec, and any server that loads it, no longer
  bundles every translation catalog (about 0.9 MB) (samehkhamis, #1421).

- Keep a location search that found nothing, or failed, in the field so it can
  be corrected: the query stays, focused and selected, and a persistent
  announced message under the search row says what to do next, instead of a
  toast followed by a cleared and closed field (samehkhamis, #1420).

- Hosts can read share links on their server: the share-link codec and the
  `/share/<code>` address helpers are now package exports,
  `@gods-eye-view/core/share/view-codec` and `@gods-eye-view/core/share/link-path`
  (samehkhamis, #1419).

- Share links are now short: the share button makes `/share/<code>` links
  that open on any copy of the app, follow the aircraft, military aircraft or
  satellite you were following, and fall back to its last-known position with
  a notice if it isn't reporting. A mistyped link is refused instead of
  opening a different view. Long `#v=2` links keep working (samehkhamis, #1418).

- Make Clear All clear the saved and shared layer selection. Layers that a
  context mode had already switched off no longer stay in the share link and
  come back on reload (samehkhamis, #1417).

- Restore a share link opened in an already-open tab. Pasting a link into the
  address bar, following one, or using Back/Forward now moves the camera and
  restores the style, map, panels and layers instead of changing only the URL
  (samehkhamis, #1416).

- Add a Scope checkbox and extend feathering to 200%, retaining scope settings
  across HUD layouts, share links and scenes. First run opens with Scope ON at
  100% feather; explicit settings and historical links retain their values. Give
  Tactical, Operator and Minimal text black backplates only when Scope is OFF,
  including vertical metadata, without changing the original HUD text color, glow or
  opacity. Scope ON retains its original HUD presentation (bilawalsidhu, #1410).
  Keep title and tagline positions stable when toggling Scope, include the eye
  in the title backing, and brighten the two secondary labels only with Scope OFF.

- Remove four modules nothing in the app imports: `src/app/sourceSlot.js`,
  `src/data/flowTiles.js`, `src/data/issPass.js` and `src/data/localGeojson.js`.
  The local GeoJSON layer tests now build layers the way the catalog does, so
  they keep covering `localGeojsonCore.js`. Package exports are unchanged
  (samehkhamis, #1403).

- Aircraft on the ground keep getting ground-height samples after the
  computer's clock steps back, instead of waiting for it to catch up
  (quanticsoul4772, #1399).

- The Sharpen slider at 0 now turns the sharpen pass off instead of still
  sharpening at a low amount (quanticsoul4772, #1398).

- Show a locally heard aircraft tracking 359.5° or more as TRK 0°. The Local
  ADS-B card rounded the track without wrapping, so 359.7° read "TRK 360°"
  (Rudy Celekli, @rudycelekli, #1396).

- Report a fire detection's acquisition time as a UTC timestamp in
  `get_active_fires`. The tool joined FIRMS's unpadded date and time, so a
  00:45 UTC detection read "2026-01-01 45"; it now reads
  `2026-01-01T00:45:00.000Z`. Missing or invalid dates and times remain
  unknown rather than rolling into another calendar day
  (Rudy Celekli, @rudycelekli, #1395).

- Report Docker container health with a local HTTP check using Node, with the
  same port parsing as the launcher (John Rogers, @14traits, #1394).

- Start the Docker install on SELinux hosts such as Fedora and RHEL. Compose now
  mounts the checkout with `:z`; without it the container could not read `/app`
  and stopped with "Cannot find module '/app/scripts/docker-start.mjs'"
  (Anıl Güvenç, @anilguvenc, #1391).

- Render awareness-overlay bearings and courses that round through north as
  `000°`, rather than `360°` (Rudy Celekli, #1390).

- Show cockpit wind from 359.5° or more as 0°, not 360°. Rounding 359.6°
  printed "N · 360°" on the local wind direction
  (Rudy Celekli, @rudycelekli, #1389).

- Show a drawn line of 999.5 m or more as 1.0 km. The draw hint kept metres
  below 1000, then rounded 999.6 m up to "1000 m"
  (Rudy Celekli, @rudycelekli, #1388).

- Show a Contacts entry 999.5 m or more away as 1.0 km. The panel kept meters
  below 1000, then rounded 999.6 m up to "1000 m"
  (Rudy Celekli, @rudycelekli, #1387).

- Show a route leg of 995 m or more as 1.0 km. The route summary and step
  cards kept meters below 1000, then rounded 996 m up to "1000 m"
  (Rudy Celekli, @rudycelekli, #1386).

- Show a route leg of 59.5 seconds or more as 1 min. The route summary and step
  cards kept seconds below 60, then rounded 59.6 s up to "60 s"
  (Rudy Celekli, @rudycelekli, #1385).

- The HUD's AI place summary drops a reply that arrives after the camera has
  started moving, so a summary asked for before a flight no longer names the
  old place mid-flight. Cancelled or partially typed summaries retry even if the place
  context stays the same (quanticsoul4772, #1384).

- Reduce repeated work in aircraft detection candidates by caching unchanged
  callsign/registration text and reusing resolved fleet models. Metadata updates,
  live positions and tracked-aircraft/model handoffs remain immediate
  (samehkhamis, #1379).

- Increase touch-first globe zoom sensitivity to three times the default while
  retaining Cesium collision and distance limits.
- Reuse one delayed display timestamp per civil-aircraft fleet update and cache
  extrapolation coordinate frames until their fix coordinates change. Preserve
  contact counts, movement cadence, tracked motion and ground corrections.

- Turning a layer off frees the memory its entities held. Cesium kept
  removed layers' draw commands in reused per-pass arrays, so Data Centers
  kept 116 MiB after it was switched off, submarine cables 74 MiB and dams
  30 MiB; they now keep 13, 9 and 9 MiB (quanticsoul4772, #1367).

- Aircraft 3D models (Flights, Military Flights, Local ADS-B) skip Cesium's
  dynamic environment map, a sky render and GPU readback per model. With
  ~150 models in the scene at Atlanta on Google 3D, GPU time per frame at
  rest falls from 14.3-14.8 ms to 12.1-12.5 ms; a same-model comparison
  showed no visible change (quanticsoul4772, #1366).

- Drop the decimal when fire radiative power rounds to 10 MW. A 9.96 MW
  detection was labeled 10.0 MW because the one-decimal cutoff ran before
  rounding (Rudy Celekli, @rudycelekli, #1354).

- Count a transit report that is 90 seconds old as one minute. The card kept
  seconds through 89s, then rounded 90s up to "Reported 2 min ago"
  (Rudy Celekli, @rudycelekli, #1353).

- Read a destination heading that rounds to north as 000. 359.6° was shown as
  360° on the destination bearing while the compass tape already uses 000
  (Rudy Celekli, @rudycelekli, #1352).

- Keep a tracked vessel's speed, course, heading and fix time when AISStream
  static data arrives; the static message only merges name, type, destination
  and IMO (rudycelekli, #1351).
- Apply changed static metadata immediately, retaining known fields when a
  later static report omits them, without refreshing the vessel's position
  (samehkhamis, #1351).

- Convert NHC cyclone movement speed from miles per hour to knots, so
  `movement.speedKt` in cyclone query results is no longer about 15% high
  (rudycelekli, #1350).

- Label NHC cyclone classifications by their published meanings: `PTC` is a
  post-tropical cyclone, `PC` a potential tropical cyclone, and subtropical
  systems arrive as `STS` and `STD` (rudycelekli, #1349).

- Wake staged weather imagery on a 150 ms timer while waiting for readiness,
  avoiding a continuous render loop and cancelling the wake when work ends
  (@nu-stats, #1345).

- Phrase slight and sharp ramps as directions, so a ramp reads "slightly left"
  instead of "on the slightly left", and a lane names its side in both
  the proxy response and localized browser instructions
  (Rudy Celekli, @rudycelekli, #1343).

- Keep an impossible wildfire acquisition date off the detection clock, so a
  fire is not labeled with a later day it did not happen
  (Rudy Celekli, @rudycelekli, #1342).

- Reject impossible KartaView photo timestamps, so 31 February is unknown
  instead of rolling forward into March and passing the imagery date filter
  (Rudy Celekli, @rudycelekli, #1341).

- Read a hemisphere letter that is separated from its number, so a search for
  `40.7128 N 74.0060 W` flies there instead of falling through to the geocoders
  (Rudy Celekli, @rudycelekli, #1340).

- Carry HUD LAT/LON seconds that round up to 60.00" into the minutes and
  degrees, so longitude -122.35 reads `122°21'00.00"W` instead of
  `122°20'60.00"W` (rudycelekli, #1339).

- Improve touch selection of aircraft and vessels through the shared contact
  picker, reveal tracked aircraft details when opening Context, support downward
  swipe dismissal of phone drawers while preserving scrolling and controls, and
  enlarge the phone logo (samehkhamis, #1338).

- Evict terrain-height cache entries in fetch-time order without repeatedly
  sorting the full cache, while keeping refreshed points newest and ordering
  restored entries by their fetch time (daikaginza, #1326).

- Add a phone layout for viewports 720px and narrower: the globe stays full
  screen and a bottom tab bar (Layers, Cameras, Context, Search, More) opens one
  panel sheet at a time, keeping attribution visible and scene STOP reachable.
  Adapted from the phone tab-shell in #203 by blearymoth (samehkhamis, #1325).

- Export the KartaView and Panoramax Street Level providers, so a host composing
  its own provider list can offer the keyless providers without Mapillary
  (samehkhamis, #1324).
- A Mapillary source can take a `graphEndpoint`, a Graph API base that adds the
  token itself (such as a same-origin proxy). Its sequence lookups go there
  through the source's transport, and the photo viewer uses MapillaryJS's
  Graph provider at that endpoint, so no client token is needed in the page
  (samehkhamis, #1324).

- Remove dead code across the repository: three modules nothing imports
  (`src/ui.js`, `src/standalone/ui.js`, `src/data/localLayers.js`), exports
  and locals nothing reads, a duplicate copy of the bundled dams data and an
  unused ship model. The app no longer builds an unused default wind layer
  and Bhote Koshi locator layer when it loads. Package exports are unchanged
  (samehkhamis, #1321).

- Validate provider response formats, strengthen camera source checks, and apply consistent API response protections (samehkhamis, #1317).

- Clarify shared field CSS ownership: CCTV owns calibration editor sizing,
  while Radio and Cyber supply explicit field palettes without changing the
  current appearance or native control behavior (mazy1998, #1309).

- Share read-only status badge presentation across CCTV source/frame labels,
  calibration provenance and Weather coverage, preserving status meanings,
  palettes, translations and announcements while preparing the view contract
  for a future Vue migration (mazy1998, #1306).

- Share native dropdown and numeric-field styling across Scene, CCTV, Display
  and Radio controls, with a shared CCTV number-input builder that preserves
  existing precision, validation and commit behavior (mazy1998, #1305).

- Point distances wrap longitude differences across the antimeridian, in voice
  proximity checks and `places_nearby` (quanticsoul4772, #1304).

- `get_wind` flags stale forecasts (`stale`) when the wind proxy serves a
  cached model run (quanticsoul4772, #1303).

- Give ordinary Scene and CCTV actions shared native buttons with consistent
  default, destructive and compact styling while preserving their existing
  behavior and specialized controls (mazy1998, #1302).

- Unify segmented selectors for model coverage, detection allocation, drawing
  shape, Street View and imagery comparison while preserving their existing
  behavior. Keep compact labels such as FILL and FLAT on one line, and let
  collapsed Weather release space to the open rail panel. Reserve the full mode
  button height in Recent Imagery so keyboard focus is not clipped (mazy1998, #1301).

- Add a shared Voice Preview and Settings panel with browser-local preferences,
  inactivity controls and accessible floating provider controls on compact layouts;
  recover inactivity after confirmed audio-less replies, release retired audio
  observers and keep cost warnings visible outside Settings
  (manjunath22466, #1299).

- Add Simplified Chinese (zh-CN) to the language picker, with localized dates
  and readable Chinese labels. Based on translations by @abiyeenzo (#914)
  and @EDIT-Aeterna (#979).
  (German, @gekh, #1298).

- Add the S2 GhostMaps layer: S2 Underground's public KMZ intel products
  (Common Intelligence Picture, 30-day kinetic pull, Border Crisis Map, Iran
  and Yemen products and the newest incident drop) from
  github.com/s2underground/GhostMaps, with one chip per product and report
  cards on click. `/api/ghostmaps` watches the repository's branch head every
  15 s and pushes each new commit to open pages, which reload only the
  products that changed (Black Pine Defense).
- Clear a temporary GhostMaps upstream error and notify open pages when the
  repository becomes reachable again, including when no new edition was published.
- Release packed-image resources when a load is cancelled or fails, respect
  injected or omitted GhostMaps sources, and wait for background cache warm-up
  before removing provider test fixtures.
- Include Simplified Chinese translations and keep the combined voice prompt
  within its existing size limit while retaining all spoken aliases.

- A Street Level provider whose `zoomFor` still answers `{zoom, kind}`, the
  shape before the core went slim, draws its lines again instead of a silent
  blank; an overview level or any answer that is not a whole zoom shows the
  zoom-in hint (asturksever, #1288).

- Give ordinary sliders a shared native control and consistent track, thumb,
  value, focus and disabled styling while preserving feature behavior and
  specialized controls (mazy1998, #1287).

- The Street Level SINCE note sits on the value's line, in its type and a
  size smaller: with KartaView lit it reads ANY DATE (by upload date). It
  had lost its size variable in the Street Level slim-down and rendered
  larger than the value, on a line of its own (asturksever, #1286).

- Keep aircraft route labels on the scheduled airport leg instead of accepting
  its distant great-circle extensions, preserving generous endpoint tolerance
  across the signed-angle branch cut (rudycelekli, #1284).

- Report cached CelesTrak satellite records as stale in the Data Layers row,
  preserving separate core and dense catalog provenance through refresh,
  removal and lifecycle cleanup (rudycelekli, #1283).

- Pause periodic network updates in hidden tabs; the overdue update on return restarts the polling schedule, so the next poll follows one interval later even when that update fails (asturksever, #1282).
- Report and guard browser visibility during Transit QA so hidden-page polling pauses cannot masquerade as playback regressions (asturksever, #1282).
- Require each live city to supply its own feed vehicles in Transit QA; retained vehicles cannot qualify another city (asturksever, #1282).
- Bound the Transit card-anchor probe by observed poll coverage instead of a fixed 20-second window (asturksever, #1282).
- Keep visible-page Transit probes focused through the browser testing API (asturksever, #1282).
- Add a real-browser regression gate for hidden-tab periodic work, explicit refresh, resume and teardown (asturksever, #1282).
- Restore minimized test windows before screenshots so native compositor pauses cannot stall browser acceptance (asturksever, #1282).

- Hold rendering only for animated content (asturksever, #1281).
- Exercise current vector road sources and published camera bounds in Traffic fixture QA (asturksever, #1281).
- Establish browser-level foreground visibility for Traffic QA and reject hidden-page samples (asturksever, #1281).
- Supply CORS headers on cross-origin traffic fixtures and report browser exceptions without disabling browser security (asturksever, #1281).
- Isolate the Traffic keyless browser scenario from the keyed page’s workers and intercepted cache (asturksever, #1281).
- Restore minimized test windows before screenshots so native compositor pauses cannot stall browser acceptance (asturksever, #1281).
- Intercept only Traffic provider URLs, leaving Cesium worker and module loading untouched (asturksever, #1281).
- Settle an unfinished Traffic height correction when the last animated point leaves, so the layer stops reporting loading once its render hold is released (asturksever, #1281).

- Throttle mission hover picks with a trailing check for the last pointer position, and clear stale cursors (asturksever, #1279).

- Reserve singleflight before disk cache reads (asturksever, #1278).

- Bound each height request to one upstream chunk (asturksever, #1276).

- Preserve enable during first-load replacement (asturksever, #1275).
- Release disabled weather camera listeners and make teardown resource leaks fail the browser probe (asturksever, #1275).
- Keep visible-page weather teardown probes focused through the browser testing API (asturksever, #1275).

- Scan the kml root delimiter in bounded time (asturksever, #1274).

- Retire unavailable history and keep local trails (asturksever, #1273).

- Normalize geocoder bias across the antimeridian (asturksever, #1272).

- Reject inherited style keys during restore (asturksever, #1271).

- Respect provider cooldowns and bound tle groups (asturksever, #1270).

- Coalesce refreshes and cool down opensky failures (asturksever, #1269).

- Normalize station tags and retain valid mixed rows; skipped malformed rows still report degraded coverage (asturksever, #1268).
- Correct Radio QA push-to-talk setup to target the mounted voice controller (asturksever, #1268).

- Honor Docker Compose trusted-peer and allowed-host settings from the shell
  or project `.env`, and let `GEV_KEY_SETUP_TRUSTED_PEERS=none` disable gateway
  access to Provider Settings before Vite starts (asturksever, #1265).

- Prevent malformed Overpass filters from blocking the local server, and reject
  cross-site or excessive query requests before reading their bodies
  (asturksever, #1264; fixes #1248).
- Release unread responses from the optional Google-token probe so keyless
  browser validation can settle; the Overpass gate recognizes only that probe's
  expected 404 as an unavailable capability (asturksever, #1264).
- Make tracking arrival checks respect the aircraft update cadence while checking
  orientation on the first reveal, avoiding false failures at faster render
  rates (asturksever, #1264).

- The terrain-heights bounds tests no longer read the checkout's
  `.gev-cache/terrain-heights.json`. Each test gets a cache file of its own, so
  `npm test` no longer fails after the dev server has cached terrain near
  Austin (KnottyDyes, #1244).

- Replace the blocky JPEG sky around the globe with the 9,096 stars of the
  Yale Bright Star Catalogue, drawn as sharp points where they are at the
  scene time, over a soft Milky Way from ESO/S. Brunier (CC BY 4.0). The Sun
  and Moon stay; the anime style hides the Milky Way. Assets: 296 kB (gekh,
  #1243).

- `get_traffic_flow` flags stale cached TomTom tiles and reports the oldest
  tile fetch time (`stale`, `oldest_tile_at`), with pending freshness metadata
  released on failed or cancelled tile reads (quanticsoul4772, #1239).

- Add Taiwan's national freeway cameras from the Freeway Bureau, MOTC to CCTV:
  ~1,800 cameras read at runtime from the official MOTC 2.0 open-data table,
  with on-demand snapshots and attribution. No API key is required; set
  `CCTV_TAIWAN_ENABLED=0` to skip it (419vive, #1237).

- Require a geocoded containment anchor for ambiguous analyst region names,
  preserve boundary provenance and cancellation safety, and retain exact-name
  precedence for natural outlines (manjunath22466, #1235).

- Serve the camera catalog while it refreshes. An expired catalog made every
  camera request wait for the slowest pack to reload; it is now answered at
  once while one background refresh runs, so only the first load waits. Estonia's
  slow Tarktee feeds get 30 s instead of 15 s, so the pack no longer drops out
  on about a third of loads (quanticsoul4772, #1234).

- Harden the Tarktee (Estonia) DATEX2 camera catalog fetches: refuse redirects,
  cancel both response streams when either response fails or overflows the 4 MB
  byte cap, and deduplicate camera IDs before per-pack prioritization
  (yaka0007, #1233).

- Skip bike-share stations with missing, blank or invalid coordinates instead
  of placing them at coerced zero coordinates or accepting out-of-range values.
  Explicit zero coordinates and numeric strings remain supported (Bortlesboat, #1232).

- OpenSky sign-in matches what OpenSky accepts since 2026-03-18. The server
  now reads `OPENSKY_CREDENTIALS_FILE` (the `credentials.json` OpenSky's
  account page downloads) on every platform, not only through the macOS
  launcher, and no longer sends retired username/password Basic auth:
  `OPENSKY_AUTH_MODE=basic` loads anonymously with one warning saying what to
  set instead (quanticsoul4772, #1229).
- Credential-file warnings omit parser excerpts and filesystem error details;
  the path example also works with the macOS launchers.

- Load Ontario 511 cameras again. 511on.ca's camera endpoint now requires a
  free developer key; set `ONTARIO_511_API_KEY` to enable the pack, which is
  otherwise skipped with one log line saying where to get a key
  (quanticsoul4772, #1228).

- The first-run card can be closed on a phone or tablet. "ESC to dismiss" is
  now a button that closes the card the same way ESC does; touch screens read
  DISMISS, and phones no longer hide it, so choosing a mission is not the only
  way out (KnottyDyes, #1226).

- Add continuous globe rotation with direction and speed controls and a globe-fit
  check before starting (manjunath22466, #1225).

- Open God's Eye View from Pinokio in the system browser using the supported
  `popout` menu option. The application's framing policy is unchanged
  (NukeThemAII, #1222).

- Avoid starting or queuing a reply when the local channel rejects a typed OpenAI
  command, while preserving an earlier accepted deferred input
  (Manjunath, #1220).

- Keep NASA FIRMS fire and ALPR camera labels English in voice tool results
  (`track_entity`, `get_entity_context`, pointer context); the voice card still
  shows them in the interface language (daikaginza, #1207).

- Report actual outcomes when voice enables or disables CCTV through the shared
  layer lifecycle, including failed and cancelled changes (manjunath22466,
  #1205).

- Draw CCTV stills at their source aspect on the monitor plane instead of
  stretching them to the 16:9 canvas. Most DOT cameras publish 4:3 frames, so
  every still was widened; they are now centered and pillarboxed on the dark
  the placeholder already ends on (Danielslay86, #1201).

- Color CCTV cameras with a video feed violet. Cameras with an HLS, MP4 or
  WebM feed were the same cyan as stills, so a DelDOT or Statens vegvesen
  video camera could only be found by opening it. Stills stay cyan and the
  active camera stays amber, and focus de-emphasis fades the violet the same
  way (Danielslay86, #1200).

- Keep Space Missions marked STALE when Launch Library 2 falls back to cached
  launch data, and return to NOMINAL after a fresh response without discarding
  retained missions (rudycelekli, #1199).

- Share Launch Library request cache keys across installations refreshing in the
  same UTC minute, identify the app to the provider, and explain that standard
  space-missions access needs no key. Optional higher-rate LL2 tokens are paid
  upgrades; existing local cache and server-only token handling are unchanged
  (rudycelekli, #1197).

- Add nine Spanish city bike systems to Bike Share and `get_bike_share`: BiciMAD
  (Madrid), Valenbisi (Valencia), Bizi Zaragoza, Sevici (Seville), BIKI
  (Valladolid), BiciCoruña, Dbizi (Donostia-San Sebastián), Bilbao Bizi and
  BicinRivas, about 1,840 stations. Station names read underscores as word
  breaks, and station capacity counts docks rather than PBSC's geofenced area
  (ulihhhh, #1190).

- Keep missing launch-pad coordinates unknown so launches use the location
  fallback or stay off the map instead of appearing at 0°N 0°E. Missing stage
  flight numbers no longer show "FLIGHT 0"
  (Rudy Celekli, @rudycelekli, #1186).

- Flights' ground floor works across the antimeridian. The viewer-distance
  check behind the 150 km floor radius and its copy in the photoreal mesh-floor
  sampler subtracted longitudes without wrapping, so two points 21 km apart
  across 180° measured about 38,000 km and low or grounded aircraft just across
  the line from the viewer were never floored. A contact's display corridor
  walked a segment across 180° the long way round, spending its cell budget on
  ground behind the contact, and a contact on the seam lost its cell hysteresis.
  SEARCH NEARBY SITES on a view across 180° searched Google Places around
  longitude 0, on the far side of the globe, with a radius sized from the view's
  height alone; it now searches the view (Aditya, @Rohilalala, #1173).

- Keep missing CCTV numbers unknown instead of reading them as zero. `Number`
  turns null, blank strings and booleans into 0 or 1, and the camera source
  list sends an unknown number as JSON null, so a source-pack camera that left
  out its pose reached the browser as zeros clamped to each field's floor —
  facing north, pitch −2°, FOV 20°, range 120 m, mount 6 m and ground 0 m —
  instead of the defaults (id-hash heading, −17°, 74°, 700 m, 24 m and the
  city's ground); a null or blank position placed the camera at 0,0. The
  server's `toFiniteNumber` and the browser's `safeNumber` now treat absent,
  blank and boolean values as missing. The same conversion also stops a
  Tallinn row with a null heading reading as a confident north-facing camera,
  a Caltrans camera with a blank elevation losing its 150 m ground prior, and
  a TfL or Catalonia camera with a null or blank coordinate being kept at 0,0
  or on the zero meridian (omerbberk, #1172).

- Director shot actions land on the requested shot. A seek to a shot's start
  could round a hair below it and select the end of the previous shot for some
  shot counts and durations (Aditya, @Rohilalala, #1171).

- Fire-perimeter queries handle outlines and holes crossing the antimeridian:
  areas enclosed near ±180° are included, areas at the opposite meridian are
  excluded, and returned perimeter coordinates stay near the dateline. Incident
  cards use the same circular longitude mean and compare multipart outline
  areas along short longitude edges, keeping the card on the largest polygon
  (Arianna Method, @ariannamethod, #1142).

- Scenes keep the "Scene not saved" status when a capture, update, append or
  import cannot be saved, and an unreadable saved project no longer overwrites
  the recovery checkpoint. `startScene()` resolves to its documented result,
  `afterShotId` works without an explicit scene, and `scenesRun` counts the
  distinct scenes queued (djabhi31, #1135).

- Label camera-tool Street View fallbacks as historical Google imagery rather
  than the current camera view; keep unknown frame provenance explicit
  (rudycelekli, #1118).

- Release superseded Google Street View open waits and suppress metadata
  requests whose viewer was unmounted while the service loaded (rudycelekli,
  #1117).

- Exclude aircraft without a reported altitude from requested altitude bands;
  unfiltered aircraft queries still retain them (rudycelekli, #1115).

- A failed Esri Satellite or keyless terrain load still shows OSM or flat terrain
  at once, but no longer lasts the whole session: while the fallback is on
  screen, the real provider is retried in the background (30 seconds, doubling
  to a 10-minute cap) and replaces it live once it loads. Map switches never
  wait for a retry (Aditya, @Rohilalala, #1111).

- Skip TLE sets whose line 1 and line 2 carry different catalog numbers, so a
  spliced catalog cannot pair one satellite's elements with another's; the next
  valid set still parses (VG31OP, #1101).

- Overpass data whose element tags contain a failure phrase ("timed out",
  "runtime error", "too many requests" and similar, e.g. a place named "Timed
  Out Escape Rooms") is returned as data instead of being refused and putting
  the endpoint on cooldown; upstream failures are read from the remark (Aditya,
  @Rohilalala, #1097).

- Military aircraft keep their last heading and speed when an adsb.lol row omits
  `track` or `gs`, instead of turning north and stopping; a grounded row without
  a speed still reads 0 (Aditya, @Rohilalala, #1096).

- Update DOMPurify to 3.4.17, Sharp to 0.35.5 and source-map-js to 1.2.2 for
  GHSA-p98j-92pf-mc4p, GHSA-6688-9rhm-gjv2, GHSA-wq5f-xc86-pv6w and
  GHSA-68fv-2mgg-jv7q; `npm audit` now reports no vulnerabilities (NurstarK,
  #1094).

- Location search accepts two-dimensional WGS84 `geo:` URIs offline, with
  the existing coordinate framing and label. Unsupported URI fields are passed
  to the remaining search providers unchanged (cj-vana, #1071).

- Keyless standalone startup answers an unavailable Google tile-token endpoint
  with uncached 204 instead of a browser-visible 404. Existing providers take
  precedence, and unrelated API routes behave as before. (dvilrgamerz, #1066)

- On Windows, `npm run doctor` and the Pinokio install no longer print Node's
  DEP0190 warning ("Passing args to a child process with shell option true can
  lead to security vulnerabilities"): npm.cmd's fixed subcommand is now part of
  the shell command string instead of an argument array (quanticsoul4772, #1057).

- `aircraft_in_area` and `vessels_in_area` take `group_by` and `stats`, so an
  MCP client can ask which airlines, countries, aircraft types or ship types
  dominate an area, or the average altitude or speed, over every match instead
  of estimating from the returned rows. Airlines come from the ICAO designator
  in each callsign (SWA1234 counts as SWA), so the breakdown works on feeds
  that report no operator; operator and type are counted only where the feed
  reports them. Ship types count by family, so AIS codes 70 to 79 are all
  cargo; type 0 ("not available") and the reserved codes 100 to 255 count as
  unknown. Altitude and speed stats cover airborne aircraft only, so parked
  aircraft do not pull the means down. Every vessel answer, `find_vessel`
  included, now reads AIS ship-type codes as their family and a destination
  with no letters as unknown (quanticsoul4772, #1056).

- Add Hong Kong Transport Department traffic snapshot cameras as a keyless CCTV
  source pack: the public DATA.GOV.HK English locations XML, frames pinned to
  `tdcctv.data.one.gov.hk`, with DATA.GOV.HK Terms of Use attribution. By
  default nearly the full TD catalog (~1,013 cameras; cap 1,100) loads,
  prioritized across Hong Kong Island, Kowloon and the New Territories. Headings
  use the shared id-hash fallback at low confidence. `CCTV_HK_MAX_SOURCES` sets
  the cap (8–1,200) and `CCTV_HK_ENABLED=0` turns the pack off (JCY2515, #990).

- Cross-site pages can no longer fill the terrain-height cache or spend the
  visitor's own `/api/terrain/heights` rate-limit quota through the visitor's
  browser. The route refuses a cross-site `Sec-Fetch-Site` or a foreign or
  opaque `Origin` before rate limiting, cache access or upstream work. Unlike
  the cost-bearing routes it still answers same-origin requests that arrive
  through a reverse proxy, so terrain keeps rendering behind nginx, Caddy or
  Cloudflare instead of falling back to the geoid (Sunil56224972, daikaginza,
  #975).

- Street Level is rebuilt around one small provider registry: Mapillary,
  KartaView, Panoramax and Google Street View share one coverage drawer and
  one photo viewer, one source lit at a time. Floating and docked panels,
  FOLLOW, surface modes, the legend and the Mapillary proxy's disk cache are
  gone; `.gev-cache/mapillary/` from earlier runs is no longer read and can be
  deleted (gekh, #974).

- Cross-site browser requests can no longer spend the TomTom traffic-tile
  budget through `/api/tomtom/*`. The shared same-site gate runs before status,
  cache, and upstream work; same-origin app requests and non-browser local
  callers remain supported (Sunil56224972, #973).

- Recent Imagery: opening DETAILS scrolls its card into view when it opens below
  the fold. The panel used to restore the previous scroll position right after
  the reveal, so the card stayed out of sight (Ian Blenke, #970).

- Harden Vite's filesystem deny list for local-only artifacts: repo `dist/`,
  `.gev-logs/`, and `.gev-cache/` are denied without blocking dependency
  `dist/` directories, and checkout paths containing glob metacharacters are
  escaped before building the root-anchored pattern (blowing-a-raspberry, #948).

- Give each Statens vegvesen camera its own ground height from Kartverket's
  keyless point-height API (CC BY 4.0) instead of one flat 150 m prior, so
  mountain-pass cameras no longer sit hundreds of metres below the terrain
  where neither the point-height prior nor the ground snap resolves. About 850
  of ~855 cameras get a height; the rest keep the old prior. Requests carry 20
  points, the most the API answers from its 1 m terrain model, eight at a
  time; a cold lookup takes about 6–13 s. Cameras over water use the water
  surface rather than the sea-floor depth the API returns there; for bridge
  cameras that is still below the deck. Heights are cached for good and misses
  for 6 h, so a refresh only asks about new or moved cameras. After a
  failing request (a 408, 429 or 5xx, a network error, a request over 10 s or
  an unreadable body) the lookup stops and backs off (Retry-After, else
  30 min, longer than the refresh). The lane waits at most 12 s from its
  start, and only on a cold cache; a slower first lookup leaves the cameras it
  had not reached on the flat prior until the next 15-minute refresh, and
  keeps filling the cache meanwhile.
  `CCTV_VEGVESEN_HEIGHTS=0` turns it off. Follow-up to #929 (trygvehhh, #945).

- Extract a reusable model-free World Packet from the existing voice
  `get_current_view_state` owner without restoring disabled layers to the
  model context. Keep the enabled-only payload, disabled-layer count, source
  provenance, action result and view-state contract; read the layer roster once
  per packet; voice retains the speech/card envelope at its own boundary.
  Credits: original GEV voice/layer contributors and #880 implementation.

- Add optional Gemini Live voice to the standalone app, with a provider chooser,
  server-held API key, microphone streaming, shared map actions and captions.
  Switching providers ends the old conversation and preserves the input mode
  (Manjunath, #872).

- Close the compact Radio disclosure when an adaptive tactical right-rail
  restore directly expands Context, before Space Missions can be covered.
  A repeated Context-open request also clears stale disclosure state.
  Real PanelChrome constructor wiring and the rail reflow path are covered
  by focused regressions. Credits: kvnloo (#816), raysung-2026's original
  #804 report, asturksever's review, and quanticsoul4772's independent
  Windows diagnosis.

- Changelog entries are now one file per pull request. A change adds
  `changelog.d/<pull request>-<slug>.md` instead of editing the top of
  `CHANGELOG.md`, which two pull requests in flight could not share — it was the
  most frequent merge conflict in the open queue, and for six of them the only
  one. `npm run changelog` splices the directory into `CHANGELOG.md` at release
  time and empties it; `npm run changelog:check` reports the batch and changes
  nothing. Fragment text is copied through unchanged (daikaginza, #787).

- Read satellite catalog numbers written in Alpha-5, the TLE spelling of
  numbers above 99999: a letter for the first two digits, skipping I and O
  (`A0000` is 100000, `Z9999` is 339999). The satellites layer converted such a
  field to `NaN`, so every Alpha-5 satellite shared one catalog entry and all
  but the first were dropped as duplicates; the satellite tools read the same
  field as no number, so such a satellite could not be found by it. The layer
  and the tools now decode the field in `src/sources/tle.js`, and reject a
  malformed one (a sign, decimal point, hex, embedded space or stray letter)
  instead of reading part of it as a number. This is Alpha-5 TLE
  compatibility: CelesTrak's TLE feed carries no satellite above 99999, which
  needs the OMM feed (#1191) (Honorius Neogy, #767, fixes #751).

- The dev server no longer watches `.gev-cache` and `.gev-logs`. Providers write
  cache files and logs there while the app runs, and none of it is source, so
  the watcher now skips it; this guards against the DNS-lookup delays heavy
  cache writes have caused, though no difference was measured on current main
  (monwiss, #761).

- Bound what a caller can grow through `/api/terrain/heights`. Every distinct
  5-decimal point was a permanent in-memory entry, a permanent line in an
  uncapped `.gev-cache/terrain-heights.json`, and a live upstream call, with
  nothing limiting the rate. The point cache now holds at most 50,000 entries
  and evicts oldest-first, a cache file above
  24 MB is not read back, and the route is limited to 90 requests/minute per
  client (270 global). Evicting a point costs one refetch, never a wrong
  answer, since terrain does not move. Ordinary use is unaffected: a full
  `test:track` run drives 10 requests, peaking at 8/min (daikaginza, #686).

- Add FL511 (Florida DOT) traffic cameras as an opt-in CCTV source pack:
  the statewide ArcGIS catalog, read a page at a time under a byte cap with
  redirects refused, and frames pinned to FL511's two image hosts over HTTPS.
  FL511's terms limit its content to individual, personal use, and any other
  use (a public deployment included) needs FDOT's express written consent, so
  the pack stays off unless `CCTV_FLORIDA_ENABLED=1`. Headings come from the
  catalog's direction codes, and camera ids come from the image channel, since
  the catalog's ID column repeats across regions. `CCTV_FLORIDA_MAX_SOURCES`
  sets the cap (Danielslay86, #605).

- The client's great-circle distances now come from one shared
  `src/geoDistance.js` (`greatCircleKm`/`greatCircleMeters`, `{lat, lon}`
  points). The Earth radius is standardized on 6371.0088 km, so distances shift
  by about 1.4 ppm and region areas by about 2.8 ppm, and missing or
  out-of-range points return `Infinity` (onionviolet, #287; Rajojha-1, #749).

- The tracked-aircraft descriptor now publishes `verticalRateMps`, on both the
  civil and military layers, so a consumer reading `getTrackedInfo()` no longer
  has to reach past it into the raw poll record for climb/descent. Reported,
  never derived: an aircraft that has not transmitted a rate reads as `null`
  rather than a level-flight `0`.

- Bound how often the GBFS proxy will relay. `/api/gbfs` already restricted
  where it could go — https, an allowlisted host, a station feed path, no
  redirects, a 12-second deadline and a 5 MB body cap — but nothing restricted
  how often, so the dev server would make unlimited requests at a third-party
  bikeshare operator on any caller's behalf. The route now admits 120
  requests/minute per client address, refusing the rest with 429 and
  `Retry-After` before any outbound fetch. The bikeshare layer needs about 15 a
  minute with every catalogued system in range, so ordinary use is unchanged.

- Add nine Ontario transit feeds: TTC, MiWay, Hamilton HSR, Durham Region,
  YRT/Viva, Guelph, Burlington, Barrie and Kingston, each carrying its own
  licence quote and attribution. A feed can now name its own modes, so Toronto's
  trams read "Streetcar" while Helsinki's stay "Tram", and a feed whose route ids
  are internal keys can translate them to the number a rider would say. TTC
  vehicles take their mode from the fleet number first, so replacement buses on
  streetcar routes read as buses and out-of-service streetcars stay streetcars.

- CCTV cameras with identified hardware show the model's datasheet specs. When a
  source names a camera model found in the vendored CCTV Camera Database records
  (CC0), the HUD meta line adds its resolution, night vision and PTZ capability.
  A fixed single-lens model's horizontal FOV fills in when the source states no
  FOV and the pose is not curated (`FOV n° (DATASHEET)`); a PTZ or varifocal
  range is what the lens can do, not its current zoom, so those cameras keep the
  estimate and show `SPEC FOV min–max° (CAPABILITY)` beside it (bassem chagra,
  #452).

- Ship a web app manifest and raster home-screen icons, so adding the app to a
  phone home screen or installing it on desktop uses the God's Eye View mark
  instead of a blank tile. The icons are generated from `public/logo.svg` by
  `node scripts/generate-icons.mjs` and committed, so a plain `vite build` needs
  no image toolchain. The existing SVG favicon still serves the browser tab.
  Manifest paths are relative to the manifest, so a build served under a path
  prefix installs and launches inside that prefix.

- Cyclone advisories no longer go dark while NHC publishes an advisory ahead
  of its nominal time: advisory and position times up to 90 minutes ahead of
  the server clock are accepted (previously 5 minutes), so the whole feed is
  not rejected for about half an hour each advisory cycle.

- Flights age out vanished aircraft again. OpenSky's routine position-less rows
  no longer mark every snapshot partial, which had kept vanished and landed
  aircraft at full opacity for up to five minutes; those rows retain only their
  own aircraft, and a likely-landed one still leaves on the landed limit.

- Add WSDOT highway cameras (Washington State) as a keyless CCTV source pack:
  WSDOT's official Travel Center camera layer, with frames registered only on
  WSDOT's own image host (partner-hosted cameras such as Oregon DOT and City of
  Seattle are skipped). Cameras with a single cardinal `CompassDirection` get
  a high-confidence heading; `B` (both directions), `O`, and unset directions
  use the shared id-hash fallback at low confidence. By default the 250
  cameras nearest Seattle and Spokane load; `CCTV_WSDOT_MAX_SOURCES` sets the
  cap (8–1,200) and `CCTV_WSDOT_ENABLED=0` turns the pack off (bassem chagra,
  #644).

- Refuse still-image cameras on the CCTV media relay. `/api/cctv/media` is the
  live-feed route, but it also relayed any registered still camera through an
  ordinary fetch that followed redirects to any host, passed through whatever
  content type came back and had no cap on the body, bypassing every protection
  `/api/cctv/frame` applies to the same URL. Only HLS, MP4, WebM and MJPEG
  feeds are relayed now; a still camera, or an unknown id, gets a JSON 404
  without an upstream request and is served only through `/api/cctv/frame`.
  The client already loaded stills through `/frame`, so nothing it requests
  changes.

- Add Lithuania's public Via Lietuva / Eismoinfo road cameras to CCTV, with published coordinates, on-demand snapshots, attribution and bounded catalog requests. No API key is required. The pack is opt-in (`CCTV_LITHUANIA_ENABLED=1`) because its camera endpoints are the eismoinfo.lt website backend, not a service listed in Via Lietuva's open-data statement, so the licence for the photos is unconfirmed.

- Add King County road cameras (Washington State) as a keyless CCTV source
  pack: one public King County DOT ArcGIS layer, fetched with an explicit field
  list so its staff-name columns are never requested, and frames pinned to the
  county's own image host and upgraded to HTTPS. WSDOT-owned rows are skipped,
  and city-owned cameras the county hosts credit their owner. The layer
  publishes no facing, so headings use the shared id-hash fallback at low
  confidence. It does publish each camera's hardware, which is served on
  `/api/cctv/sources` as `model` and `manufacturer`. `CCTV_KINGCOUNTY_MAX_SOURCES`
  sets the cap and `CCTV_KINGCOUNTY_ENABLED=0` turns the pack off
  (bassem chagra, #645).

- Add City of Toronto RESCU traffic cameras as a keyless CCTV source pack: the
  ~336 municipal cameras the Ontario 511 pack does not carry — downtown
  arterials plus the Gardiner, DVP, Allen and Lake Shore. The list is the
  City's own open data feed; frames are built from the documented
  `loc####.jpg` convention and a digits-only camera number, so the frame proxy
  is pinned to the portal origin by construction. The dataset publishes no
  camera facing — its `D1`-`D4` fields describe static 2016 comparison images,
  not the live pan-tilt-zoom frame — so headings use the shared id-hash
  fallback at low confidence and are corrected with the calibration gizmo.
  Carries the required Open Government Licence – Toronto attribution. Disable
  with `CCTV_TORONTO_ENABLED=0`.

- Stop one retired bikeshare feed from reporting the whole layer as failed.
  City feeds are fetched independently, but failure was recorded in a single
  flag that only a successful _activation_ cleared — and an already-loaded city
  never activates again. A dead feed re-entering camera range therefore latched
  LOAD FAILED permanently over a map still drawing every other city's stations.
  Failure is now tracked per city: a city that fails beside others still
  drawing marks the layer DEGRADED, polls that all fail over previously drawn
  points read STALE without advancing freshness, and LOAD FAILED is reported
  only when nothing is left to draw. A city that recovers clears its own
  failure, a failure is dropped once its city leaves range or the camera rises
  above the activation altitude, and late results from superseded requests are
  ignored.

  Repointed the three feeds whose operators had moved: Reddy Bikeshare (Buffalo)
  to Social Bicycles, Tugo (Tucson) and Trinity Metro (Fort Worth) to PBSC.
  Dropped CoGo (Columbus) and Broward B-cycle (Fort Lauderdale), whose systems
  have wound down — CoGo's feed reports no stations and last moved a bike in
  March 2025. The three repointed feeds were verified live.

- Add seven Brazilian Bike Itaú (Tembici) cities to the GBFS bikeshare registry:
  São Paulo, Rio de Janeiro, Salvador, Recife, Porto Alegre, Brasília and
  Curitiba (about 1,000 stations in total). These are the layer's first stations
  in South America.

- Add Bike Share Toronto (1,069 stations) to the bikeshare registry. The system
  publishes the same PBSC GBFS v2 feeds as the Austin, Honolulu and Chattanooga
  entries, so it needs no new plumbing; a registry test now holds every city's
  feed URLs against the proxy host and path allowlists, so a city the proxy
  would refuse fails the suite instead of rendering an empty layer.

- GBFS v3 station names use English translations when available, then the first
  usable translation or short name. Empty or malformed names no longer appear as
  `[object Object]` or interrupt station loading; legacy string names remain
  supported in the globe and bike-share tools. Thanks to
  [Kristóf Kékesi](https://github.com/KristofKekesi) (#61).

- Overpass and military-installation disk caches no longer serve answers from a
  previously configured `OVERPASS_UPSTREAMS` instance after it is repointed.

- A Radio Browser mirror answering 204, 205 or 304, or a status outside
  200–599, no longer crashes the local dev/preview server. Null-body statuses
  get an empty body; anything else that cannot become a response fails that
  mirror so the next one is tried.

- Snow flakes sway within a fixed range instead of drifting sideways faster the
  longer the app runs; the Wind setting still scales the sway.

- The right rail ignores panels that other CSS hides, such as during an event
  view, so they no longer force one-panel-at-a-time layout or collapse visible
  panels. Panels the rail collapses itself are still restored.

- Coordinate searches refuse empty latitude or longitude components instead of navigating to an unintended location.

- Bing Aerial and Bing Labels request HTTPS tiles on HTTP localhost through
  their ion-backed providers, retaining ion and per-tile attribution without
  widening the Content Security Policy.

- Add New York City traffic cameras from the NYC DOT Traffic Management Center
  as an opt-in CCTV pack. NYC DOT requires a data-sharing agreement for the
  camera feed, so the pack is off unless `CCTV_NYC_ENABLED=1` is set by an
  operator who holds one; otherwise no request reaches NYC DOT. NYC DOT's
  requested disclaimer is in the Data attribution popover. The camera list is one keyless JSON request to
  `webcams.nyctmc.org/api/cameras`; frames are stills synthesized from each
  camera UUID on that same host, so a catalog field cannot steer the proxy
  off-host. Offline cameras are dropped. Once enabled, the 250 cameras nearest
  the five borough cores load and `CCTV_NYC_MAX_SOURCES` changes the cap. The catalog-wide ceiling is
  unchanged; extra cameras share it round-robin with the other packs.

- Spanish interface (`es`), translated by @meirm (#602) and reviewed against the
  current English.

- Interface localization, starting with Russian. UI text is marked with
  `t()`, `tn()` (plurals) and `msg()` in code and `data-i18n*` in markup, keyed
  by the English text itself; each language is one flat JSON catalog
  (`src/i18n/locales/ru.json`). The language comes from `?lang=`, the language
  picker (the globe button in the bottom-right corner), then the browser
  language; English stays the default and the fallback. `npm run i18n`, also
  run by `npm test`, fails on missing, unused or broken translations. Built on
  the i18n foundation by @meirm (#601), with the Russian catalog started
  from #312. It also fails on UI text that is not marked at all.
- Street Level counts unique tiles before ranking so overlapping dateline halves
  in polar views do not waste slots in the 16-tile overview budget.

- Directions no longer shows a truncation notice for a route with exactly 200
  turns, and a roundabout at the 200th turn keeps its exit distance.

- Weather records keep missing conditions unknown and refuse summaries without a measured temperature.

- Tool string length validation counts Unicode characters correctly, including characters outside the basic multilingual plane.

- Director timeline seeks cross the dateline along the short longitude arc.

- Keep unknown GBFS availability counts neutral instead of turning null or empty
  values into zero bikes.

- Recent Imagery continues past malformed records in full catalog pages, respects the requested record limit, and reports results as truncated when that limit drops valid records.

- Regional articles retain unknown publication times when compact source dates do not identify a real calendar instant.

- Add Detroit (MoGo), Pittsburgh (POGOH), Aspen (WE-cycle) and Kona & Hilo
  (HIBike) to the GBFS bikeshare registry, the layer's first stations in
  Michigan.

- Treat explicitly current, complete empty vessel coverage as a successful update,
  clearing obsolete contacts while retaining stale or incomplete snapshots.

- Custom Street Level provider switches survive share links and stored state
  using URL-safe stable provider IDs and a shared boolean-switch codec; existing
  Mapillary links keep their meaning. Explicit provider toggles reach durable
  state without adopting unrelated live switch changes.

- Directions and Recent Imagery accept replaceable acquisition sources, including
  route transport, imagery catalog, thumbnails, tile templates and attribution.
  Explicitly removing either source leaves its layer unavailable; standalone
  defaults preserve the existing providers.

- Catalog source availability no longer modifies layer objects; unavailable
  tooltips use layer display names.

- Street Level with no providers uses the shared unavailable state and refuses
  activation before initialization, while keeping its layer identity visible.

- Application source configuration accepts replacements and explicit removal.
  Missing catalog feeds leave their layers unavailable without blocking startup
  or making fallback requests; malformed supplied feeds remain configuration errors.

- Street Level providers are optional in application composition. Omitting a
  Mapillary source no longer prevents startup; callers can inject a different
  provider list or an empty list without changing layer identities or share links.

- Vector tile sources take their allowed tile origin from the configured
  `tileJsonUrl`, so repointing only that URL at a mirror loads tiles from the
  mirror or fails visibly instead of silently using OpenFreeMap. Thanks to
  [daikaginza](https://github.com/daikaginza) (#935).

- MCP setup examples use the app's default port, `4173`. Thanks to
  [Huanyi Xie](https://github.com/xiehuanyi) (#934) and
  [shirunjies8-png](https://github.com/shirunjies8-png) (#959) for the same fix.

- Voice revisits numbered analyst records through current layer snapshots and
  preserves resolved pin coordinates. Requested analyst lists and rankings can
  speak returned items alongside the exact count and coverage caveats. Failed
  actions settle the voice card without reviving cancelled turns. Coverage
  benchmarks reject invalid calls before accepting semantic matches.

- Street Level is included in the voice layer manifest for visibility toggles;
  imagery is not exposed as countable analyst records.

- Voice debug logs omit complete tool-result bodies and serialized function
  outputs by default, including location queries and generated spoken replies.
  `GEV_VOICE_LOG_CONTENT=1` retains them for explicit content debugging.

- Unqualified Alps searches use the bundled European range for navigation
  and annotations instead of a same-named peak returned by a geocoder.
  Coordinates, supplied presets and geographically qualified place names
  keep their precedence; annotation proximity and containment guards remain.
- Contacts analyst follow-ups retain the snapshot's distance ranking rather
  than switching to the camera. Requested radii and explicit scopes remain
  authoritative, and a request for a list still requires an analyst query.
  Analyst speech names stale or degraded feeds and withholds authoritative
  counts when unavailable. The existing NOTES disclosure preserves complete,
  deduplicated coverage and source caveats, including crowded results.
- The voice card shows analyst counts ("At least 250,000 aircraft …") with
  their scope, feed window and caveats, and marks partial answers. Analyst
  speech uses the same deterministic headline, preserves lower bounds and says
  when an answer is partial. Follow-ups retain unanswered-layer coverage, and
  keep the original scope label when they narrow a remembered result.
  Contacts-window answers read one immutable panel snapshot, mark a 20,000-row
  layer cap as a lower bound, and commit that displayed cohort only after
  cancellation checks pass. Concurrent analyst calls from one model response
  remain independent; a stopped or replaced user turn still cancels them.
- Voice answers are shorter and fill slow work instead of going silent. Slow
  or multi-step requests may open with one short spoken plan; instant ones
  just happen. Tool results carry a code-built `say` line and a `display`
  card: sources and notes stay on screen, a caveat is spoken only when it
  changes the answer, and "at least" and partial answers are always said. A card above the mic shows captions, the plan's steps and the
  result. When a tool that reports steps (layers, place lookups, outlines,
  nearest-aircraft) is still running after 1.5 s its current step is spoken
  once; others say "still working" once after 8 s. A soft
  tick plays in push-to-talk. Holding Space while the assistant talks cuts it
  off. Each turn writes latency and speech figures to the debug log
  (`node scripts/voice-turn-spans.mjs`). Captions of what you say are
  counted in the voice cost meter; the debug log leaves out what was said
  unless `GEV_VOICE_LOG_CONTENT=1`.
- Point and ask: hold Space with the cursor on an aircraft, ship or spot on
  the map and say "what's that", "track that one" or "how many flights
  around here". A reticle marks the point and the voice card shows what
  "this" meant. In open mic it works when you have just moved the cursor
  there. "The second one" picks from the last numbered list. Asking about
  "the last one" resolves to the last of the five rows actually shown, and
  referent-only tracking calls are accepted while empty targets are rejected.
  Asking about
  bare ground up close gives the assistant a small crop of the map around the
  point. A slow render gets one bounded second frame request, while hidden,
  stale, moved-camera, invalid and oversized captures still fail closed.

- Add a keyless Air quality layer to the Weather group, with Environment and
  Climate Change Canada's AQHI as the first registered provider. Readings carry
  `{ provider, scale, value, band }` so another network can be added without
  inventing a shared numeric meaning across indices that do not share one; the
  row and readout both state that coverage is Canada only. The WEATHER card
  shows the band legend and the highest readings currently in view. AQHI is
  reported as an integer from 1 with an open-ended "10+", so readings round to
  that published form rather than the decimal precision the API returns.
  Readings older than six hours are dropped, and the layer reports `stale`
  through `getStats()` (also when every observation was dropped) so feed
  provenance cannot describe an aged feed as live. Voice can switch it on and
  query readings by value, band, station and observation time.

- Bound six upstream body reads (FIRMS CSV, CelesTrak TLE groups, adsb.lol
  `/v2/mil`, TomTom flow tiles, OpenSky `states/all` and adsbdb lookups) with
  streaming size caps that cancel the body at the cap or the route's deadline;
  the adsb.lol military poll gains a deadline of its own. An oversized OpenSky
  snapshot is not retried, and an OpenSky 429 starts its cooldown before the
  body is read.

- Keep later satellites when a TLE catalog entry is missing an orbital line.
  The parser skips the incomplete set and resumes at the next complete named
  set, instead of losing the rest of the group (#906).

- Satellite clouds keep Clouds only / Full as quick endpoints and add a continuous
  cloud-filter slider: 0% is Full, 100% is the existing brightness key, and
  intermediate values blend the keyed alpha. The slider commits on release to
  avoid restaging imagery for every drag event. Filter percentages round-trip in
  share links; legacy mode codes retain their old endpoint meanings. Background
  panel refreshes preserve the pending drag value until release. Contributed by
  [NotProniss](https://github.com/NotProniss) (#1084).

- Street Level: Panoramax is the fourth provider, keyless. Light its chip
  (orange; off by default, one provider at a time): below about 60 km the
  federated commons' sequences draw as lines from `api.panoramax.xyz` vector tiles. A click on a
  line opens that sequence's picture nearest the click without moving the
  camera, flat or 360°, with cones along the sequence around it and ‹ › /
  ← → following the picture's own links. The 360° and since filters apply,
  in the lines and in the lookup. The caption names each picture's author
  and licence (CC BY-SA 4.0, Licence Ouverte 2.0…) and links to it in the
  Panoramax viewer. HD originals load once, only when the viewer is wider
  than the 2,048 px version (a panorama: expanded), and every download stops
  when the photo changes; an image whose header declares more than 64 MP is
  refused before it decodes. Share links carry it as
  `0.m.0_0.r.google-0*kartaview-0*panoramax-1` (`0.m.0_0.r.panoramax-1` works
  too). KartaView's photo viewer
  is now shared (`photoViewer.js`, `panorama.js`); in it, for KartaView too,
  Esc clears the selected drive before it collapses the panel. Lines are
  simplified and drawn within a point budget (a tile's unsimplified lines
  over Paris hung the tab), decoded in slices so the globe keeps moving,
  and kept; the cones' tiles have their own connection, and the open
  picture's tile draws its cones before its neighbours arrive.

- Flights and Military Flights highlight emergency transponder broadcasts in
  fleet billboards, 3D models and Cockpit contacts. Colors update when a status
  starts or clears. Emergency squawks outrank ADS-B priority statuses; GEV
  reports minimum fuel and lifeguard without red tint. Cockpit names the code
  or ADS-B status, and analyst/voice results retain broadcast provenance and
  the latest known contact time. One omitted ADS-B status poll during a source
  switch may retain the previous status if the squawk is unchanged; an explicit
  clear takes effect immediately. Broadcasts are not confirmed incidents.
  Contributed by [Leo Pechnicki](https://github.com/leopechnicki) (#856).

- Street Level: KartaView is the third provider, keyless. Light its chip
  (purple; off by default, one provider at a time) and zoom in below about
  6 km: the lines are the streets KartaView has photos of (z13–14 tiles from
  `api.kartaview.org`). A click on a line opens the photo nearest the click
  without moving the camera, flat or 360° (a small WebGL panorama: drag to
  look, wheel to zoom), with cones along its drive and ‹ › / ← → to step
  through it. The caption links to the full-size photo (KartaView's photo
  pages fail for signed-out visitors), and the globe credits "© KartaView
  contributors, CC BY-SA 4.0". Share links carry it in the provider
  switches (`0.m.0_0.r.google-0*kartaview-1`). Archived photos (KartaView
  answers 409) are skipped by the click and by ‹ ›. Shift+← →, ↑ ↓, + − and
  pinch look around a 360° photo. The open photo's marker is a purple view
  cone pointing along the drive (KartaView's own compass headings are often
  0 or far off). The IMAGERY (ALL / 360° / FLAT) and SINCE filters apply to
  KartaView as to Mapillary: its lines are filtered by KartaView's own
  server (its filtered PNG tiles, as a mask over the JSON lines), and the
  photo a click opens, and the cones, by each photo's projection and upload
  date. KartaView's SINCE is the upload date (all its server can filter by);
  a note under the slider says so while KartaView is lit (`sinceBasis:
'upload'` in the provider contract).
  Mapillary's line coverage and sequence cones are now shared by both
  (`lineCoverage.js`, `sequenceCones.js`).

- Street Level: Google Street View is the second provider. On the Google 3D
  map (Google's terms keep it off other maps), light its chip (off by
  default: every panorama is billed to the Google Maps key, which needs the
  Maps JavaScript API) and click a street, or press OPEN STREET VIEW, to
  open Google's own panorama in
  the panel, with its arrows, the address and month in the caption, a link
  to Google Maps. Share links carry it in the provider switches
  (`r.google-1`). One provider is lit at a time (lighting one switches the
  other off), Mapillary by default since it is free. Street View's panoramas
  are all 360°, so the IMAGERY and SINCE filters apply to
  Mapillary only and hide while GOOGLE STREET VIEW is lit; its globe marker
  is a Google-blue view cone.

- Add an experimental ChatGPT/Codex OAuth option for cloud voice in Provider
  Settings. API-key voice remains the default. Local sign-in can start from
  the auth button and reports completion, failure, timeout, or expired
  credentials. OAuth credentials stay on the server; local routes require
  loopback access and same-site requests. OAuth sessions retain usage data
  and show unknown cost; caption transcriptions are counted rather than
  priced into the API-key cap. The auth button keeps keyboard focus after a
  mode change, and pending sign-in does not discard text in the key fields.
  Thanks to [Shayan Khan](https://github.com/devv-shayan) for #621 and
  [TheSmokeDev](https://github.com/TheSmokeDev) for the credential handling
  from #653.

- **Docker install path.** `docker compose up` builds on CI's Node 24.14.0 image,
  pinned by digest, and serves the app on `http://localhost:4173` with no local
  Node install. The repo is bind-mounted and the container runs as the host user
  (never root), so `.env`,
  `.gev-cache`, and `.gev-logs` persist on the host exactly as they do under
  `npm run dev` — Provider Settings included. The launcher
  (`scripts/docker-start.mjs`) trusts the container's gateway address for that
  panel, since that is where Docker delivers the host's own browser from; the
  opt-in behind it, `GEV_KEY_SETUP_TRUSTED_PEERS`, takes exact addresses only
  and is unset (so loopback-only, unchanged) under every other launcher.
  Thanks to [jklaze](https://github.com/jklaze) for finding and diagnosing the
  container-to-host 403, and to [14traits](https://github.com/14traits),
  [PoBruno](https://github.com/PoBruno) and [milu70hub](https://github.com/milu70hub)
  for testing on Apple silicon, Docker Engine on Linux, and NAS hosts.

- Stdio servers from one install share a panel key so a page read from one
  process can make requests through another. Concurrent malformed-key repairs
  now select one winner; unavailable storage or a busy repair retains the
  logged per-process fallback. Thanks to [Jibran Tahir](https://github.com/jibraaan)
  for #958, [MarvinNL046](https://github.com/MarvinNL046) for the report and
  proposed diagnosis in #927, and [kvnloo](https://github.com/kvnloo) for identifying
  the repair race. Windows/Claude Desktop Cowork confirmation remains outstanding.

- Street Level: street-level imagery from providers, Mapillary first (free
  client token, CC BY-SA 4.0). A right-rail panel holds a chip per provider,
  360°/flat and captured-since filters and an embedded viewer with EXPAND and
  FIT/FILL. Coverage lines (below 60 km) and image cones drape on terrain and
  Google 3D tiles; opening a photo frames it with one camera flight. Share
  links carry the provider switches, the filters and the panel's collapsed
  state. A server proxy adds the token to Mapillary coverage tiles, trims and
  caches them for 24 h, refuses cross-site requests and redirects, and limits
  load per IP and upstream. The panel reads KEY REQUIRED without a token and
  KEY REJECTED when Mapillary refuses it.

- Add Norway's city bikes to the Bike Share layer: Oslo, Bergen and
  Trondheim Bysykkel (Urban Sharing), Kolumbus Bysykkel in Stavanger and
  Farte Bysykkel in Skien/Porsgrunn (Entur Mobility), and Bysykkel
  Lillestrøm (JCDecaux), about 760 stations in all. Every feed is keyless
  GBFS. `gbfs.urbansharing.com`, `api.entur.io` and `api.cyclocity.fr` join
  the proxy allowlist; the last two are kept to their GBFS paths. The proxy
  now sends `Client-Identifier: gods-eye-view` on every request and
  `ET-Client-Name: gods-eye-view-bikeshare` to Entur, as the operators ask,
  and accepts Entur's extensionless feed paths. Attributed under NLOD and
  Licence Ouverte. `get_bike_share` covers the six systems too.

- Add Norway's road cameras from Statens vegvesen as a CCTV pack. The camera
  list is one keyless GeoJSON request to the agency's OGC API view of its
  DATEX 3.1 CCTV table, so no DATEX account is needed. Every working camera
  loads (~850; faulty ones are dropped) under one "Norway" category, and the
  ~135 working cameras that publish HLS play as live video through the existing in-memory
  relay with the still as fallback. Frames and manifests are pinned to each
  camera's own path on the agency hosts. `CCTV_VEGVESEN_ENABLED=0` disables
  the pack, `CCTV_VEGVESEN_MAX_SOURCES` caps it (keeping cameras nearest the
  largest cities) and `CCTV_VEGVESEN_VIDEO=0` keeps stills only. Attributed
  under NLOD 2.0.

- Add Catalonia (Servei Català de Trànsit) as a keyless CCTV source pack: ~130
  cameras from a WFS/GML feed that aggregates SCT's own highway cameras with
  hotlinked Barcelona and Terrassa municipal cameras, each partner named as a
  credit beside the shared provider. Ambient-card refresh paced to 3 minutes,
  matching the empirically observed upstream cadence. `CCTV_CATALONIA_MAX_SOURCES`
  sets the cap and `CCTV_CATALONIA_ENABLED=0` turns the pack off. The catalog
  is fetched over https with redirects refused and a 1 MiB body cap, and frame
  links carrying userinfo or an explicit port, or outside the publisher's frame
  directory, are rejected even on an allowlisted host. Camera ids come from
  each frame's SCT camera file or image path rather than the feed's
  restart-dependent feature id, and rows the feed repeats collapse to one.

- Import your own GeoJSON, KML, KMZ and GPX files from DISPLAY or by dropping
  them onto the app. Show, hide, fly to or remove each file for the session.
  GeoJSON/GPX draw on the ground; KML retains its styles and explicit heights.
  Large repeated-style exports use shared local pins, while recorded track
  vertices and segment gaps stay intact. Imports respect newer camera gestures,
  leave the shared clock alone, and report malformed or oversized files.
  File bytes stay on the device; rendered overlays may appear in shared map
  screenshots. Thanks to [Chase Mills](https://github.com/kapturner) (#925).

- GNSS Integrity (Events, voice-addressable, share token `3`) draws navigation
  accuracy scores from a keyless regional adsb.lol sample; aircraft-level analyst
  queries are unavailable for these aggregate cells. Cells do not intercept
  map clicks. Pan/zoom refreshes automatically; feed failures retain the display
  and explain the next retry. Aircraft-reported quality includes MLAT-positioned
  contacts after GPS loss, excludes TIS-B/MLAT-derived quality, and locates GPS-loss
  evidence at the last good GNSS position when available. Scores discount one
  bad aircraft per cell and retain 30 minutes of visited-view evidence; they
  do not confirm jamming. See [method and limits](DATA_SOURCES.md#gnss-integrity).
  Contributed by [Leo Pechnicki](https://github.com/leopechnicki) (#855).

- Live HLS cameras play on a page opened over plain HTTP from another machine
  (`HOST=0.0.0.0`). The client lease id came from `crypto.randomUUID`, which
  browsers only expose in secure contexts, so starting a live feed threw
  before playback. The id now falls back to a v4 UUID built from
  `crypto.getRandomValues`, which the server's lease check accepts.

- Move Google geocoding behind the local server. Forward and reverse lookups now
  go through `/api/google/geocode` and `/api/google/reverse-geocode` with the
  server key, joining Places and Street View. Google's Geocoding web service
  refuses referrer-restricted keys, so the previous browser call left
  `SECURITY.md`'s advice and working search mutually exclusive: the bundled
  browser key had to be unrestricted for search to work at all. That key now
  needs only the Map Tiles API and the Maps JavaScript API (Street View). Keyless sessions and the Photon/Nominatim
  fallback order are unchanged.

- Voice can switch on every shipped data layer (the two scene-driven
  Bhote Koshi layers stay scene-only), including transit, Recent
  Imagery, wind, the weather layers, cyclones and mapped installations, and
  understands their spoken names ("buses", "hurricanes", "military bases").
  One voice manifest (`src/voice/layerManifest.js`) generates the tool enums
  and aliases, and a unit test fails when a new layer has no entry.
- `analyst_query` counts up to 250,000 loaded records per layer instead of the
  first 2,000, and says when a layer went past that (`complete: false`). It
  also answers over bikeshare stations, transit vehicles, rocket launches,
  cyclones, ALPR cameras, mapped installations, local ADS-B aircraft and fire perimeters; fire
  records carry their sensor (VIIRS or MODIS).
- Unknown fields, operators, units, value types, scope kinds and invalid
  centres are refused with the allowed values instead of answering zero or widening to anywhere. A
  layer that is off, still loading or unavailable is reported as such, not
  as a count of zero; a partly answerable query is marked `partial`.
  Distance sorts honour `sortDir`, a written unit such as `altitudeM(ft)`
  converts, and large rankings no longer sort the whole set.
- Results carry `lat`/`lon` for each item and a `display` object with the
  scope, the feed window (earthquakes and fires cover the last 24 h) and any
  caveat for the screen. The model is asked to answer in one short phrase.
- The weather and Recent Imagery panels can be opened by voice.

## [0.2.1] — 2026-10-02 — God's Eye View through Your Agent (with security fixes and other features)

- Ship each bundled data pack once. The region, marine, admin-boundary,
  county, military-name and neighborhood packs were emitted twice by the
  production build, as the JSON the browser fetches and as an unused
  JavaScript copy; `dist/` drops from 54 MB to 42 MB. Under Node the loader
  reads the JSON file directly (reporting that Node 24.14 or newer is needed
  on a runtime too old to do so), and a test keeps app code from importing a
  pack as a module.

- Apply the Host check before the app's own routes. Vite installs its Host
  check after the middleware that plugins add, so the provider and `/api`
  routes used to answer any Host, including a DNS-rebinding name, in every
  mode. A first-running middleware now applies the same allowed hosts on the
  dev and preview servers.

- Refuse cross-site browser requests to the cost-bearing and log endpoints
  (`/api/realtime/token`, `/api/openai/hud-summary`,
  `/api/google/nearby-places`, `/api/google/text-search`,
  `/api/realtime/debug-log`): a foreign or opaque
  Origin, a cross-site `Sec-Fetch-Site`, or proxy forwarding headers get 403,
  while loopback tools and LAN use keep working. The dev and preview servers
  send one shared Content-Security-Policy (James Sumpter, #242).

- The voice debug log records the server's own time: a record can no longer
  supply its `loggedAt`. The dev and preview servers also send
  `X-Content-Type-Options: nosniff` (findings by Sunil, #710).

- Keep the Host-header check when binding to all interfaces. `HOST=0.0.0.0`
  used to accept any Host; the dev and preview servers now accept IP
  addresses, `localhost` and the LAN hostnames listed in `GEV_ALLOWED_HOSTS`
  (suffix and wildcard entries are ignored), which also keeps DNS-rebinding
  names out in LAN mode. The `.local` suffix is no longer accepted by default;
  list such a name explicitly (Puspo Aditya, #97, fixes #21).

- Throttle the cost-bearing proxies by default instead of on request. The
  OpenAI endpoints (`/api/realtime/token`, `/api/openai/hud-summary`) now allow
  30 requests per minute per client IP and the Google Places endpoints
  (`/api/google/nearby-places`, `/api/google/text-search`) 120 — the caps the
  Pinokio build already ships, so the packaged app is unaffected and only an
  unconfigured server changes, from unlimited to what the product already runs
  with. `GEV_RATELIMIT_OPENAI_PER_MIN` and `GEV_RATELIMIT_GOOGLE_PER_MIN` still
  override the caps, and exactly `0` disables them; a value that cannot be read
  as a number now falls back to the default rather than to unlimited, so a typo
  cannot silently disarm the guard (daikaginza, #683).

- Tighten the local MCP server and embed mode. The panel's `panel_request`
  needs the key in its MCP server's panel page, and refuses Provider
  Settings, credential and model endpoints, `/mcp` and development server
  routes in any letter case, encoding or dot suffix; panels on one server share six
  requests in flight, and further requests wait their turn. `/mcp` applies Provider Settings' proxy and sharing checks,
  requires a Host on the port it reached and an Origin from that host, and
  times out request bodies after 30 seconds; stdio honors
  `notifications/cancelled`. Embed mode is no longer framable unless
  `GEV_EMBED_FRAME_ANCESTORS` allows the framing page, and view answers go
  only to the origin that sent the view. SECURITY.md describes the MCP surface
  and the panel's browser keys.

- Cockpit now enters on the existing matching map style while keeping one fixed,
  duplicate-free carousel over `Normal / CRT / NVG / FLIR / Anime / Noir / Snow`.
  Normal remains a real unfiltered option; Cockpit-only choices still restore
  the captured map style through both Exit Cockpit and Reset.
- Cyber's compact right-rail and Cockpit utility buttons now center their glyphs
  vertically and share the same inset and edge alignment.
- Keep Cyber Voice help/error popups and Location/Visual Presets pins clear of
  their decorative frames. Leave space above attribution for its full logo row.
- Add an intentionally future-facing, opt-in panel surface contract for new
  panels to inherit compatible Normal, Cyber and Cockpit styling. Its first
  production adopter will land separately after this change.
- Restore the user's previous visual preset when they explicitly switch from
  Cyber to another HUD layout, without overriding scene or shared-link state.
- Move the aligned Cyber side-panel rails upward on desktop so the left stack
  clears the lower coordinate card; keep Cockpit's independent visor layout.

## [0.2.0] — 2026-10-02 — God's Eye View through Your Agent

- Show God's Eye View inside AI conversations. Answers that can be shown
  include a view (camera, layers, style, map, marks, something to follow),
  and `show_in_gods_eye_view` displays it as the live globe in clients that
  support MCP Apps, such as Claude Desktop and the Codex and ChatGPT desktop
  apps, and as a link everywhere else. The panel loads the app's panel build
  (`npm run build:panel`) and its data through the MCP server, so a local
  server needs no HTTPS or tunnel. `?embed=1` shows the globe alone for pages
  that frame the app.

- Add tools for language-model clients and a local MCP server, served over
  stdio by `npm run mcp` and over HTTP at `/mcp` on the development and preview
  servers for local requests only. `npm run mcp`
  serves earthquake, active-fire, launch, aircraft, ship, satellite, camera, radio,
  place, routing, bike-share, transit, traffic, weather, cyclone, fire-perimeter,
  terrain, installation and map-feature queries, plus a situation brief, over
  stdio to clients such as Claude Code, reading
  from a running app. Tools are defined
  once in `gods-eye-view/tools`, reuse the layers' source factories, and are
  exposed through the protocol adapter in `gods-eye-view/tools/mcp`. The
  catalog also covers weather maps, wind, recent imagery, submarine cables,
  license plate reader cameras, datacenters and dams, the Bhote Koshi flood,
  military awareness and links that open the app over an area with layers on.
  Voice offers the same queries next to its app actions.

- Public Overpass instances are no longer used by default. Street Traffic
  roads come from TomTom flow tiles, OpenFreeMap vector tiles, or both, chosen
  on the layer row (TomTom / OSM / Hybrid) or with `?trafficRoads=`. With a
  TomTom key the default is Hybrid: TomTom roads with live flow, plus
  OpenFreeMap roads TomTom does not cover, simulated. Without a key every
  choice draws OpenFreeMap roads. TomTom mode shows only roads with flow; OSM
  mode matches TomTom flow onto OpenFreeMap roads for congestion colors,
  speeds and closures, and unmatched roads stay simulated. Road failures name
  OpenFreeMap and retain HTTP status or timeout reasons separately from TomTom.
  Flow coverage counts
  rendered dots on roads with flow; mapped military areas come from OpenFreeMap and
  follow settled camera changes with cached tiles and retained site entities.
  Superseded requests preserve the next view’s pending load.
  Tile and API transports can be injected independently; the optional Overpass
  ALPR adapter remains available.
  OSM-derived layers share one attribution entry and a persistent inline map credit,
  including routing, Warendorf cameras, datacenters, dams and the Nepal locator.
  Military areas use bundled Overture/OSM names; wide views show bounded,
  decluttered named points that follow camera motion while Contacts holds a subject,
  using the shared world-overlay host for wide-point and polygon titles. Polygons appear while names load; cancelled views
  cannot publish late names, and stalled name downloads can retry. Merged groups
  keep their identity and parent name when a pan hides the largest member. Late
  names reconcile ids across zooms while retaining selection and marker ownership. Wide
  named points remain visible until matching close polygons take over. Installation
  titles share datacenter/dam card arbitration and keep incumbents while panning.
  Selecting an installation replaces its label with one card; deselection restores it.
  Selected footprints receive a translucent fill draped on the active map surface.
  ALPR cameras come from an hourly OpenStreetMap extract (US and Canada). Features
  without a replacement say they are unavailable; area and footprint
  annotations check once whether an Overpass instance is configured and skip
  the query when none is. Area annotations outline countries, states and provinces
  (Natural Earth, including UK constituent countries) and US counties (US Census Bureau) from bundled data, with no
  lookup. County names are disambiguated across countries by aliases, qualifiers
  and geography. `OVERPASS_UPSTREAMS` sets an
  Overpass instance you run or pay for. The cockpit regional brief resolves
  regions from bundled Natural Earth data instead of Nominatim. Traffic starts on enable and paints
  locally grounded roads incrementally, shares concurrent tile requests and
  reuses validated heights across pans. Camera moves and arriving tiles retain
  existing traffic dots on their roads; budget changes fade in/out incrementally,
  height refinements ease vertically, and live flow changes color and speed in
  place. The traffic footprint follows the reticle square at oblique angles, with
  cached detailed near tiles and coarse distant roads. Failed detail tiles retain
  coarse roads and retry at most three times. Road-pass deadlines also cancel
  queued tile paints and terrain callbacks;
  off-screen height corrections cannot hold loading open, and visible corrections
  stay pixel-limited at canvas and camera-plane boundaries. Completed road snapshots replace
  streamed previews without duplicating roads. Unresolved previews no longer delay or suppress detailed street roads.
  Road admission excludes private, parking, walking and unknown traffic categories;
  OpenStreetMap service ways and tunnels no longer receive surface vehicles.
  Detail tiles load alongside previews, arrival bypasses the movement debounce,
  and geographically validated rendered depth avoids repeated mesh redraws.
  Traffic releases surface-frame listeners on disable/destroy and reuses unchanged
  surface identities without frame-by-frame allocations.
  Grounded dots respect building occlusion instead of drawing through roofs,
  and the traffic status chip reports completion without a delayed text animation.
  Short road chunks and local surface elevation keep the budget on visible
  streets in elevated cities. Congestion and closures respect travel
  direction. ALPR distinguishes unsupported coverage from empty results and
  asks for zoom-in before exceeding its tile budget. Installation footprints
  retain visible fragments without joining separate parcels across zooms or
  across quantization gaps between different mapped identities. Keyless
  terrain tiles retry HTTP 429 and transient gateway failures with bounded,
  shared backoff. Operator-configured Overpass area and footprint queries
  retain relation member geometry so their outlines remain available.
  Contacts filters mapped installations to a true 100 km surface radius around
  the current tracked subject,
  including in Cockpit, instead of "?" or nothing. Search arrivals frame against the resolved
  ground and lift the eye above the rendered surface, so Camp Mabry and Denver
  no longer land underground (Milan Khanal, #118). Arrival corrections yield to
  new camera owners and are cancelled on layer/app teardown. ALPR floor preparation
  and marker placement share terrain requests, cancelled when the layer is disabled.
  Map-source changes reposition every ALPR marker without replacing entities. ALPR loads
  whole-city views from z9-z12 tiles, drops native ground wedges and clamping,
  keeps frame time with ALPR on within a few percent of ALPR off, seats nearby
  badges on the rendered surface and says when no loaded camera is on screen.

- CCTV cameras whose bearing is a guess now say so. Packs mark bearings derived
  from a hash of the camera id as `headingConfidence: 'low'`, but nothing read the
  flag, so roughly 70% of a default catalog rendered like surveyed facings. The HUD
  now reads `HDG n° (ESTIMATED)` and the coverage wireframe draws dashed; manual
  calibrations and curated poses are never marked estimated (bassem chagra, #643).

- Report which upstream declined a Street Traffic road load. The layer row now
  reads `Overpass rate-limited`, `Overpass timed out`, or
  `Overpass refused the road query (HTTP 406)` instead of a general
  "Road data temporarily unavailable", so a reader is not sent to check a
  TomTom key when the public OpenStreetMap mirrors are the side that failed.
  The proxy's own 502 (every mirror unreachable) and 503 (local limiter busy)
  read `Overpass mirrors unreachable` and `Overpass temporarily unavailable`.
  Failures the layer cannot classify keep the general line (daikaginza, #665).

- Bound the client terrain-height cache at 20 000 entries with least-recently-used eviction, so a long session no longer retains every coordinate it ever resolved. Consumer reads promote their entry and a batch still reports every point it resolved (Pedro Lobato, #594).

- Release CCTV media streams whose upstream falls silent after answering. The
  15-second media deadline covered only the wait for response headers, so a
  camera that replied and then stopped sending held both the proxy connection
  and its upstream socket open for as long as the camera host allowed; the
  declared `Content-Length` ceiling was the only body bound, and a chunked or
  length-less body had none. A 30-second idle deadline now bounds the gap
  between upstream chunks and releases a body that has gone silent. It is
  rescheduled while the response is still waiting to drain, so a viewer on a
  slow link is not mistaken for a dead camera; live feeds are unaffected
  (Ethan Stoner, #688).

- Aircraft track backfill (`/api/opensky-track`, `/api/adsblol/trace`) now
  answers 502 when the upstream body exceeds the 5 MB cap, instead of a 200
  whose error body the client read as an empty track. The failure is cached
  like other upstream errors, so retries inside the 60 s window do not spend
  OpenSky credits (Raushankumar0720, #720, #722).

- Saving a key from Provider Settings works again on Macs where Nix or
  Homebrew coreutils sit ahead of `/bin` on `PATH`. The credential hardener
  now spawns Apple's `/bin/chmod -N` by absolute path; GNU `chmod` has no `-N`,
  so the ACL strip failed closed and every save was refused (Arthur Bogaart, #694).

- Render on iPad and iPhone instead of stopping with "An error occurred while
  rendering." Cesium's per-vertex model atmosphere binds shader `out`
  parameters directly to varyings, which Apple's Metal/ANGLE backend cannot
  link, so the program failed and the render loop was torn down. The stage is
  now kept out of the pipeline on affected devices by clearing
  `scene.fog.renderable`, which leaves `fog.enabled` — and the fog density that
  drives 3D Tiles refinement — untouched. Detection is a WebGL2 link probe of
  the same pattern, so a future driver fix restores the effect with no code
  change, with iOS/iPadOS detection as a backstop. Sky atmosphere and the
  ground-atmosphere fragment path route through locals and are unaffected;
  affected devices lose distance fog on 3D tiles and on the globe basemaps.
  `src/app/atmosphereCompat.test.mjs` pins the probe, the platform matrix and
  the `renderable`-not-`enabled` choice (KnottyDyes, #705).

- Make share-link layer tokens durable allocations instead of ad hoc picks.
  Existing one-character mappings are pinned permanently, while new layers use
  the next free single-character digit, then two-character base-36 tokens.
  Authors record each token in the permanent JSON ledger after running
  `npm run layer-token:next -- <layer-id>` on a rebased branch.
  `npm run layer-token:check -- --base-ref origin/main` guards published
  assignments and allocation order in
  pull-request CI. Existing v2 links keep their exact meaning.
  Malformed enabled-layer lists now reject the whole layer payload instead of
  restoring a partial list. A QA-only browser fixture exercises the future
  two-character path after a fixture-only exhausted-digit scenario, without
  reserving `00` in production.

- Region scopes in voice analyst queries ("in the Gulf of Mexico", "over
  the Alps") work again in the dev server: the bundled Natural Earth and
  neighborhood packs are fetched as JSON in the browser
  (`src/data/bundledJson.js`). When a region is not in the bundled packs, the
  geocode and admin-boundary fallback answers `region-timeout` after 3 s
  instead of holding the reply.

- Transit and Directions rows repaint as soon as their data lands again:
  `refreshLayerStats()` now lives on the layer lifecycle, not only on the
  compatibility facade. `scripts/qa-radio.mjs` uses it instead of a private
  panel method.
- On phones the title bar sits 16 px from the top so both Radio broadcast
  waves stay on-screen.
- Keep Cyber right-rail panels mutually exclusive and Display, CCTV and Context
  headers and frames fixed during content scrolling. Restore Radio's nested Context placement and compact
  player. Add Cyber Sonar voice controls with settings and effect-state readback.
  Keep keyboard-focus outlines visible inside Cyber's clipped map and cockpit
  expand/collapse buttons, with a matching red hover border.

- Add the opt-in Cyber HUD layout with coordinated map and cockpit panel
  styling. Display exposes Sonar on/off, rings, range, power, opacity and sector.
  Native point, billboard and label highlighting uses GPU draw commands; there
  is no scene-dimming effect selector. Unsupported shaders retain native contact
  rendering, and leaving Cyber restores the standard shell and contact treatment.

- Add a **Recent Imagery** data layer (NASA GIBS · HLS + VIIRS, keyless).
  Select a box (drag, the current view, or around a pin; up to 1,000 km a
  side) and the right-rail panel lists the last 30 days of Sentinel-2 /
  Landsat (30 m) and, when switched on, VIIRS daily overview imagery over it,
  with thumbnails and scene cloud. Three modes: IMAGE shows one day, VS
  BASEMAP swipes it against the map, A / B swipes two days; a SHOW or A / B
  chip on each day card pins it, arrow keys preview the focused day while a
  slot is empty, and no control moves when anything changes. While imagery is
  shown on Google 3D the map switches to Esri and comes back when it is
  cleared. Either image exports as a PNG; box, pins, mode and split travel in
  share links; the NASA acknowledgement is in the credits and
  `DATA_SOURCES.md`. The swipe is now shared with the Nepal scene
  (`src/ui/imagerySplit.js`, `src/maps/imageryComparison.js`), and
  `MapSourceController.subscribe()` reports every settled map switch.

### Local receiver feeds

- The Local ADS-B layer also reads local 1090 MHz and 978 MHz UAT decoder
  feeds: the `aircraft.json` that dump1090-fa, readsb, tar1090 or skyaware978
  serves. Configure them server-side with `LOCAL_RECEIVER_FEEDS`
  (`band=url`, comma-separated); there is no feed editing in the browser.
  Hosts must be loopback, RFC1918, `localhost` or `*.local`, the scheme http or
  https and the path must end in `aircraft.json`; any other entry is logged at
  startup, reported `invalid` and never fetched.
- Add `GET /api/local-receivers/aircraft`. It reads every configured feed in
  parallel (2 s timeout, redirects refused, 2 MB body cap, about 1 s of shared
  cache) and reports each feed `live`, `stale` (its own `now` is over 10 s old),
  `unreachable` or `invalid`. Unconfigured, it answers
  `{ configured: false }` and fetches nothing. Upstream error text is never
  returned.
- The layer merges browser-SDR and feed aircraft by ICAO, keeping the newest
  position, polls the route every second only while it is enabled, and remembers
  which bands and sources heard each aircraft in the last 60 s. The click card
  names them (for example "Heard by your receiver · 978 MHz UAT · decoder
  feed"); aircraft heard only on 978 MHz carry a thin ring. The row status
  covers both inputs ("2 feeds live · 14 heard", "feed 978 unreachable"), and
  the Local RTL-SDR card shows a read-only decoder-feed line.
- While any input is producing aircraft (the browser receiver streaming, or a
  feed live), the Local ADS-B row stays ON and lists feeds that are not live as
  a trailing note ("3 heard · USB 5.8 msg/s · feed 1090 stale") instead of
  showing DEGRADED.
- Records carry `band` (`1090`/`978`) and `source` (`webusb`/`feed`).
- See `docs/LOCAL-RECEIVERS.md`.

### Local RTL-SDR and Local ADS-B

- Add a Local RTL-SDR card to the Radio panel. It connects a USB RTL-SDR in
  desktop Chrome or Edge through WebUSB and receives broadcast FM (tune, seek,
  volume) or 1090 MHz ADS-B. Local FM and internet-radio playback never play
  together: starting one stops the other.
- Add a gain control: AUTO or a manual R820T step, remembered per mode. ADS-B
  defaults to 28.0 dB (the earlier 20.7 dB gave about 1 msg/s against about 9
  at 28.0 dB on the same antenna; a stored choice still wins), FM to AUTO;
  changes apply without reconnecting. In
  ADS-B mode the card shows CRC-valid messages per second, aircraft heard,
  aircraft positioned and the IQ level.
- Prefer the ADS-B/1090 MHz channel of a dual-channel receiver, remember an
  explicitly chosen device per mode, and add CHANGE DEVICE to reopen the
  WebUSB picker.
- Add the Local ADS-B layer (`local-adsb`, off by default, not part of share
  links). Aircraft heard by the receiver draw in magenta beside public Flights;
  a marker drops when its position is 60 s old and the aircraft is forgotten
  after 60 s without a message. Clicking one opens a card; markers are not
  camera-followed. Voice `set_layer_visibility` accepts `local-adsb`.
- Normalize local ADS-B into one record shape, with a pure adapter for
  dump1090/readsb `aircraft.json` documents.
- Add `@jtarrio/webrtlsdr` and `@jtarrio/signals` (Apache-2.0); see
  `THIRD_PARTY_NOTICES.md`.

### Weather review

- On 3D Tiles, draw a 4096×2048 detail window around the view on each
  observed-weather shell except global infrared, sampled by the shell's own
  surface. It follows the view on camera move end, keeps its place while the
  view stays near its centre, and hides until its image is ready after a move;
  an older frame's detail stays over at most one newer frame. The image proxy
  accepts a 2:1 `bbox` inside the product bounds, rounded to 0.25°.
  Lightning's whole-extent image is now 4096×2048; each shell caches up to
  128 MiB of decoded images.

- On 3D Tiles, show observed weather and the wind color field as raised,
  translucent shells (5.0–6.6 km, lightning highest) with one full-extent image
  per frame instead of draping onto tiles; they show at any camera height.
  Globe hosts are unchanged. The weather image proxy serves every product
  (radar and regional infrared up to 4096×2048, lightning and global infrared
  up to 2048×1024) with a size parameter and a 16 MiB cap. Accept bounded tile
  sizes in the proxy with separate immutable cache entries.

- Cache exact-time weather images and tiles for 24 hours. Retain up to 6 decoded
  global mosaics per renderer and warm the next observation during playback;
  tile prefetch is bounded to eight requests and cancels when suspended.

- Move weather times, coverage, legends and cyclone advisory details into keyed
  right-rail cards; left rows keep status and configuration. Use one native
  observed-history timeline with local preview and coalesced drag commits.
- Add reusable rail card and timeline components. Keep panel collapse, count,
  hidden-empty behavior and first-appearance expansion.
- Show wind unit controls beside speed legends and inside inspection readings;
  changing units preserves the sampled location and open reading.
- Name satellite imagery Satellite clouds, with Clouds only / Full image modes
  and explicit regional coverage. Existing share parameters are unchanged.

- Share one observed history clock across radar, infrared and lightning. Step
  through their union timeline with bounded nearest-at-or-before selection;
  hide products without an eligible frame. Latest uses each product's newest
  observation; playback waits for all frame loads to settle before advancing.
- Label wind as a forecast that does not follow observed history. Keep history
  transient and product readouts synchronized.

- Keep Google 3D Tiles drawing while draped weather imagery loads and retain the
  old observation until the replacement has rendered.
- Decode one bounded global infrared mosaic per frame on both map hosts, then
  crop local tiles to avoid request-dependent brightness seams.
- Add Clouds only / Full image controls and share-link state. Filtered mode uses
  a soft linear-brightness alpha ramp from 0.40 to 0.70 around the old 0.55 cut.

- Dock the weather summary in the right rail with standard panel collapse and drag chrome.

- Filter infrared brightness so cold cloud tops stand out; this is a display
  filter, not a cloud mask.
- Retry throttled weather tiles up to three times per tile.

- Cull regional wind batches per frame, fade curves below 60 km, and stop idle
  rendering when no curve is visible.
- Fade the wind color field below ~1,200 km camera height and hide it at 200 km.
  On 3D Tiles, update alpha in 0.1 steps only at camera move end or installation;
  globe imagery keeps its smooth per-frame fade.

- Hide cyclone markers, labels, tracks and cones beyond the horizon on every map source.
- Reserve stable weather status space and coalesce panel refreshes per frame.

- Add keyless NOAA/NHC cyclone advisory positions, coherent forecast tracks and
  uncertainty cones, plus NOAA's observed 15-minute lightning density imagery.
  Preserve source clocks, basin coverage and explicit pending/stale states.
- Make wind default to trails, preserve earlier share-link appearance, retain
  geometry across scalar changes, and show a compact weather summary with a
  location marker and selected-field emphasis for forecast inspection.

- Add keyless NOAA observed rain radar and infrared satellite layers to Weather,
  with explicit coverage/freshness, recent observation playback and native Cesium tiles.
- Increase desktop wind density to 7,200 paths and improve temperature contrast
  while retaining the 1,200-path narrow-screen budget and unchanged forecast values.

- Expand Wind into a surface-weather prototype: globe-draped speed shading,
  optional same-run 2 m temperature and mean sea-level pressure, GFS/ECMWF model
  selection, a numeric legend, wind units, Pause, and a dismissible map-center
  reading. Keep wind visible when an optional field is unavailable; respect
  reduced motion and stop animation while hidden or disabled. Bake bounded
  forecast-following curves once per field and animate their phase on the GPU,
  with a canvas fallback and globe view lighting owned only while Wind is enabled.
  Display lift does not
  change the 10 m forecast level; this adds no cloud volume, radar or forecast-time
  playback. Native hardware GPU behavior remains unverified.

Add feed provenance to analyst/view answers and HUD context while retaining existing response fields and runner ownership (Matt Van Horn, #347).

Analyst records for loaded satellites, datacenters and dams, with explicit bounded count/rank coverage (Matt Van Horn, #351).

- New Fire Perimeters layer (Events group): live NIFC WFIGS interagency
  wildfire incident perimeters as ground-clamped polygons with a
  containment-colored fire line, refreshed every 5 minutes from the public
  keyless feature service with truncation paging. Clicking a perimeter shows
  an incident card (acreage, containment, cause, behavior, personnel, county,
  cost, complex membership) and, when the incident has a state- and
  recency-verified InciWeb page, a click-through link to it. Recency uses
  incident page origin and update times because the publication API was retired.
  The layer is reachable from the panel, voice control, share links (token `2`), and the
  analyst query engine. WFIGS and InciWeb requests use a capped, cached
  same-origin proxy with timeouts and a per-client limit. Unchanged refreshes
  retain geometry; incident-link checks abort on disable or selection change,
  and the row includes a containment legend.

- Remove the spurious scrollbars that appeared on both panel stacks at narrow
  widths (720px and below) as soon as a panel was expanded. The stacks scroll
  vertically there, and each panel's decorative glow, absolutely positioned
  with a negative inset, became 18–20px of scrollable overflow on both axes: a
  horizontal scrollbar band under the expanded CCTV, Context, Data Layers or
  Scenes panel plus a vertical scrollbar that scrolled nothing but glow. The
  narrow-screen rules now pin the glow to its panel box; the stacks still
  scroll for genuinely tall content such as an expanded DISPLAY panel, and the
  Context radio popover is not clipped. `src/ui/panelRails.test.mjs` pins the
  rule against every 720px media block.

- Enable responsive trackpad pinch zoom on the globe. Browser pixel-mode
  `Ctrl+wheel` pinch gestures now reach Cesium with bounded amplification,
  while ordinary wheel, line-mode and touch-pinch inputs retain their existing
  behavior; the listener is removed with the application scene.

- Report AIS speed and course that carry the standard "not available" code as
  unknown instead of 102.3 knots and 360 degrees. Genuine readings, including a
  stopped vessel's zero and the highest encodable values, are unchanged.

- Render native `<select>` option lists in the dark UI palette. The closed
  controls were already skinned, but the browser-painted popups fell back to the
  platform light palette, leaving near-white option text on a white surface in
  the HUD layout, Scenes, CCTV camera, Radio filter and Draw colour menus.

- Credit adsbdb, which supplies the aircraft type, model name and registration
  on enriched flights and the airline and origin/destination pair behind the
  tracked contact's route strip. `DATA_SOURCES.md` now records adsbdb's
  published credits and route-data restriction, along with the request bounds
  and gitignored 24-hour local cache. A matching `DATA_CREDITS` entry surfaces
  the credit in the in-app Data attribution popover, and a test protects it
  against accidental removal.

- Size the TomTom daily tile budget to the provider's real free allowance.
  `TOMTOM_DAILY_TILE_BUDGET` defaulted to 40,000/day against an allowance
  granted monthly (200,000 tile requests/month), exhausting a month in five
  days and leaving the traffic layer dead for the rest of the period. The
  default is now 6,000/day (186,000 over a 31-day month). Corrects the stale
  "~50k/day" free-tier figure in the proxy, `.env.example` and
  `DATA_SOURCES.md`. Still an application-side ceiling, not a billing cap.

- Distinguish PARTIAL vessel snapshots from STALE data in the layer panel, with
  accepted-record counts and unchanged retention, freshness and outage safeguards.

- Keep Nepal provider media inside the Pinokio compatibility boundary: use
  source-linked fallback cards instead of automatic embeds or hidden preloads
  that launch an external browser. Ordinary browsers retain embedded playback.
  Source-only timed shots use their authored card dwell and continue normally.
  Media autoplay now requires a live Play Scene or Play Shot action; passive
  loading, saved state and seeking do not grant playback authority.

- Add Director import previews, validated scene/shot detail drafts and selected-scene
  JSON or asset-bundle sharing. Preserve attribution; verify bounded bundle bytes
  before admission and release staged work on cancellation or teardown.

- Director scene documents now support bounded data-pack manifests, per-shot
  selection and registered GeoJSON/PNG/media loaders with explicit placement,
  visible attribution and cancellation/disposal on Stop or replacement.

- Director version 4 adds named camera anchors and explicit pose-to-pose moves
  with shared playback/seek interpolation, easing and holds. Navigation and
  manual input cancel authored motion; older scene files retain existing flights.

- Director validates bounded version-3 scene files before replacing a project,
  preserves unreadable browser saves, migrates legacy bloom once and preserves
  zero-pitch/low-altitude camera and scope/detection edits. Project normalization has a separate owner.

- Separate Director timing, seek calculations, playback clocks and registered
  scene-pack presentation rules. Preserve authored content and controls; Stop
  releases pending hold timers and stale ticks cannot affect replacement playback.

- Keep parked transit vehicles aligned to their world course during camera orbits, fall back to reported bearing, and keep vehicles with no course consistently screen-up.

- Separate Realtime connection, response/tool, Radio, input/audio, cost, viewport
  and diagnostic ownership while preserving voice controls and protocol behavior.
  Revoke stale connection offers/capture callbacks and release failed or stopped audio
  meters. Discard late action continuations after Stop or restart; add recorded
  push-to-talk acceptance alongside click-start voice.

- Separate application-shell responsibilities and state ownership while preserving
  the layer, scene and voice API. Revoke pending globe-reset callbacks on disposal
  and detach old Directions services when replacing a data manager.
- Transit: keep the normal vehicle silhouettes under NVG, thermal and noir (opaque white, CRT sizing, a 2 px dark halo) instead of solid bodies; drape the selected vehicle's trail onto Google 3D tiles and terrain so retained history is actually visible, with the head clipped to the sprite and markers recovering as soon as the camera arrives; place Transit in the Movement panel between Street Traffic and Bike Share.

- Extract a portable Director shot runner and connect existing scene playback to
  it. Preserve authored content, project files, camera/layer behavior and source
  attribution; document the planned timeline, scene-file and data-pack boundaries.

- Separate map-feature acquisition from annotation/search selection. Move road and mapped-installation decoding into source adapters while preserving geometry policy, cancellation, retry outcomes and compatibility exports.

- Cancel hidden Nepal provider preloads on Stop, event disable and replacement, and respect drawing-tool pointer ownership for fallback evidence cards. Preserve @manjunath22466’s Nepal scene contribution and source attribution.

- Cancel the Nepal Upper Valley locator's pending approach and orbit on scene Stop, replacement, seek, and teardown; late camera callbacks cannot take over a newer shot.

- Keep completed flood history visible when later Nepal media-only shots arrive and reveal their source cards.
- Reconcile an already-playing Nepal video when the YouTube API attaches, so missed playback notifications cannot truncate the seven-second clip or replay an already-ended clip.

- Clamp the Nepal flood trail and surge marker to the active terrain or photoreal surface so refined 3D tiles cannot bury the path.

- Preserve Nepal shot camera and map ownership through the public layer lifecycle; passive restoration does not start standalone playback.

- Separate transit snapshot/history acquisition from the layer and expose its bounded request service independently of Vite. Preserve feed selection, playback, cache policy and compatibility exports.

- Widen opaque sensor halos to 3 display pixels with a 30 px fleet core while retaining at least 60% opaque core coverage, adding contrast margin through thermal blur and bloom on bright roofs.

- Exclude Noir's intentionally vignetted outer field from transit core measurements and add separate Boston live oblique selection/readability coverage.

- Judge NVG transit readability by phosphor peak and halo contrast, use opaque black sensor halos, reject overlapping pixel samples, and report each selected-trail acceptance condition. Simplify transit source credits and ground-placement wording.

- Reserve numeric playback scratch before sampling, including resolved transit surface heights, and reuse the same output and segment objects on every frame.

- Keep moving and stationary transit above CCTV/Bikeshare consistently, and share camera sensitivity across the actual Traffic, Bikeshare and Transit lifecycles.

- Reject isolated transit history outliers without changing the active playback bracket; rejected live reports retain the last accepted route, mode and detection text.

- Isolate optional scene-card presentation callbacks from the shared overlay projection path, preserving ordinary-layer allocation budgets and recovering from failed animation callbacks.

- Rename scene shots inline with a double-click; Enter or focus loss saves, and Escape cancels.
- Stop scene playback and delayed media when its event layer is explicitly closed; reject stale seek and replay completions. Ship only the Nepal incident default, without a separate reconstruction recipe.

- Keep Nepal flood and locator components available through Scenes without separate entries in Data Layers.

- Start the shared Nepal flood route at the Debris-Dammed Lake river reach, removing the earlier upstream section from overview paths.

- Remove the redundant WITNESS panel shortcut; retain per-shot source media and Open Original links.

- Follow the Mailung Bazzar, Dandaguan video's source clock through 0:07 and advance after its brief fade-out, including older saved scenes. Bound delayed or blocked playback and cancel late provider callbacks on Stop or replacement.

- Keep the completed flood trail visible during the Debris-Dammed Lake to Second landslide camera handoff, without revealing the next reach early.

- Preserve loaded base imagery when successive scene shots use the same provider, avoiding a bare-globe flash at shot handoffs.

- Add the Nepal Flood Incident scene with geographic labels, synchronized event controls, linked witness sources, and Vantor comparison imagery over Esri. Nepal uses Google 3D when available and falls back to Esri with keyless terrain without rewriting saved shots. Bundled event imagery and derived data retain their separate non-commercial terms.

- Add an optional Nominatim geocoding adapter with configurable search/reverse endpoints, cancellation, bounded responses and retryable upstream errors. Extract portable response-reading and Overpass lexical helpers while retaining existing server exports.

- Expose reference feed factories independently of standalone catalog construction; preserve source choices and asset attribution.

- Add source-only layer exports and enforce source, browser, standalone and voice import directions. Move plain record/feed helpers and settings filesystem hardening to their owners while preserving compatibility and behavior.

- Separate voice session lifetime and common controls from the default Realtime protocol adapter.
- Add live public transit: vehicles from seven open GTFS-Realtime feeds played back a lag behind real time at their reported speed, a selected-vehicle trail with bounded MBTA history caching, mode-coloured detection brackets in every preset, and sprites that stay readable in night-vision and thermal views.
- Separate canonical voice action arguments from descriptive wording, preserving the existing Realtime tool inventory.

- Expose portable radio, camera-type and regional source helpers; keep HTTP transport separate from record normalization.

- The Realtime debug-log endpoint is bounded on every axis it was not: an always-on per-client rate limit, asynchronous appends through a serialized queue instead of a synchronous write on the request path, and rotation of the log file at 32 MB keeping one prior generation. The 8 MB cap applied to a single request body and never to the file those requests accumulated into, so any local page could grow it for as long as the dev server ran. A malformed record and a failed write are now told apart, 400 from 500, and neither answer carries the error text.

- Three proxy paths no longer relay upstream or JS error text to the client. The HUD summary passed OpenAI's own `error.message` through whenever upstream was not ok, carrying request ids and quota wording; the Realtime token route passed through non-success response bodies and echoed JS errors, which can expose upstream details; and a failed CCTV media fetch stored the raw errno as the camera's health message, which reaches the screen through `GET /api/cctv/health` rather than through the sanitized response beside it. Logs now name the failure and the upstream status without the text.

- Separate vessel records and feed acquisition from rendering while preserving selection, partial-feed retention, sea-surface placement and request cancellation.

- Separate military-flight records and acquisition from rendering while preserving ground-model ownership, source units and follow behavior.

- Separate civil-flight acquisition and record reconciliation from Cesium resource updates, preserving source timing, ground placement and tracking behavior.

- Separate navigation, share restoration, visual settings and panel state into focused UI owners with explicit dependencies and terminal cleanup.

- Separate layer lifecycle transactions from panel construction and render/detection reactions; retain existing transition and refresh behavior.

- Let CLI tools, development launchers and the setup doctor use an explicit project directory while retaining their existing default paths.

- Split application scene, controls, catalog, tools and HTML into reusable components; configure application request services and sources without changing global fetch. Preserve standalone markup and voice behavior. Explicit annotation navigation may resolve a distant named target.

### Satellite pass prediction

- Bisect pass rise/set to ~0.2 s and fit peak elevation with a parabola.
- Mark passes visible from Earth-shadow and civil-twilight checks.
- Add `getNextSatellitePass(noradId, options)` for any loaded catalog satellite.
- `next_iss_pass` retains the next geometric pass and adds visibility metadata. `next_satellite_pass` adds bounded loaded-catalog name/NORAD lookup and optional visible-only filtering (Rehaan Delmotra, #451; maintainer adaptation).

### Voice component boundaries

- Separate voice controls, Realtime connection requests and the action runner.
- Allow compatible endpoints and server-selected models through construction options.
- Cancel pending token/SDP requests on Stop or teardown and reject expired secrets.

### Configurable geospatial services

- Compose geocoding, place context and routes through independent providers.
- Allow compatible endpoint configuration without changing voice tools or annotation behavior.
- Isolate configured source caches and reject results after cancellation.

### ALPR camera locations

- Port Manjunath's (@manjunath22466) cyan camera badges, coral selection brackets,
  gradient direction wedges and animated tactical labels into the reusable ALPR
  layer. Keep bounded source loading, stable entities, selection and SHOW NEAREST.
- Align the ALPR layer-row header with other layers, keeping the toggle beside
  the name instead of wrapping it onto its own line.

- Label the loaded camera count as nearby, show a purple-dot legend, and add
  SHOW NEAREST to frame and select a loaded camera when none are on screen,
  using the available 3D-tile or globe terrain height.

- Keep nearby camera markers and selection stable during rotation, use bounded
  ground-centered coverage instead of the horizon rectangle, and reuse in-flight queries.

- Add optional, source-labeled OpenStreetMap ALPR camera locations, bounded city queries,
  cached-response and coverage notices, selection cards, share links, and voice toggles.
- Separate the request adapter, camera model, presentation, and instance lifecycle.
  Source cancellation also guards late response bodies and rejects invalid query bounds.

### Release disabled infrastructure rendering

- Remove built Data Center, Dam and Submarine Cable entities when their layers
  are disabled, avoiding retained visualizer work and entity memory.
- Keep parsed datasets cached for re-enable; rebuild entities without refetching.

### Camera layer components

- Separate camera source requests, placement, frames, projection, cards and calibration.
- Own visibility listeners and pending initialization within each layer lifetime.
- Preserve existing camera catalogs, URL families, geometry and playback behavior.

### Traffic and bikeshare components

- Separate traffic loading, animation, styling and lifecycle into factory-owned components.
- Give each flow source its own bounded decode cache and cancellation checks.
- Separate bikeshare registry, station requests, rendering, selection and proximity handling.

### Installation and context components

- Separate mapped-site requests, records, placement, selection and viewport lifecycle.
- Separate proximity queries, subject tracking, navigation/history, panel and direction rendering.
- Retain source and ground-floor ownership in standalone composition; reject malformed
  installation snapshots and ignore failures from cancelled requests.

### Satellite and mission layer components

- Separate catalog loading, orbit calculations, display, tracking and interaction
  into instance-owned satellite components.
- Separate mission ingestion, paths, placement, cards, roster, replay and camera
  operations, retaining existing layer controls and satellite coordination.
- Cancel late mission source work and reject malformed launch snapshots.

### Fire layer components

- Split fire source loading, state, rendering, cards, selection and viewport work
  into reusable components with application-owned scene services.
- Cancel late refreshes, retain good data after malformed responses, and preserve
  selection identity without repeating a user-selection notification on refresh.

### Earthquake components

- Separate earthquake snapshot loading, record validation, and display ownership.
- Cancel pending earthquake refreshes on disable or destruction, retaining the
  last good snapshot after malformed or failed refreshes.

### September 8, 2026

Earthquake refreshes validate the complete feed and construct replacement entities before clearing the previous snapshot. Malformed rows and duplicate rendered IDs retain the last good entities, overlays, count and timestamp and report a malformed response; unknown magnitude is excluded from M2.5+ rendering.

Non-object or array-valued properties reject the response instead of being treated as an unknown magnitude.

Launch payloads with missing records now say PAYLOAD DATA UNAVAILABLE. Missing names use Unnamed payload; absent or invalid mass stays unknown instead of appearing as 0 KG.

This changelog records public product changes. For the authoritative description
of current runtime behavior, see [`docs/CURRENT-STATE.md`](docs/CURRENT-STATE.md).

### Other changes

- Add ECMWF IFS model selection to Wind (#464, thanks @beneduzi), with model-scoped forecast-step caches, cancellation of replaced requests, and separate issue/valid timestamps.

- Add bounded Director feature actions with accessible controls, explicit camera/layer admission and cancellation; restore pack geometry on same-shot seek. Preserve existing scenes and content attribution.

- Give application request services, terrain/floor caches and annotation lookup state explicit owners and cancellation; share them across controls, layers and voice.

- Construct application layers from explicit sources, with standalone provider selection and catalog-owned aircraft classification; controls and voice queries use those instances.

- Let application data and controls receive the same explicit layer catalog; keep standalone defaults and registration-before-restoration ordering.

- Expose existing FIRMS CSV parsing and UTC time-window helpers through a portable package export, with shared contract fixtures.

- Separate map source factories from switching and resource ownership; retain current source IDs, attribution and fallbacks.

- Separate radio directory loading, station selection, globe presentation and playback into composed components with an explicit metadata source.

- Separate submarine cable sources and rendering components, and export bundled geography lookup modules.

#### Added

- DISPLAY ▸ Draw: draw on the world by hand. Pick Area, Line or Pin, click the
  vertices, double-click or press Enter to finish, label and colour it; Backspace
  undoes a vertex, Esc cancels the shape and a second Esc leaves draw mode, and
  Clear wipes the board. Drawn shapes go through the same annotation engine as
  spoken ones, so they render with the whiteboard look, persist, de-dup and clear
  together. While you are drawing, the draw tool owns the pointer and no layer
  selects what you click through (#235 — thanks @cora-fresh-labs).

#### Fixed

- Keep traffic-road bounds crossing the antimeridian monotonic and inside the
  longitude range accepted by the Overpass request path, preserving the small
  wrapped span instead of producing an inverted or rejected box (#392 — thanks
  @Ashfaqbs).
- Make `npm run doctor` report keyless anonymous OpenSky access for explicit
  `OPENSKY_AUTH_MODE=anon` and OAuth mode without a client pair, retain the
  existing OAuth-pair capability wording, and identify selected Basic or auto
  modes without guessing their eventual credential choice. OpenSky proxy
  authentication is unchanged.
- Bikeshare stations load again. The extracted station source addressed the
  proxy as `/api/gbfs?url=`, but the proxy reads its upstream target from the
  path, so every request answered 400 and the layer reported a fetch error for
  every city (#441 — thanks @MiguelGFerreira).
- Overpass requests now carry a User-Agent that names the application, its
  version and the project address, which is what the OpenStreetMap API usage
  policy asks for; the previous string identified neither. A mirror may refuse
  a client it cannot identify, and a refused mirror is one the fan-out has to
  skip, so this affects every Overpass-backed layer: Mapped Installations,
  traffic roads and annotation geometry. Mirror rotation, cooldown and cache
  admission are unchanged (#420 — thanks @GladiatorrX9).
- Place search has a last resort. With no Google Maps key, and when Photon does
  not answer, a named-place search now falls back to OpenStreetMap's Nominatim
  through `/api/geocode`, so search and voice fly-to still work on a keyless
  globe. The route keeps to the service's usage policy: an identifying
  User-Agent and Referer, at most one request per second, answers cached, one
  upstream call shared between identical searches in flight, a bounded queue so
  a burst is refused rather than held, and a queued search dropped once its
  caller has given up (#350 — thanks @sendmebits).

- Regional upstream reads now hold their deadline through the response body. The
  abort timer was cleared as soon as the headers arrived, so an upstream that
  answered and then stalled mid-body had no deadline at all. Redirect policy is
  now stated per call rather than inherited, and the fixed Nominatim endpoints
  refuse to be redirected.

- The location search box answers two kinds of query without a network request
  or an API key. A decimal-degree coordinate — `43.1731, -79.0384`, or either
  order when N/S/E/W say which is which — flies straight there; a bundled city
  or landmark name typed exactly (`paris`, `sf`, `Golden Gate Bridge`) flies to
  the bundled place. Anything else, including anything malformed, goes to the
  existing geocoders unchanged. Degrees/minutes/seconds and grid references are
  not parsed and fall through the same way (#388 — thanks @KuraPiee).
- A data-layer control a provider key is holding back now names that key. With
  no FIRMS key the fire layer's control read KEY REQUIRED without saying which
  key or where to put it; it now reads "Needs FIRMS_MAP_KEY — add it in Provider
  Settings", on the control and in its accessible name. A layer that needs no
  key, or already holds one, carries no such text, and an unrecognised key name
  produces none rather than a guess (#296 — thanks @Matthew-Selvam).

- Draped annotation geometry — area fills and outlines, routes and arrows —
  classifies onto terrain as well as 3D tiles. On a keyless boot, where Cesium's
  own globe carries the imagery, marks previously rendered their labels and no
  geometry at all. This affected spoken annotations as much as hand-drawn ones.

- A finished drawn area closes its ring, so its outline no longer misses the
  edge back to the first vertex.

- Areas measured and anchored across the antimeridian use unwrapped longitudes:
  a shape straddling 180° reported an area thousands of times too large and
  placed its label on the opposite side of the world.

- Traffic now retries a failed destination after city navigation without a layer
  toggle. Camera departure cancels pending work, arrival checks the final view,
  and superseded requests cannot keep a newer view loading.

#### Added

- Add MODIS NRT (Terra+Aqua, ~1 km) active fires to the FIRMS layer, sharing the
  existing `FIRMS_MAP_KEY` and 30-minute cache.
- Two map-orientation controls sit beside Share in the top-center globe
  actions. Tilt Map swings between a straight-down map and a 35-degree oblique
  around the point under the centre of the view, keeping that point and the
  distance to it. North Up rotates around the same point until north is at the
  top, keeping the pitch, and its needle shows the current bearing. Both decline
  without moving the camera when nothing is under the centre of the view, and
  both follow Reset Globe out of Clean UI, recording, Scene playback and Cockpit
  (#442 — thanks @yashveeeeeeer).
- The location search box answers two kinds of query without a network request
  or an API key. A decimal-degree coordinate — `43.1731, -79.0384`, or either
  order when N/S/E/W say which is which — flies straight there; a bundled city
  or landmark name typed exactly (`paris`, `sf`, `Golden Gate Bridge`) flies to
  the bundled place. Anything else, including anything malformed, goes to the
  existing geocoders unchanged. Degrees/minutes/seconds and grid references are
  not parsed and fall through the same way (#388 — thanks @KuraPiee).

- Add Open Calgary traffic cameras as a keyless CCTV source pack (thanks
  @rileygramlich): the public City of Calgary catalog, frames pinned to the
  city's own host and upgraded to HTTPS, with the Open Government Licence –
  City of Calgary attribution. The dataset publishes no camera facing — its
  quadrant field and the quadrant suffix on each camera name are Calgary's
  address grid — so headings use the shared id-hash fallback at low confidence
  and are corrected with the calibration gizmo. `CCTV_CALGARY_MAX_SOURCES` sets
  the cap and `CCTV_CALGARY_ENABLED=0` turns the pack off.
- **Transit layer** — keyless buses, trams, subways, trains and ferries in
  Boston, Austin, Minneapolis–St Paul, Helsinki, the Netherlands, Norway and
  South East Queensland. Vehicles use delayed timestamp playback and explicit
  waiting states. Selection shows available recent history, mode-coloured cards
  and clear report ages; MBTA history can survive a browser reload while the
  proxy remains running. Heights are aligned to work with Google 3D tiles.
  Subways are projected to street level and their cards explain that choice.
  Visible animation, detection membership, history storage and proxy requests
  are bounded. Share links carry Transit as token `j`.

- Add a keyless **Wind** layer from NOAA GFS 10 m wind (#459, thanks @beneduzi). The `/api/wind` proxy
  byte-range fetches only the UGRD/VGRD GRIB2 messages from the public AWS bucket,
  decodes them with ecCodes (WASM), and serves a compact Float32 U/V grid; the
  client renders nullschool-style animated particles in a canvas overlay that
  follows the Cesium camera and skips globe-occluded points. Forecast, not
  observations. Requires Node ≥24 for the WASM decoder.
- Add Ontario 511 as a keyless CCTV source pack, including Kitchener-area
  highway cameras, with server-registered still URLs and attribution.
- CCTV Mesh adds Finland: Fintraffic road weather cameras, keyless, nationwide, 300 by default. Each camera view of a station is placed separately; ambient stills refresh on the source's 10-minute cadence (the active camera keeps the usual 10-second refresh).
- Add DriveBC highway cameras for British Columbia to the CCTV layer: the 250
  nearest Vancouver and Victoria by default, with Open Government Licence –
  British Columbia attribution. `CCTV_DRIVEBC_MAX_SOURCES` sets the cap and
  `CCTV_DRIVEBC_ENABLED=0` turns the pack off.
- Add TxDOT highway cameras for Texas as a keyless CCTV pack: the Austin and
  San Antonio districts by default (`CCTV_TXDOT_DISTRICTS` selects any of the
  25), only cameras reporting Device Online, snapshots decoded from TxDOT's
  JSON-wrapped JPEG for the official origin only.
- Add Estonia CCTV source packs: Tallinn intersection stills (`ristmikud.tallinn.ee`,
  curated catalog) and nationwide Transpordiamet / Tarktee road-weather cameras
  (DATEX2 locations + rotating JPEG URLs), with Tallinn city POIs and attribution.
- Add a Warendorf (Germany) source pack: the Stadt Warendorf Marktplatz webcam, with a
  curated pose.
- Add Live Traffic NSW (Transport for NSW, CC BY 4.0) as a keyless CCTV pack: 217
  Sydney and regional cameras with compass headings and view descriptions.
- CCTV monitor planes no longer clip into the terrain. The plane is lifted
  rigidly by the largest clearance deficit over a 3×3 grid of support points
  against the ground under each (the ground at the mount where nothing finer is
  known), and the client honours pack ranges instead of inflating them to 220 m.
  `src/data/local_data/cctv_ground_heights/` ships precomputed ground heights under
  every camera's mount and plane footprint (3,445 of 3,446 cameras), aligned to work
  with Google Photorealistic 3D Tiles; cameras with shipped heights are placed
  with zero runtime sampling, and the rest resolve the ground under their plane
  from the Re:Earth DEM on activation. The footprint lift is capped at 60 m
  above the mount-based lift so a tower under a far edge cannot launch the plane.

- Press backtick (`) to toggle a rendered-frame-rate readout beneath the logo.
  Typing fields retain the key; monitoring stops when hidden.

- Extract vessel feed, store, rendering, selection, trail and card components with explicit source and scene services.
- Bound contact retention for incomplete vessel observations, preserve source freshness and refresh history references in place.
- Cancel pending vessel history during selection and layer teardown.

- Split military flights into instance-owned state, ingestion, motion, rendering, tracking and query components. Share the existing aircraft calculations and give military classification an explicit source and cleanup lifecycle. Preserve known military identities even when the source has no position for them.

- Split civil flights into instance-owned state, ingestion, motion, rendering, tracking and query components. Cancel enrichment on teardown and resolve model assets through the application.

- Separate aircraft/vessel transport and normalization from layer rendering, preserving observation timestamps, altitude datums and optional history.
- Retain absent aircraft during partially admitted snapshots and bound source error messages.

- Drive share updates, Location feedback and Scene controls through immutable state snapshots and disposable subscriptions.
- Keep stale lookup/load completions from publishing accepted results and retain shot rows during playback progress updates.
- Export the existing Scene director with explicit playback and editing outcomes.

- Separate UI assembly from standalone engine wiring, with dedicated panel layout, position, notice and recording owners.
- Stop pending UI presentation and drag work during disposal; preserve accessible status text when stopping its decoration.
- Organize component styles behind the same ordered stylesheet entry and include 3D model controls in the current-state snapshot.

- Separate Scene controls and text presentation from project/playback operations; revoke replaced row listeners and suppress stale completion feedback.
- Preserve shot-label identity on selection so double-click rename can complete.

- Split Cockpit camera/controller, instruments, briefing, signals and layout into focused modules with explicit application operations.
- Give Display portal moves cancellable focus/scroll restoration and stop Cockpit work before asynchronous UI teardown.

- Separate Context controls, mode transitions and layer restoration; release tab listeners and suppress late panel/search feedback after disposal.

- Separate camera-panel controls, frame loading, calibration editing and status display; cancel stale image and calibration work on camera changes or disposal.

- Restore UI observer, resize-listener and CCTV subscription cleanup after Location extraction.

- Extract Radio controls and tuner presentation with explicit actions and complete listener/subscription cleanup.

- Extract Location controls and cancellable search presentation; preserve navigation handoff and prevent delayed POI expansion after closing the row.

- Separate Layers panel presentation and clear-control bindings from layer lifecycle operations; revoke listeners and subscriptions on replacement or teardown.

- Extract Map Source controls with listener cleanup and protection against obsolete selection feedback.

- Separate visual effects, presets and animation from Display controls, with explicit stage ownership and teardown.

- Extract Display control bindings with synchronous listener cleanup; preserve existing visual actions and native input behavior.

- Extract application shortcuts and shader-parameter controls into reusable UI
  components, preserving inputs and cleaning up listeners on rebuild/disposal.

- Extract adaptive panel rail placement and measurement into reusable UI modules,
  preserving obstacle clearance, responsive allocation, disclosure and scroll behavior.

- Extract shared surface keyboard handling for the welcome launcher and Provider
  Settings, preserving Tab/Escape behavior and releasing the listener on teardown.

#### Added

#### Security

- The CCTV media route no longer forwards a client `Range` header to the upstream
  camera host as it arrived. A single `bytes=` range is canonicalized and
  forwarded, with every accepted form — explicit span, open-ended and suffix —
  bounded to 64 MiB, the ceiling the relay already applies to a response that
  declares its length. A response that declares no length has no ceiling — live
  streamed media, and anything an upstream sends chunked while ignoring the
  `Range` — which is unchanged. Multi-range, malformed, inverted, non-`bytes` and
  unsafe-integer values are dropped and the request proceeds without a `Range`,
  as RFC 7233 §3.1 prescribes; a multi-range value previously invited a
  `multipart/byteranges` answer, whose parts nothing here reads. A value carrying
  CR or LF made the outbound request throw, and the route recorded the thrown
  message — which contains the caller's own string — as that camera's entry in
  the health report. A request the browser has stopped waiting for is now
  released: whether the viewer leaves while the camera is still answering or
  part-way through the picture, the upstream request is cancelled rather than
  left running, and neither case marks the camera degraded. Ordinary seeking is
  unaffected. Contributed by Maher-Reven (#253).
- CI pins `actions/checkout` and `actions/setup-node` to the commits their
  `v4.4.0` tags name, so a repointed tag cannot change what runs in CI. The
  version stays in a trailing comment, and moving to a later release is a
  deliberate edit. Contributed by SurefireStudios (#309).

- Validate configured Google Places coordinates and text queries before rate
  limiting or upstream requests; preserve the keyless capability response.
- Bound CCTV media response headers to 15 seconds and cancel error bodies.
  Cap buffered snapshot downloads at 16 MiB while streaming.

- Cancel the active location lookup when its controls are disposed.

#### Fixed

- `DATA_SOURCES.md` states what the project does with camera frame content: a
  successful upstream response is relayed as the provider served it, nothing in
  the camera pipeline enhances it or recognises what is in it, resampling for
  display is the only change made to the picture, and no frame is written to disk.
  It also names what a viewer sees when an upstream has no frame — including a
  last good picture kept after a failed refresh — and the one feature that sends
  imagery anywhere: the voice assistant's viewport screenshot. Contributed by
  Lob26 (#357).
- Pinokio's Update shows what it is about to install before it installs it: the
  tracking branch, the remote it fetched from, the incoming commits and their
  diffstat. The remote is printed as host and path — a password or token in the
  URL's user field is replaced and any query string dropped, though a secret
  spelled as an ordinary path segment cannot be told from a repository name. It
  fetches once and applies exactly the revision it named, so a commit that lands
  mid-update cannot be installed unannounced. A git read it cannot complete is
  reported as such instead of as "already up to date", and if the revision to
  apply cannot be resolved at all the update stops without installing anything
  and exits unsuccessfully. Contributed by Lob26 (#356).
- On Windows, the credential-file hardening step verifies the file's permissions
  through the system PowerShell. A side-by-side PowerShell 7 install prepends its
  own module directories, which the 5.1 verifier cannot load, so the check failed
  and the credential was refused. The verify script now sets its module path from
  the running interpreter's own home, and the environment it is launched with
  carries that one value and no differently cased alias of it. The tests that
  cover it drive a stubbed process launcher, so what they check is the command
  and environment the code builds; the Windows onboarding CI job now also runs
  this file, where its one Windows-only case exercises the real hardener against
  real native tools. Contributed by michaelhan1208 (#161).
- The panel-recovery instructions in `docs/KNOWN-ISSUES.md`, `docs/CURRENT-STATE.md`
  and `scripts/dev-fresh.sh` describe what the interface does. The rails lay panels
  out themselves and write no stored position, so a CCTV panel that looks missing
  is collapsed or its layer is off; the collapsed-state key is what opens it, and
  the value to store is `'0'`, since removing the key returns the panel to its
  default, which is collapsed. A view opened from a share link is laid out from
  the link and ignores the stored value, so the console workaround is for ordinary
  loads only. A check keeps the documented keys and outcomes in step with the
  code. Contributed by vegettto (#408).

- Extract panel disclosure and hover/focus controls into a reusable module;
  cancel their listeners and pending work during replacement and teardown.

- Reuse cached military aircraft during adsb.lol rate limits and server errors,
  honor bounded retry delays, and preserve cached observation times and stale
  indicators. Show installation zoom guidance without a false LOAD FAILED.

- GBFS rejects upstream redirects, caps streamed responses at 5 MiB, and keeps
  its deadline active through body reads. Rejected downloads are cancelled.

- Split Overpass/installation search, regional briefing/weather, local voice
  handlers and standalone key setup into focused modules. Preserve routes,
  source behavior, tool schemas and credential restrictions.

- Restore data-provider routes under local build preview and return JSON 404s
  for unmatched API requests. Credential editing remains development-only.

- Extract CCTV catalog/media and Radio Browser directory providers into focused
  Node modules, preserving their routes and policies and isolating CCTV catalogs
  by provider instance and application root.

- Simplify POWER UP to one Google Maps entry. Keep the optional server key
  available through environment configuration without a second setup row or
  missing-key reminder.

- Separate terrain, traffic, FIRMS and GBFS middleware into focused provider
  modules, preserving local configuration, routes and cache/error behavior.

- Split satellite and launch-feed server providers into focused modules with
  portable request URL builders, preserving routes and cache/error behavior.

- Keep landmark names when geocoding returns only address components, preventing
  the United States Capitol annotation from moving to a Washington hotel.
  Unrelated outlines leave the valid geocoded marker in place.

- Split aircraft and vessel server providers into focused modules for source
  fetching, AIS records/tracks and shared request helpers; preserve existing
  routes, local setup, fallback behavior and rendering.

#### Added

- **Directions layer** — keyless A→B directions without a geocoder or a
  microphone (thanks @spcpza). The row's chips arm a globe click for A and B
  (DRIVE / WALK / BIKE, SWAP, FLY, CLEAR); the route comes from the existing
  `/api/route` proxy (OSRM on the FOSSGIS servers), is draped on terrain and
  3D tiles with the same flowing dashes as voice routes, and drops one dot per
  maneuver. Below the chips is a compact keyboard-reachable ordered list of the
  turns — distance and instruction per step; click one to open that maneuver's
  card. FLY rides the shared route-flight cinematic through the same camera
  authority voice destinations use, highlights the step it is on as it goes,
  and lands when the route under it is replaced or cleared. A route that cannot
  be found says so, and one longer than the 200-maneuver cap says it is cut
  off; no straight line is ever drawn as a route. Share links carry the layer
  as token `n`.
- `/api/route` now returns turn-by-turn steps when asked (`steps=1`), phrased
  in plain English from OSRM's maneuver data (`src/data/routeSteps.js`). Steps
  are opt-in per request, so callers that do not read them (voice route
  annotations, `fly_route`) get exactly the response they got before; identical
  requests in flight at the same time share one upstream call; outbound calls
  are spaced to the one-per-second rate the routing service's usage policy
  states, with a bounded queue behind that gate and an honest 429 past it; the
  upstream host is pinned against redirects, and a rate limit from the routing
  service is reported as one rather than as a missing route.
- The Data attribution popover now credits OSRM / FOSSGIS routing (used by
  voice routes since launch, previously uncredited), with the OpenStreetMap
  credit and the "fix the map" link the service's usage policy asks for.

#### Changed

- The interface asks Google Fonts for only the icon glyphs it draws, instead of
  the whole variable icon font, and no longer requests a second icon family that
  nothing renders. A check fails when a source names a glyph the request is
  missing, because an absent glyph does not draw a placeholder — the element
  renders the glyph's name as text. The check reads the panel templates as well
  as the scripts, and reads glyph names written as literals, so a glyph chosen
  through a variable has to be added to the request by hand. Contributed by
  mml-studio (#239).
- Separate explicit browser build settings from standalone environment loading
  and local provider middleware. Preserve provider behavior and root named exports.
- Rename standalone browser startup to `src/standalone/` and add a Node-only
  `gods-eye-view/build/vite` export with checked package ownership.

#### Development

- The CCTV launcher and preview-server tests resolve their temporary fixture
  root through `fs.realpath`, so they pass on macOS, where the system temp
  directory is reached through a symlink and the paths the tests compare would
  otherwise differ. The launcher, preview-server and tool-project tests share one
  helper that resolves the root, and a case that builds a symlinked temp root
  explicitly keeps it covered on Linux, whose own temp root is not symlinked.
  Contributed by VassagoDevteam (#301).
- Remove the annotation GeoJSON conversion module and its tests. Nothing in the
  application read or wrote it, so it carried no behavior. Annotations are
  unchanged. Contributed by raiyan22 (#293).
- Check the destination preset table as data: every entry carries the keys the
  camera reads, its numbers are finite, its coordinates are on Earth, its camera
  angle is one a camera can hold, `viewBounds` latitudes are not swapped, every
  landmark lies inside its own destination's `viewBounds` (wrapped, so a view
  across the antimeridian is valid), and every `LOCATIONS` row matches the
  destination it names. This is a structural guard on the hand-written table for
  whoever adds the next destination; it passes on the current entries and makes
  no claim about how well any destination is framed. Contributed by daikaginza
  (#168).
- Drop `CCTV_AUTO_CALIBRATE` and `CCTV_DRAPE_MESH` from `.env.example`. Nothing
  reads either name; the features they once switched no longer exist, so setting
  them did nothing. Contributed by dajiaohuang (#283).

- Extract application lifecycle and viewer exports. Split standalone startup into
  scene setup, controls, layer registration, tools and loading UI. Startup failure
  and terminal shutdown release acquired resources and cancel delayed work.

- Adopt Prettier tooling contributed by RohanDaCoder (#227), with an explicit
  file scope, pinned formatter and Linux/Windows CI checks. Format the reusable
  infrastructure modules and their consumer tests. Package boundary checks keep
  those exports separate from app startup and local Node services.

#### Fixed

- Reduce terrain-height timeouts when Re:Earth slows down. Batches are
  sized against measured response latency on both browser and server to reduce
  request timeouts, and a partial upstream failure now
  keeps the heights that did resolve rather than discarding them. A position
  the upstream answers with no height is reported as an absent reading instead
  of a failed refresh, so the log distinguishes a slow or broken upstream from
  one that simply has no value for a coordinate.

- Separate optional Google server credentials for Places and Street View from
  the browser key, contributed by Tom-Neverwinter (#110). Provider Settings,
  Pinokio's app-specific credential handling and setup diagnostics recognize
  both keys. The Street View tool prefers the server key across environment
  and `.env` sources. Existing single-key and keyless setups remain supported.

- Complete the first-run, view-target prewarm, cockpit-plates and floor-hold
  browser harness renderer portability fixes contributed by Tom-Neverwinter.
  macOS retains Metal; other platforms default to SwiftShader. Cockpit renderer
  assertions and evidence labels follow the actual selected mode. Floor-hold
  explicitly selects its measured 2D billboard mode and keeps its mesh and terrain assertions; software runs are not real-GPU evidence.
  First-run QA now checks the existing attribution Escape-close/focus-return
  behavior while preserving the launcher-underneath regression checks.

- Datacenter and dam factories are available through scoped package exports with
  explicit context, overlay and render callbacks. The standalone app uses the
  same implementation and bundled datasets.

- Local GeoJSON layers share concurrent loads, cancel pending fetches on destruction,
  discard late results, and remove their entity-context records on teardown.

- Unchanged local infrastructure overlays no longer sustain idle rendering.
  Ground samples wait for visible terrain to settle and cannot place a marker
  below its loaded surface; roofs and valid below-sea-level heights are retained.
  Already sampled markers also follow higher terrain as close-up tiles refine.

- Datacenter and dam marker stems use bounded, zoom-dependent active sets with
  stable selection during camera motion. Close-up stems scale to the actual
  camera distance; source totals and submarine cables remain unchanged.

- Keyboard focus rings now survive active/selected button styles across the
  interface. Visual Styles, Location cities and points of interest, search,
  Context/mission actions, Cockpit utilities, and sliders retain a distinct
  focus indicator.
- A short Space press activates a focused control only on key release. Holding
  Space for 500 ms blurs that control before push-to-talk starts, and release is
  then consumed so it cannot also activate the old control. The same hold works
  from the map or page background; text-entry controls remain protected.
- The Location disclosure is reachable with Tab and shows keyboard focus;
  its city, point-of-interest, and search controls do too. Escape from inside
  the tray returns focus to its disclosure and discards any unfinished search;
  Escape on the disclosure itself closes the tray and clears that focus.
- Data Layers ON/OFF buttons show a keyboard focus ring independently of
  their enabled and feed-status colors.
- Display buttons, layout selectors, mode buttons, and sliders show a visible
  keyboard focus ring, including the controls used in Cockpit Display. Enabled
  CCTV camera dropdowns also show keyboard focus.
- Context tabs keep a distinct keyboard ring when selected. Their existing
  Left/Right arrow navigation continues to switch Contacts and Space Missions,
  and both choices remain reachable through ordinary Tab navigation.
- Tabbing through the Space Missions roster now drives the same temporary globe
  rotation and mission-marker highlight as pointer hover, without selecting the
  mission. Keyboard and pointer previews no longer cancel each other.
- Radio power controls, Search Nearby Sites, and Clear Selected Layers retain
  keyboard focus while their async work is busy. They expose that busy state to
  assistive technology and ignore repeated activation until the work settles.
- Live Contacts results retain keyboard focus by contact identity when counts,
  distance order, or pages refresh. If a focused contact departs or rotates off
  the visible page, focus moves to the named explanatory note at the end of the
  list and survives later refreshes there, so the next Tab proceeds beyond the
  list instead of restarting at Contacts or silently selecting another contact.
- Cockpit Live Signals retains keyboard focus during live updates and contact
  reordering, allowing Tab to continue to Display and Radio. If the focused
  contact leaves the list, focus moves to the current briefing tab.
- Cockpit-only Display and Radio launchers show complete inset focus rings.
- Escape collapses the nearest expanded panel containing keyboard focus and
  returns focus to that panel's disclosure when closing from its contents.
  Escape on the disclosure itself closes without leaving the collapsed control
  focused. Cockpit Contact and Live Signals panels follow the same nesting rule.
- Cesium's bottom-left Data attribution control and lightbox Close control are
  in the Tab order and support Enter and Space. Close, Escape, and backdrop
  dismissal restore focus and synchronize the disclosure state.

- CCTV testing uses the normal launcher for keyless startup, credential loading,
  localhost binding, and explicit LAN-exposure warnings while retaining its
  smaller source-pack limits.
- CelesTrak, Launch Library, terrain-height, and aircraft-enrichment failures
  return generic error messages. Related diagnostics omit raw exception details
  and upstream error bodies; response statuses and cache fallback remain intact.
  Includes the security fixes contributed by Tom-Neverwinter in PR #171.

#### Fixed

- Map Source keyboard opening retries focus until the selected tile is visible.
  Leaving the disclosure, pointer interaction, or closing the tray cancels the
  pending handoff so delayed work cannot pull focus back.

- Scope, Bloom, Sharpen, location search and generated style sliders expose
  explicit accessible names. The first-run checkbox retains its native label.
- FIRMS records a source as successful only after appending its rows, avoiding
  contradictory success/failure status if aggregation throws.
- Radio country filtering and voice country requests now resolve common English
  names and exonyms that `Intl.DisplayNames`' primary label omits, so requests
  like "play radio in Turkey" no longer fail closed (Turkey → Türkiye, plus
  Myanmar/Burma, UAE, Holland, Swaziland, East Timor, Cabo Verde, Vatican).
  Ambiguous names such as a bare "Congo" or "Korea" still fail closed.
- Mapped-site outages show their scheduled retry countdown and distinguish
  known Overpass rate limits, timeouts, and query failures. Search feedback no
  longer claims a refresh succeeded while the layer is unavailable or loading.
- Mapped installations retain valid ways and relations that provide bounds but
  no center. Invalid, inverted, and excessively wide bounds are rejected.
- Clicking a selected installation again or clicking elsewhere clears its
  selection; later refreshes no longer reclaim it after a click-away.
- Visual presets explain their effects on hover. Unavailable map sources name
  missing credentials and Provider Settings, while configured-but-failed
  Google 3D routes explain the failure without asking for another key.

- The Overpass proxy now rotates to the next mirror on any non-2xx upstream
  response, not only on 5xx. `overpass-api.de` and its `lz4` alias answer 406 to
  the proxy's User-Agent while two of the configured mirrors answer 200 to the
  identical request, so the fan-out stopped at the first refusal with healthy
  mirrors untried. The refusal was also cached to memory and disk and served as
  data — boundary-class queries hold a month-long TTL — which affected every
  Overpass-backed feature: road geometry, annotation outlines and place lookup.
- Existing cached refusals are now ignored immediately, including during
  stale-data fallback. Concurrent identical requests share the same last-good
  fallback when all mirrors refuse, without duplicating upstream requests.
- A keyless place lookup no longer remembers a network failure as "no such
  place". A blip while Photon was answering used to be memoized for the rest of
  the session, so the query kept returning not-found from memory on a network
  that had since recovered. A miss is now cached only when every source
  consulted actually returned a verdict.

#### Added

- Keyless place search. The LOCATION search box and the `fly_to_location` voice
  tool now resolve place names through Photon (komoot, over OpenStreetMap) when
  no Google Maps key is configured — previously the lookup threw. Google stays
  the primary path and is unchanged when it answers; the fallback also covers a
  key whose Geocoding API is not enabled, which Google reports as HTTP 200 with
  `REQUEST_DENIED`, so an empty result is the detector rather than an error.
- The same keyless fallback now covers the remaining two place lookups: map
  annotations ("annotate the botanical garden") and the Radio layer's
  "near \<place>" selection. Radio previously threw without a key, which
  surfaced as a failed voice turn rather than as a station it could not place;
  annotations silently failed to anchor. Annotation footprints match OSM on the
  resolved feature's canonical name, so locality words in the request cannot
  pull the outline onto a neighbouring building.

- Refresh vulnerable transitive dependencies and update browser/image tooling
  to Puppeteer 25.10.0 and Sharp 0.35.4. Cesium remains on 1.138.0.
  Browser QA awaits the new asynchronous executable-path lookup.

### Live CCTV video

- Live HLS video shares one decoder between the camera panel and projection,
  with a DelDOT HTTPS source pack. Credit: Daniel Slay (@Danielslay86), PR #489.
- Maintainer adjustments bound sessions and downloads, remove disk/subprocess
  remuxing, reject redirects, and clean up playback on switching or disabling.

## [0.1.1] — 2026-09-01 — Installation and live-data fixes

### Changed

- Tightened the README opening around keyless setup, source freshness, modeled
  experiences, and the accessibility of the provider stack.

### Fixed

- Pinokio now recognizes its nested successful-install marker, so a completed
  one-click install exposes Start instead of returning to Install.
- The keyless `dev-fresh.sh` startup summary now names Esri World Imagery with
  keyless terrain and identifies OpenStreetMap as the fallback.
- All three VIIRS sources now reach the Active Fires layer. Merging a source's
  detections used argument spread, which exceeds the engine's argument limit on
  the two largest sources and dropped them entirely — leaving roughly a third of
  global detections while reporting each dropped source twice, once as
  successful with its real count and once as failed.
- `./scripts/dev-fresh.sh` no longer crashes on stock macOS bash 3.2 when no
  provider keys are exported: expanding the empty external-keys provenance
  array under `set -u` was fatal there. Launches with exported keys are
  unchanged.

### Security

- GBFS proxy body-size cap now measures the response in bytes
  (`Buffer.byteLength`) instead of JavaScript string length, so the
  `GBFS_MAX_BODY_BYTES` limit holds for multi-byte payloads and cannot be
  overrun by non-ASCII upstream responses.

## [0.1.0] — 2026-08-31 — One-click install, keyless boot, Provider Settings

### Added

- **One-click install** via Pinokio. Keyless boot lands on a live Esri World
  Imagery satellite globe with keyless terrain; OSM takes over automatically if
  Esri is unreachable, and the globe continues without terrain if its source is
  unavailable.
- **Provider Settings** (the POWER UP panel): add, replace, or remove API keys
  inside the app. Credential files are made owner-only before any secret is
  written — verified on macOS and Windows — and keys configured outside the
  panel are shown read-only, never rewritten.
- **Keyless capability responses**: the optional HUD summary and place-search
  endpoints return a deliberate "not configured" success instead of errors, and
  never consume rate-limit quota.
- `.gitattributes` normalizes line endings, so Windows clones pass the full
  test suite out of the box (#81 — thanks @ethanstoner).

### Changed

- README rewritten keyless-first around the provider ladder: zero keys → free
  Cesium ion (eligible personal, non-commercial use) → billing-enabled Google
  Maps.
- Browser-built data modules no longer import `node:fs`; a repo-wide boundary
  scan test keeps it that way (#83 — thanks @ethanstoner).
- Aircraft-identity voice answers explicitly cover operator, type, and route,
  and say so plainly when enrichment is unavailable instead of guessing.

### Security

- Provider Settings answers only local, unproxied requests and disables itself
  entirely whenever the server is shared. Public datacenter and dam datasets
  omit contact-oriented fields (see the dataset READMEs).

## Pre-release development history

The dated entries and internal milestone numbers below predate the first
tagged GitHub Release. They are retained as project history and do not
represent previously published GitHub Releases.

## [Unreleased] — 2026-08-24

### Added

- Added honest aircraft identity narration: callsign, operator, registration,
  type, and route come only from selected-contact context, and missing operator,
  route, or type enrichment is named explicitly.
- Added local, publication-compatible copies of the two README PNGs, with source
  records and third-party-license boundaries in `docs/media/README.md`.
- Added regression coverage for aircraft identity narration and optional-key
  loading feedback.

### Changed

- First-run presentation now opens with Detection `DENSE` at 75%, `ELASTIC`
  allocation, Fade 7%, Outside 1%, scope feather 11%, and aircraft 3D models in
  `PROXIMITY`. Stored state and share links still override these baselines.
- The 17 selected README GIFs remain unchanged and are documented separately
  from the two owner-published PNGs.
- Bundled datacenter and dam snapshots now omit contact-oriented fields and
  note values containing email or phone identifiers. Feature geometry, names,
  operator/capacity/river metadata, counts, and ODbL terms are unchanged.
- Public documentation and the L9 release matrix no longer reference non-public
  planning material or repository history.

### Fixed

- A missing optional FIRMS key no longer turns the complete Environmental
  mission into `LOAD FAILED`. The FIRMS row still reports `KEY REQUIRED`, while
  earthquakes continue to load. Real lifecycle and fetch failures retain
  failure priority.
- The mapped-installations layer retries after an unavailable request when it is
  enabled or the camera settles.
- Aircraft trails attach to the rendered aircraft transform and remain near the
  rear center across headings. Parked aircraft do not draw a moving head
  segment.
- Grounded aircraft keep validated floor evidence through temporary terrain
  outages and wait for measured photoreal-surface evidence before a 3D model
  takes over from its billboard.
- Cockpit altitude uses aviation MSL data rather than Cesium render height.

### Security

- Production transitive dependencies resolve to patched DOMPurify and
  protobufjs releases without changing the Cesium version or application APIs.
- Production dependency audit reports no known advisories; remaining audit
  findings are confined to development and QA tooling.

## [Unreleased] — 2026-08-23

### Added

- Added a first-run mission launcher for Contacts, Space Missions,
  Environmental, and manual exploration.
- Added terrain-validity gating and bounded last-known placement for grounded
  aircraft models.

### Changed

- Environmental consistently presents both earthquakes and NASA FIRMS fires,
  with honest optional-key degradation.
- The tracked aircraft trail acceptance bar is visual: roughly rear-center,
  stable across headings, with minor hull overlap allowed and no conspicuous
  top, bottom, or lateral projection.

## [Unreleased] — 2026-08-18 to 2026-08-22

### Added

- Added the four-source Map Source tray, share-link v2 state, cockpit/context
  voice parity, MSL altitude readouts, and close-range tracked aircraft models.
- Added the L9 release-candidate matrix, AIS feed watchdog, voice cost controls,
  satellite classes, and the shared world-overlay host.
- Added deterministic first-run, map-source, floor, overlay, tracking, and
  aircraft-model regression harnesses.

### Changed

- Consolidated world labels, cards, tracked readouts, CCTV thumbnails, cable
  labels, mission labels, and detection presentation under shared allocation and
  lifecycle rules.
- Reduced idle rendering through the render governor and explicit scope mask.
- Improved cockpit layout, context restoration, keyless feed honesty, and
  aircraft 2D/3D handoffs.

### Fixed

- Fixed degenerate depth picks, map-source restore states, route-camera motion,
  bright-ground label readability, grounded display flooring, and cross-layer
  tracking cleanup.
- Fixed stale overlay callbacks, parked-idle render leaks, cable-label sweep
  starvation, and several share-link state conflicts.

## [Unreleased] — 2026-08-02 to 2026-08-16

### Added

- Added Global Context modes, Cockpit briefing surfaces, Radio context,
  satellite mission replay, and real per-class aircraft models with adjacent
  provenance records.
- Added a shared screen-space overlay system with bounded allocation for labels,
  cards, callouts, detection brackets, and selected-object presentation.

### Changed

- Unified right-side product controls and responsive cockpit/map layouts.
- Migrated public-safe neighborhood geometry to DataSF and tightened safe local
  development defaults.
- Improved proxy resilience, annotation outline bounds, CCTV enable pacing,
  contact de-emphasis, and deterministic visual stacking.

## [Unreleased] — July 2026

### Added

- Added live NASA FIRMS fires, optional live TomTom traffic, Caltrans and TfL
  CCTV packs, CCTV viewsheds and direct-manipulation calibration, citywide CCTV
  cards, Natural Earth regions, analyst queries, and voice routing QA.
- Added the end-to-end vertical-datum system for aircraft, vessels, CCTV,
  annotations, trails, and terrain-aware rendering.
- Added aircraft class silhouettes, path-derived display heading, ADSBDB
  enrichment, cached CelesTrak TLE lookup, and next-ISS-pass prediction.

### Fixed

- Fixed elevated-airport aircraft placement, vessel sea-surface placement,
  close-zoom FIRMS anchors, antimeridian region framing, annotation resolution,
  cross-layer tracking ownership, and CCTV projection lifecycle issues.

## [Unreleased] — June 2026

### Added

- Added OpenAI Realtime voice control, scene-aware entity context, viewport image
  grounding, the AI HUD summary, live AIS vessels, infrastructure layers, map
  source switching, free-text navigation, and server-side data proxies.
- Added hybrid map annotations, 3D aircraft, panoptic detection, tracking
  harnesses, and public data attribution.
- Added MIT source licensing, security guidance, contribution guidance, data
  source notices, and third-party asset boundaries.

### Changed

- Removed the experimental AI video-edit style and retained seven deterministic
  visual styles.
- Moved Realtime text-history trimming to the server-side retention policy while
  keeping only the latest viewport image in conversation context.

## [0.7.0] — 2026-02-18

- Added the Bikeshare Pulse layer and panoptic label improvements.
- Improved tracked-item boxes, post-render alignment, and CCTV projection
  quality.
- Removed the experimental shift-drag CCTV calibration interaction.

## [0.6.0] — 2026-02-10

- Added the initial multi-layer 3D globe experience, visual styles, live
  aircraft, satellites, earthquakes, CCTV, traffic, FIRMS, infrastructure, and
  performance controls.
- Added entity inspection, tracking, scenes, keyboard controls, and shareable
  views.

## [0.1.0] — 2026-02-09

- Initial project version.
