# Tools and the MCP server

Tools answer questions from God's Eye View data for language-model clients.
They are defined once and exposed through adapters: the Model Context Protocol
(MCP) and function calling, which voice uses.

To use them from Claude or Codex, see [MCP setup](MCP_SETUP.md).

## Layers

| Owner                                                              | Responsibility                                                                                   |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `src/tools/`                                                       | Tool definitions, catalog composition, argument validation, shared `area` and result helpers     |
| `src/tools/queries/`                                               | Queries, one file per domain, reading only portable source contracts                             |
| `src/tools/mcp/`                                                   | MCP protocol (JSON-RPC) and a stateless HTTP transport; knows the catalog interface, not queries |
| `src/tools/functions.js`                                           | Function-calling adapter: tool records and results for function-calling clients                  |
| `src/tools/services.js`                                            | The default services: the layers' source factories and request services, given a resolving fetch |
| `server/mcp/`                                                      | Node composition: points the sources at a running app's `/api` routes; serves stdio and `/mcp`   |
| `server/standalone/voiceTools.js`, `src/standalone/toolCatalog.js` | Standalone voice composition: the session's tool list and the browser catalog                    |

Dependencies point downward only. `gods-eye-view/tools` and
`gods-eye-view/tools/mcp` are portable exports: they reach no application,
rendering, Node, Cesium or browser-global code, which
`npm run check:boundaries` enforces. In the application, only voice reaches
them: `withToolCatalog` in `src/voice/gevRealtime.js` imports the
function-calling adapter, and the standalone entry supplies the catalog.

## Definitions and composition

`defineTool({ name, kind, title, description, inputSchema, requires, run })`
validates and freezes a tool. `kind` is `query` (answers from data, read-only)
or `action`. `inputSchema` uses a JSON Schema subset that `src/tools/schema.js`
checks completely; unsupported keywords are rejected at definition time.
`run(args, { services, signal })` resolves to `{ summary, data }`: one sentence
for people and a structured object for programs. A tool may also return `images`,
each `{ mimeType, data }` with base64 data; the MCP adapter sends them as image
content. MCP results carry the summary and the data as JSON text, plus both in
`structuredContent` (`summary` beside the data's own fields), for clients that
read only one of them. A tool only an app may call sends its data there alone.

`composeCatalog({ tools, services, replace, interceptors })` builds a catalog:

- **Tools**: an application adds its own tools to `coreTools`. Reusing a name
  fails unless the name is listed in `replace`.
- **Services**: each tool names the services it reads in `requires`. Tools
  whose services are not supplied are left out.
- **Interceptors**: `(call, next) => next(call)` functions wrap every call,
  outermost first. They can observe, reject or change a call.
- **Composite tools**: `run` receives `tools`, with `has(name)` and
  `call(name, args)`, to call other tools through the same catalog, so
  replaced tools and interceptors apply. Interceptors see such calls with
  `parent`, the calling tool's name.

### Surfaces

`src/tools/surfaces.js` lists which tools MCP and voice offer. A tool is on
both unless `TOOL_SURFACES` turns it off; edit an entry to turn a tool on or
off for one surface. MCP leaves out place search, routing, plain
weather and wind, the regional brief, radio, bike share and
transit, which assistants already cover or which add little without the
globe. `catalogForSurface(catalog, surface, overrides)` is the
view a surface exposes: it lists and calls only the tools it offers, while
composite tools still reach the whole catalog. `toolsForSurface` gives the
same selection as a list of definitions, such as for the voice session's tool
list. Voice leaves out tools that answer with images, link to the app, or
repeat what its app actions answer. It also leaves out `get_air_quality` and
`get_gnss_integrity` for now because the Realtime prompt (instructions plus
tools) is at its size budget.

Expected failures throw `ToolError` with one of `invalid_arguments`,
`unavailable`, `unsupported`, `malformed` or `retry_later`. Other errors are
reported to clients without details.

## Workflows and runs

An analysis workflow is one catalog tool plus what the analyst UI needs to
offer it. `src/workflows/` holds the registry and the runs; TOOLS
starts them and Context ▸ Runs shows them.

- `defineWorkflow({ workflowId, tool, title, phrases, group, appliesTo,
controls, toArgs, collect })` validates and freezes one. `phrases` are other
  English names a typed or spoken line may use for it. `group` is `verify`,
  `detect` or `monitor`. `appliesTo.scopes` lists what a run starts from:
  `entity`, `aoi` (a drawn point, line or polygon, or a place found by name),
  `scene` (the view's bounds) or `global`. `appliesTo.layers` and
  `appliesTo.geometry` narrow where it is suggested (`workflowApplies`);
  `appliesTo.moving: false` keeps a moving item (an aircraft, a ship, a
  satellite: an `entity` scope with `moving: true`) from being where it runs.
  `scopeFits(def, scope)` says whether a scope will do; `needs`, one sentence,
  says after a refusal how to get a place that will. A workflow that takes
  `aoi` takes a buffer (`buffers: true` on the definition) unless it says
  `buffer: false`, as Satellite overhead pass does: only the place's centre
  counts there.
  `section` names its group in TOOLS (`WORKFLOW_SECTIONS`: `map`, `imagery`,
  `movement`, `heat`, `places` or `cameras`); without it the row is under
  Workflows. `inTools: false` gives it no row, for a workflow that only a
  button elsewhere starts.
  `controls` are Setup form hints, one per argument; `defaultParams(def)` is
  their defaults. A control with `when: { param, value }` shows only while
  another control holds that value. `toArgs(params, scope)` builds the tool's arguments
  (default: the params). `toolFor(params)` names the tool a run with those
  params calls when it is not `tool`; returning nothing keeps `tool`. `collect(result, { params, scope })` returns
  `{ summary, evidence, fallbacks, steps, artifacts }` from the result and the
  run's frozen input (default: those keys of `result.data`). `setupPanel:
{ component, params }` adds a panel of the workflow's own under Setup's
  controls, such as a list of satellite passes to pick from. It gets `place`
  (the scope Runs on shows, or null), `params` (the values so far) and
  `setParam(name, value)`, and may set only the params it names, none of
  them a control's; Run passes those on as they are. What it sets belongs
  to the place it was set for: another place starts without it, Edit brings
  a run's back, and runs started without Setup never get it. A workflow
  placed by its own fields shows no panel. `setupPanel.inputs` describes, as
  controls, the params `run_workflow` may set by name. `fromWords` lets a
  workflow read a `run_workflow` request itself: which cable or satellite
  pass a name or a day means, what to choose from, or why there is none
  (`src/workflows/registry.js` `defineWorkflow`). Text kept in a run
  is data shown as given, or English source text with values, `{ text,
values }`, translated where it is shown (`src/workflows/runText.js`).
- `createWorkflowRegistry()` holds an application's workflows, in registration
  order. A host registers its own the same way, and `replace(def)` puts its
  own version in the place of a registered workflow with the same id (it
  returns the undo). `findWorkflow(defs, name)`
  finds one by id, English title or phrase.
- `createRuns({ registry, catalog, artifacts })` starts and keeps runs for the
  session. `catalog` is the full tool catalog or a loader for it, not the
  voice surface's (which leaves some tools out). `start({ workflowId, params,
scope, requestId, origin })` freezes the params and scope, calls the tool
  once and returns the run's record. The same `requestId` returns the same run.
  A workflow runs one at a time; a second start while one is going throws
  `RunError` `busy`. Starting it again with the same params and scope
  forgets the ended run it repeats, with its overlays. A record has `runId`, `workflowId`, `origin` (`ui`,
  `omnibar`, `chat`, `voice`, `mcp`), `resolvedInput`, `status` (`queued`,
  `running`, `succeeded`, `failed`, `cancelled`), `summary` (from `collect`),
  `toolSummary` (the tool's own English sentence, which voice says), `data`,
  `steps`, `fallbacks`, `evidence`, `mapArtifacts` and `error` (`{ code,
message }`: a tool's own `ToolError` message, else code `internal` with a
  fixed message; a page in another language shows the code's text). Every change replaces the record with a new frozen one;
  `subscribe(fn)` hears each change, and `done(runId)` settles with the ended
  record. The newest 50 ended runs are kept.
- An evidence item may carry a `section` (consecutive items of one section
  show under its heading: Imaging passes uses `upcoming` and `recent`), a
  `group` (consecutive items of one group fold under its name to the first
  until opened; no core workflow gives one now), an
  `imagery` pick, `{ satellite, day }`, which the Image button hands with the
  run's place to `installWorkflows`' `showImagery(place, pick)` option
  (`src/app/workflows.js`), and a `track`, `[{ lat, lon }]`. `showPath(runId, index)` draws item `index`'s
  track with the run's overlays, or takes it away when it already shows; the
  record's `pathShown` is the item whose path shows, or null.
- A run's buffer is `params.buffer_km`, in kilometres on a 0.5 km step: −5 to
  50 for an area, 0 to 50 for a line (`BUFFER_LIMITS`, `bufferable` and
  `bufferProblem` in `src/workflows/bufferRules.js`). Out of its limits, `start` throws
  `RunError` `invalid_request`; on the view, an item, a point or a workflow
  without buffers it is dropped. The run's stored input keeps the place as
  given, and the record's `runScope` holds the buffered one (the camera
  frames it, and a pass's Image looks there); the tool or live workflow gets
  the buffered scope, and a tool never sees `buffer_km` itself (`bufferedScope`
  in `src/workflows/buffer.js`: the outline grown or shrunk with Clipper2,
  islands kept apart, at most 4,000 points), and the run draws its outline
  dashed with the run's overlays. A buffer that leaves nothing of the area
  fails the run with code `refused`. Recent Imagery takes a buffered area's
  own box, with no padding on top.
- `createRunArtifacts({ apply })` keeps each run's map overlays as plain data.
  `apply(artifact)` draws one and returns its removal. Showing a run's overlays
  again draws what was stored; reopening a run never calls its tool. Cancelling
  or clearing a run removes its overlays.

In the application, `createApplicationTools` installs workflows only when the
host passes `workflowCatalog` (a loader of the full catalog; the standalone
app passes `loadWorkflowCatalog` from `src/standalone/toolCatalog.js`). It
registers Core's own (`src/workflows/coreWorkflows.js`: Live cameras here,
Imaging passes and Satellite overhead pass) and returns `workflows`: `{ registry, runs, scopes, start,
forSelected, openSetup, destroy }`. A host registers more on
`workflows.registry`; `forSelected()` lists the workflows that fit the
selected item and `openSetup(workflowId)` opens one's Setup on it (false
when no item it can run on is selected or the workflow is unknown). Overlays are drawn
on the annotation board as marks the workflow owns (`annotate(specs, { owner
})`): placed as given, outside the person's mark limit, Draw, clear and undo,
and never moving the camera on their own: Path frames the place with the
track it draws (`pathFrame` in `src/workflows/coreWorkflows.js`). A run
starts from TOOLS (a row opens its Setup in Context ▸ Runs, on
the selected item, a drawn shape or the view), from an area's page in
Context ▸ Areas (a drawn shape or an imported file's feature, whose scope
names it: `areaId`, `drawn:<markId>` or `import:<importId>:<index>`; the
page lists the runs made there), from a drawn shape's card in
Context, from the omnibar
("live cameras in Austin", "run next satellite pass here";
`src/ui/omnibarWorkflows.js`), or from voice and typed chat with the
`run_workflow` action (`src/voice/workflowActions.js`). That action takes an
`areaId`, an area on the map (the id `resolve_area` gave the area it drew, a
drawn area's `drawn:<markId>` or its mark id), which wins over `place` and
`where`, and a `buffer_km`; an `areaId` not on the map is refused with code
`AREA_NOT_FOUND`, a buffer out of its limits or step with `INVALID_BUFFER`
and the run's reason. Its `params` sets the workflow's controls by name
(`controlProblem` in `src/workflows/registry.js` checks each value; none is
clamped). A name the workflow has no control for is refused with
`UNKNOWN_PARAM`, a value a control does not take with `INVALID_PARAM`, and a
workflow placed by its own fields (Directions) with one unset with
`MISSING_PARAM`; each refusal's `takes` lists the controls: `param`, `kind`
and its limits or option values. A place by name is looked up;
`PLACE_NOT_FOUND` then names its control in `param`. `satellite` and
`buffer_km` win over `params`. The answer's `found` is how many items the run's
evidence lists; a live run lists none, so it has no `found`, only its
`summary`. Runs from typed chat have origin `chat`, spoken ones `voice`.

## Services

`gods-eye-view/tools/services` builds the default set with
`createToolServices({ fetchImpl, appUrl })`. Services are the portable source factories the layers already use, such as
`createUsgsEarthquakeSource`, `createFirmsSource` and `createLaunchSource`,
plus a `places` service with `resolve(name, { signal })`. Sources request
relative `/api/...` paths through an injected `fetchImpl`, so the same tool
code runs wherever an application routes those paths.
The `airQuality` service reads OpenAQ through the app server's
`/api/air-quality/openaq` route, which needs the server's OpenAQ key.
The `weather`, `regional`, `terrain`, `summary` and `features` services are the
application request services from `gods-eye-view/application/requests`.
`situation_brief` and `military_awareness` run each section whose services are supplied and mark the
others unavailable. `app` is `{ baseUrl }`, the address links open. The `bikeshare` service is `{ systems, getStations }`: the system registry and
the GBFS source. `createGeocodePlaceService` resolves place names through `/api/geocode`, preferring
places inside the box its optional `bounds()` returns (`createToolServices`' `viewBounds`; voice
reads the view at each lookup with `viewBounds` in `src/voice/viewBounds.js`: the view rectangle, or
with the horizon in frame a box around the camera, so a name over Austin finds the Austin place);
`createPlaceSearchService` searches `/api/google/*` and reports when no search key
is configured; `createRouteService` plans routes through `/api/route`. A resolved place carries
`types` when the geocoder says what kind of place it found (Google's type names; the keyless
geocoder maps its own to them), `countryCode` when that is a country, and `englishName` when the
geocoder answers in another language and gives its English name too (`english_name`: the Nominatim
route does, and a host's own geocoder can). The local MCP server asks that keyless geocoder in
English, as an English browser does: asked in no language, it ranks places by their local names.
When the first answer is a settlement or country under another name ("Cologne" for "Köln") and a
later one matches the name asked for, the keyless geocoder asks once more for local names, and
takes the first answer if it is called that there.

The `outlines` service gives a place name its boundary:
`resolve(name, { point, types, found, countryCode, signal })` returns
`{ id, name, level, source, bbox, contains(point) }`, with `country` for a state or province, or
null. The default set's, `createBundledOutlineService` in `src/tools/outlines.js`,
reads the bundled Natural Earth packs: countries, states and provinces, and named seas and
natural regions, matched by the same ladder as the app's area questions, so a name has the same
area id in both. The packs load on the first lookup, fetched in a browser and read from disk under
Node, so the local MCP server has them too. An outline answers only the place the geocoder found:
its box must hold the geocoder's point, a name several units share ("Georgia") is the one that
holds it, and a country's or a state's outline needs a place the geocoder types as one, so "New
York" the city keeps its box. A country's outline also answers a place typed as a state that lies
inside it (the packs have England and Puerto Rico as countries), and a natural region's answers no
town, so "Ibiza" the town keeps its box. The packs carry English names, so a name they lack
("Sverige") is looked up by the geocoder's name for the place it found (`found`: its `englishName`,
else its `name`, "Sweden"), and a country then by its ISO code (`countryCode`, "SE"), since a
geocoder may answer in the page's language alone; the same checks apply, and a geocoder that does not say the place is a country or a
state adds nothing. `aircraft_in_area` is the tool that counts by it; without the service, or
without an outline for the name, a place name is counted over its box.

## Views

`gods-eye-view/view` (`src/view/index.js`) describes what the app shows,
independent of how it is shown: a camera (lat, lon, altitude, heading,
pitch), data layers, visual style, map imagery, and an aircraft, military
aircraft or satellite to follow. `createView` builds and bounds one,
`viewToParams` and `viewFromParams` write and read it in the share-link
format the app restores, and `viewUrl` gives the address that opens it. The
style names are the ones share links use; a retired style (`snow`) is read
as `normal`. Ships cannot be followed from a
link yet. An aircraft's `follow` may ask for its cockpit view
(`cockpit: true`); links cannot carry that and open the app following it.

A view can also carry `annotations`, the marks the app's `annotate_map`
action draws (pins, highlights, areas, arrows, routes and labels at a place
name or coordinates). Links carry them in the `an` parameter, and the app
draws them once the link has been restored.

A view can open street-level photos too: `street_level` names a source
(`google` for Street View, `mapillary`, `kartaview`, `panoramax`, or none for
the lit one) and a point, by default the spot the camera looks at. Street View
shows only on the Google 3D map, so a `google` source sets `map` to
`photoreal` and refuses another; a view cannot both follow an entity and open
photos. Links carry it as `sl=<source>,<lat>,<lon>`: once restored, the app
runs `show_street_level`, which flies there and opens the nearest photo. A
plain link with a `google` source only arms the panel for Open Google Street
View; a view posted into the embedded app opens it, and so does the panel
page's own opening link, but only for a tool result issued in the last five
minutes (an older one, such as a host remounting the panel, only arms);
`?embed=1` on a published link does not. Mapillary,
KartaView and Panoramax, which do not bill per image, open at once. A link
that follows an entity ignores `sl`.

A view with the `recent-imagery` layer on can name its area and up to two
picked days: `recent_imagery` is `{ west, south, east, north, days }` in
degrees, with days as the layer names them (`S30:2026-09-28`; products `S2`,
`S30`, `L30` and `VIIRS`). One day shows alone, two open side by side (A / B),
and none lets the layer pick. `get_recent_imagery` answers with the area it
searched and the day it shows. Links carry it in the layer's own options
(`w`, `s`, `e`, `n`, `a`, `b`, `m`), so there is no new parameter. `createView`
leaves out an area a link cannot carry and days that do not exist, and the
layer still refuses an area over 1,000 km. A view posted into the embedded app
sets them before the layer turns on (`recentImageryOptions`), without saving
them as the visitor's choice.

Tools take a view as `VIEW_ARGUMENTS`: an `area` to frame from above, or a
`camera`, plus `layers`, `style`, `map`, `follow`, `annotations` and
`street_level`. A tilted camera over an area looks at its center from behind;
camera fields given with an area override its framing. A passed-through
view's `street_level` point moves with a new `area` or camera position (a
turned camera keeps it); its `recent_imagery` is left out then, and when
`layers` leaves the layer out. `resolveViewArguments` turns them into a view. The
app's own links (the address bar, Copy Link, `/share/<code>`) do not carry
`sl`; see `docs/SHARE-LINK-FORMAT.md`.

### The God's Eye View panel

`show_in_gods_eye_view` names an MCP Apps view (`io.modelcontextprotocol/ui`):
`_meta.ui.resourceUri` is `ui://gods-eye-view/globe`, a `text/html;profile=mcp-app`
resource from `createGlobePanelResource({ runtime })` in
`src/tools/globePanel.js`, with the panel's script from
`src/app/globePanelRuntime.js`. Clients that display apps render it inside
the conversation. The panel completes the MCP Apps handshake
(`ui/initialize`, `ui/notifications/initialized`,
`ui/notifications/size-changed`), and for each
`ui/notifications/tool-result` carrying a view it loads the app in inline
embed mode the first time and posts later views to that same app, so the
globe changes without reloading. Its "Open in God's Eye View" button asks
the host to open the link (`ui/open-link`).

Hosts serve panels from their own sites and may refuse other addresses;
Codex, for one, refuses any address on the user's machine. So the panel
never requests the app's server itself. It loads everything from the app's
own paths through `panel_request`, a tool meant for the panel: it is
marked `_meta.ui.visibility: ["app"]`, and each call must carry the key the
MCP server puts in its panel page. Any client can read that page, so the key
keeps the tool from clients that only list it, and is not access control. The
MCP server requests the path from the app's server and returns the response,
compressed and in parts when large.
The same path works in every host. Only
map imagery, tiles and fonts load directly, from the providers the
resource's `csp` lists, Recent Imagery's catalogs and pictures among them
(NASA CMR, GIBS and Worldview Snapshots, Earth Search and its Sentinel-2
files, each host by name). `panel_request` refuses Provider Settings
(`/api/setup`), credential and model endpoints (`/api/realtime`,
`/api/openai`), `/mcp` and the development server's internal routes, in any
letter case, encoding or dot suffix.

The panel loads the app's panel build, which `npm run build:panel` writes to
`dist/panel` and the servers serve at `/panel/`: one app script, one
stylesheet, and Cesium's script, which carries its workers and starts them
from memory (`CESIUM_WORKERS`). Files those workers load themselves are
embedded in a prelude the panel runs ahead of them, since a worker's
requests reach the panel page's own site. Rebuild it after changing
the app.

Hosts differ in ways the panel works around, all inside the panel only:
images and stylesheet files arrive as `data:` URLs, since some hosts refuse
`blob:` images; code that needs an https address for the app gets
`GEV_APP_BASE_URL`, since some hosts serve the page from their own scheme;
the globe keeps drawing from a timer when the host reports the panel hidden
and stops animation frames; and 2D canvases are kept in memory
(`willReadFrequently`), since a host that treats the panel as off screen may
drop their GPU contents and show the overlays as black over the globe.

Tools declare a UI resource with `defineTool({ ui: { resourceUri } })`, and
an app-only tool with `ui: { visibility: ['app'] }`;
`createMcpServer({ resources })` serves `resources/list` and
`resources/read`.

### Embed mode

`?embed=1` shows only the globe: clean view, with the HUD, panels, welcome
and setup prompts hidden; provider attribution stays. A page that frames it
changes the view by posting `{ type: 'gev:view', id, view }` to the frame.
The app applies it through its own actions (style, map, exactly the view's
layers, annotations, then the followed entity, retried until its layer has
it, or the camera when nothing is followed or the entity is not there yet,
since a camera flight would end the follow; then cockpit view when asked) and
answers `{ type: 'gev:view-applied', id, ok, steps }` to the origin that
sent the view. It posts `{ type: 'gev:ready' }` once it can take views, and
only its parent page can send them. See `src/app/embed.js`.

No page may frame the app by default: every document keeps
`X-Frame-Options: DENY` and `frame-ancestors 'none'`. Setting
`GEV_EMBED_FRAME_ANCESTORS` lets the pages it names (CSP frame-ancestors
sources, separated by spaces or commas, or `*` alone for any page) frame
embed-mode documents only. Sources may carry a path, such as
`https://partner.example/embed/` (the trailing slash matches every path under
it), or a `*` host after a scheme, such as `https://*`. Entries that are not
CSP sources (another quoted word, a query or fragment) are dropped with a
startup warning rather than written into the header, and a `;` makes the whole
value ignored, so embed documents keep `frame-ancestors 'none'`. The MCP Apps
panel loads the app into its own page and needs no framing.

Answers that have something to show include `data.view`: the view that
shows them, with the matching layers on, an area framed from above, and a
single aircraft or satellite followed, plus `url` to open it (null when the
app's address is not configured). `suggestView` in `src/tools/views.js`
builds one.

## The `area` argument

Location-scoped tools take `area` as exactly one of a `place` name, a `bbox`
(`[west, south, east, north]`, crossing the antimeridian when west exceeds
east), or `lat`, `lon` and `radius_km`. Lists default to 25 rows, at most 200,
and report `total`, `returned` and `truncated`.

## MCP

`createMcpServer({ catalog, name, version, instructions, descriptions, decorate })`
implements `initialize`, `ping`, `tools/list` and `tools/call` for protocol
revisions 2025-11-25, 2025-06-18 and 2025-03-26. `descriptions` overrides a
tool's title or description for this surface; `decorate(definition, tool)`
merges extra fields into each listed definition. `createMcpHttpHandler(server)`
returns a `Request`-to-`Response` handler for stateless Streamable HTTP: one
JSON-RPC message per POST, answered with JSON. The host owns routing and any
access control in front of it.

## Voice

Voice offers the catalog's queries next to its app actions.
`toFunctionTools(tools, { exclude })` turns tools into
`{ type: 'function', name, description, parameters }` records, and
`toFunctionOutput(name, result)` turns a result into
`{ ok, tool, summary, data }`, counting images in `images_omitted` instead of
sending them.

The voice session token endpoint takes its tool list as `realtime.tools`.
`realtimeSessionTools(additional)` appends function tools to the app actions,
skipping names an action already uses, so `next_satellite_pass` stays the
action. The standalone server supplies the core queries that
`src/tools/surfaces.js` offers on voice, which leaves out tools that answer
with images, link to the app, or repeat what voice's app actions answer
(finding aircraft and ships by name, earthquakes, fires, datacenters, dams
and satellites overhead, which `analyst_query` covers). `aircraft_in_area`
and `vessels_in_area` stay on voice: the flights and vessels layers load only
around the view, and an `analyst_query` beyond the view that finds nothing
there (or is still loading) names the area call in `loadedAroundView`. So does
a plain flights count in a region or area that found aircraft when the layer's
regional fallback feed did not load all of it: it may be only part of the
area's.

In the browser, `initGevVoiceCommands({ toolCatalog })` takes a function that
resolves a catalog. App action names go to the action runner; other names the
catalog has go to `catalog.call` with the call's abort signal. The standalone
entry composes the catalog with `createToolServices` over the page's fetch and
loads it the first time voice calls a query.

## Running locally

Start the app (`npm run dev` or `npm run preview`), then register the stdio
server with an MCP client, for example Claude Code:

```bash
claude mcp add gods-eye-view -- npm --prefix /path/to/gods-eye-view run --silent mcp
```

`npm run mcp -- --api-base http://localhost:4173` selects another server.

The development and preview servers also serve the same tools over HTTP at
`/mcp`, for clients that connect by URL:

```bash
claude mcp add --transport http gods-eye-view http://localhost:4173/mcp
```

The route accepts only requests from this machine that name a loopback host
on the port they reached and, when a browser sends an `Origin`, come from
that same host. It refuses requests a proxy forwarded and refuses all
requests while launcher sharing is on. This is local transport safety, not
authentication. The
local server's tools request the app's `/api` routes and the public feeds
the sources already use. The panel's `panel_request` also requests the app's
own files and data routes for the panel: it requires the key in the panel's
page, and refuses Provider Settings, credential and model endpoints, `/mcp`
and the development server's internal routes. See SECURITY.md.

## Tools

| Tool                          | Reads            | Returns                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_earthquakes`             | `earthquakes`    | USGS M2.5+ events in the last 24 hours, or the last `days` (up to 30), strongest first                                                                                                                                                                                                                                                                                                                                        |
| `get_active_fires`            | `fires`          | NASA FIRMS detections in an area, highest radiative power first                                                                                                                                                                                                                                                                                                                                                               |
| `get_recent_launches`         | `launches`       | Launch Library 2 launches in the last 30 days, newest first, or with `days_ahead` those planned for the next days (up to 30), soonest first                                                                                                                                                                                                                                                                                   |
| `aircraft_in_area`            | `aircraft`       | Aircraft in an area, nearest first; `military: true` reads the `military` feed; `group_by` and `stats` count and summarize every match; a country, a state or province, or a named sea or natural region is counted inside its outline (the `outlines` service), any other place name over a box around it, as the summary and `counted_over` say                                                                             |
| `find_aircraft`               | `aircraft`       | Aircraft anywhere by callsign, ICAO address or registration                                                                                                                                                                                                                                                                                                                                                                   |
| `get_aircraft_track`          | `aircraft`       | Recent positions of one aircraft, thinned to 200 points                                                                                                                                                                                                                                                                                                                                                                       |
| `get_aircraft_info`           | `aircraft`       | Aircraft type and registration, and flight route, from adsbdb                                                                                                                                                                                                                                                                                                                                                                 |
| `vessels_in_area`             | `vessels`        | Ships reported by AIS in an area, nearest first, optionally by type; `group_by` and `stats` count and summarize every match; a place name is counted over a box around it, as the summary and `counted_over` say                                                                                                                                                                                                              |
| `find_vessel`                 | `vessels`        | Ships by MMSI, IMO number or name, among those the feed has loaded                                                                                                                                                                                                                                                                                                                                                                                    |
| `get_vessel_track`            | `vessels`        | Recent positions of one ship by vessel id or MMSI, thinned to 200 points                                                                                                                                                                                                                                                                                                                                                      |
| `next_satellite_pass`         | `satellites`     | Next pass over a place or point (default the ISS; a name several satellites share, a constellation or a Satellites layer `category`, or several `categories`, gives the first to rise), with naked-eye visibility                                                                                                                                                                                                             |
| `satellite_passes`            | `satellites`     | Low-orbit satellites of a category (default imaging), several `categories` or a name that can image a place, by sensor swath or usual pointing reach (edge passes too with every pass): each one's next and last pass, coverage, constellation, off-nadir angle (and a radar's incidence and side) and track; with `area`, judged by the place's outline                                                                      |
| `satellites_overhead`         | `satellites`     | Satellites in a group (a CelesTrak group, or `classified`: amateur observers' classified satellites) above a place or point now, highest first                                                                                                                                                                                                                                                                                |
| `find_cctv_cameras`           | `cctv`           | Public cameras in an area, nearest first                                                                                                                                                                                                                                                                                                                                                                                      |
| `get_cctv_snapshot`           | `cctv`           | An image from one camera, returned as image content; Street View fallbacks are labelled historical                                                                                                                                                                                                                                                                                                                            |
| `find_alpr_cameras`           | `alpr`           | OpenStreetMap-mapped license plate readers in a US/Canadian area up to 3°                                                                                                                                                                                                                                                                                                                                                     |
| `find_radio_stations`         | `radio`          | Radio Browser stations by area and/or search terms, with stream URLs                                                                                                                                                                                                                                                                                                                                                          |
| `search_places`               | `placeSearch`    | Points of interest matching a query within an area (Google Places)                                                                                                                                                                                                                                                                                                                                                            |
| `places_nearby`               | `placeSearch`    | Notable places around a place or point (Google Places)                                                                                                                                                                                                                                                                                                                                                                        |
| `plan_route`                  | `routing`        | Walking, driving or cycling route over OpenStreetMap, with a simplified path                                                                                                                                                                                                                                                                                                                                                  |
| `get_bike_share`              | `bikeshare`      | Live GBFS stations in an area, with bikes and docks available                                                                                                                                                                                                                                                                                                                                                                 |
| `get_transit_vehicles`        | `transit`        | Live GTFS-Realtime vehicle positions in an area, optionally one route                                                                                                                                                                                                                                                                                                                                                         |
| `get_traffic_flow`            | `traffic`        | TomTom flow in a city-sized area: speed vs free flow, congested and closed road                                                                                                                                                                                                                                                                                                                                               |
| `get_weather`                 | `weather`        | Current conditions at a place or point                                                                                                                                                                                                                                                                                                                                                                                        |
| `get_air_quality`             | `airQuality`     | Air-quality stations in an area, nearest first, with the US AQI God's Eye View computes from OpenAQ concentrations (needs the server's OpenAQ key). An empty result does not establish clean air.                                                                                                                                                                                                                             |
| `get_weather_map`             | `weatherMaps`    | The latest NOAA radar, satellite or lightning map image over an area                                                                                                                                                                                                                                                                                                                                                          |
| `get_wind`                    | `wind`           | GFS or IFS model wind 10 m above ground at a location                                                                                                                                                                                                                                                                                                                                                                         |
| `get_gnss_integrity`          | `gnss`           | Navigation-integrity cells (H3 resolution 4) from one adsb.lol snapshot of aircraft within about 460 km (250 nm) of the rounded point, anomalous first, then nearest. `score_percent` is the gpsjam cell score. Anomalies do not prove interference (ODbL). `beyond_sample_radius` marks a cell whose center is outside the sample radius. An aircraft that lost GPS can contribute to such a cell at its last good position. |
| `get_recent_imagery`          | `imagery`        | The most recent clear Landsat/Sentinel-2 image of an area (VIIRS fallback). Names the newest 10 m Sentinel-2 day for boxes up to 200 km across.                                                                                                                                                                                                                                                                               |
| `find_submarine_cables`       | `cables`         | TeleGeography cables and landing points by area or name (CC BY-NC-SA 3.0)                                                                                                                                                                                                                                                                                                                                                     |
| `find_infrastructure`         | `infrastructure` | OpenStreetMap datacenters or dams in an area, nearest first (ODbL)                                                                                                                                                                                                                                                                                                                                                            |
| `get_bhote_koshi_flood`       | `events`         | The 2026 Bhote Koshi flood: evidence trail in story order, flood path and imagery dates (CC BY-NC 4.0)                                                                                                                                                                                                                                                                                                                        |
| `get_regional_brief`          | `regional`       | What and where a location is, its weather and recent headlines                                                                                                                                                                                                                                                                                                                                                                |
| `get_cyclones`                | `cyclones`       | Active NHC/CPHC tropical cyclones, optionally in an area                                                                                                                                                                                                                                                                                                                                                                      |
| `get_fire_perimeters`         | `perimeters`     | Mapped WFIGS wildfire perimeters in an area, largest first, with when each was last mapped (WFIGS mapping time, else the record's last edit)                                                                                                                                                                                                                                                                                  |
| `get_terrain_height`          | `terrain`        | Ground, geoid and ellipsoid heights at up to 20 points                                                                                                                                                                                                                                                                                                                                                                        |
| `find_military_installations` | `installations`  | OpenStreetMap military sites in an area of at most 10° per side                                                                                                                                                                                                                                                                                                                                                               |
| `get_map_features`            | `features`       | Administrative areas, named places or monuments at a location (needs Overpass)                                                                                                                                                                                                                                                                                                                                                |
| `situation_brief`             | `weather`        | Weather, earthquakes, fires, aircraft, ships and cyclones for an area, by section                                                                                                                                                                                                                                                                                                                                             |
| `military_awareness`          | `military`       | Military and other aircraft, ships and military installations within 250 km of a point, by section                                                                                                                                                                                                                                                                                                                            |
| `show_in_gods_eye_view`       | `app`            | A view in God's Eye View: the live panel in clients with MCP Apps, and a link everywhere; takes another answer's view or an area or camera, layers, style, map, marks, something to follow, or street-level photos (Street View or Mapillary) at a place                                                                                                                                                                      |
| `panel_request`               | `app`            | Panel only: loads a path from the app's server for the God's Eye View panel                                                                                                                                                                                                                                                                                                                                                   |
