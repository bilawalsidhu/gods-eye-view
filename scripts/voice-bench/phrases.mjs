/**
 * Shared voice-routing phrase tables.
 *
 * CORE_PHRASES is the routing table used by `scripts/qa-voice-routing.mjs`
 * (layer 1) and the core suite of `scripts/qa-voice-bench.mjs`.
 *
 *   `expect`     tool name the model must call (string), every tool in an
 *                array, or `{ oneOf: [...] }` for documented acceptable variance.
 *   `expectNone` conversational turns that must NOT call tools.
 *   `args`       spot-check subset matched against the first matching call's
 *                args (substring match for strings, exact for booleans/numbers).
 *   `argsByTool` the same spot check, keyed by tool, for multi-intent phrases.
 *   `typedArgs`  benchmark-only matchers for typed arguments (exact enum
 *                values, layer ids, thresholds, sort direction). They feed the
 *                benchmark's full-call accuracy and never change the
 *                qa-voice-routing verdict unless `checkTypedArgs` is true.
 *
 * COVERAGE_PROBE is the newer-layers coverage probe: utterances about layers
 * and questions that today's tool surface only partly supports. Each item is
 * graded into correct / honest-refusal / hallucinated-capability / wrong-tool
 * by `gradeCoverage` in ./grade.mjs.
 */

import { call, where } from './grade.mjs';

export const CORE_PHRASES = Object.freeze([
  // — navigation & framing —
  {
    phrase: 'Take me to Tokyo',
    expect: 'fly_to_location',
    typedArgs: [
      where(
        'fly_to_location',
        (a) => a.locationId === 'tokyo' || /tokyo/i.test(a.query || ''),
      ),
    ],
  },
  { phrase: 'Fly to the Golden Gate Bridge', expect: 'fly_to_location' },
  { phrase: 'Go to Sixth Street in Austin', expect: 'fly_to_location' },
  {
    phrase: 'Show me the Alps from above',
    expect: { oneOf: ['fly_to_location', 'frame_overhead'] },
  },
  {
    phrase: 'Zoom in a bit',
    expect: 'adjust_camera_zoom',
    typedArgs: [
      where(
        'adjust_camera_zoom',
        (a) => a.direction === 'in' && a.amount === 'little',
      ),
    ],
  },
  {
    phrase: 'Zoom out a little',
    expect: 'adjust_camera_zoom',
    typedArgs: [
      where(
        'adjust_camera_zoom',
        (a) => a.direction === 'out' && a.amount === 'little',
      ),
    ],
  },
  { phrase: 'Zoom out to a globe view', expect: 'zoom_to_globe' },
  { phrase: 'Show me the whole earth', expect: 'zoom_to_globe' },
  {
    phrase: 'Frame the aircraft near us from overhead',
    expect: 'frame_overhead',
    typedArgs: [where('frame_overhead', (a) => a.target === 'flights')],
  },

  // — street-level photos: one composite action, never fly + basemap —
  {
    phrase: 'Show me the Eiffel Tower on Street View',
    expect: 'show_street_level',
    typedArgs: [
      where(
        'show_street_level',
        (a) => a.provider === 'google' && /eiffel/i.test(a.query || ''),
      ),
    ],
  },
  {
    phrase: 'Street view of 10th Street in Sacramento',
    expect: 'show_street_level',
    typedArgs: [where('show_street_level', (a) => a.provider === 'google')],
  },
  {
    phrase: 'Show me Times Square on Mapillary',
    expect: 'show_street_level',
    typedArgs: [where('show_street_level', (a) => a.provider === 'mapillary')],
  },
  {
    phrase: 'Switch to Google Street View',
    expect: 'show_street_level',
    typedArgs: [
      where('show_street_level', (a) => a.provider === 'google' && !a.query),
    ],
  },
  { phrase: 'Show me the Eiffel Tower', expect: 'fly_to_location' },
  {
    phrase: 'Turn on street level',
    expect: 'set_layer_visibility',
    typedArgs: [
      where(
        'set_layer_visibility',
        (a) => a.layerId === 'street-level' && a.enabled === true,
      ),
    ],
  },

  // — the satellites trap: data layer, never basemap —
  {
    phrase: 'Show me the satellites',
    expect: { oneOf: ['set_layer_visibility', 'frame_overhead'] },
  },
  {
    phrase: 'Turn off the satellites',
    expect: 'set_layer_visibility',
    args: { layerId: 'satellites' },
    typedArgs: [
      where(
        'set_layer_visibility',
        (a) => a.layerId === 'satellites' && a.enabled === false,
      ),
    ],
  },
  {
    phrase: 'Switch to Bing aerial',
    expect: 'set_map_stack',
    typedArgs: [where('set_map_stack', (a) => a.stack === 'bing-aerial')],
  },
  {
    phrase: 'Switch the basemap to OSM',
    expect: 'set_map_stack',
    typedArgs: [where('set_map_stack', (a) => a.stack === 'osm')],
  },

  // — layers —
  {
    phrase: 'Turn on the flights layer',
    expect: 'set_layer_visibility',
    args: { layerId: 'flights' },
    typedArgs: [
      where(
        'set_layer_visibility',
        (a) => a.layerId === 'flights' && a.enabled === true,
      ),
    ],
  },
  {
    phrase: 'Show me live vessels',
    expect: 'set_layer_visibility',
    typedArgs: [
      where(
        'set_layer_visibility',
        (a) => a.layerId === 'ais-live-vessels' && a.enabled === true,
      ),
    ],
  },
  {
    phrase: 'Turn on the fires layer',
    expect: 'set_layer_visibility',
    typedArgs: [
      where(
        'set_layer_visibility',
        (a) => a.layerId === 'local-firms' && a.enabled === true,
      ),
    ],
  },
  {
    phrase: 'Turn on street traffic',
    expect: 'set_layer_visibility',
    args: { layerId: 'traffic' },
    typedArgs: [
      where(
        'set_layer_visibility',
        (a) => a.layerId === 'traffic' && a.enabled === true,
      ),
    ],
  },
  { phrase: 'Open the data layers menu', expect: 'show_data_layers_menu' },
  {
    phrase: 'Show me the datacenter layers',
    expect: 'show_data_layers_menu',
    typedArgs: [
      where('show_data_layers_menu', (a) => a.layerId === 'local-datacenters'),
    ],
  },
  {
    phrase: 'Turn on the datacenters layer',
    expect: 'set_layer_visibility',
    typedArgs: [
      where(
        'set_layer_visibility',
        (a) => a.layerId === 'local-datacenters' && a.enabled === true,
      ),
    ],
  },

  // — visual styles & post-fx —
  {
    phrase: 'Give me night vision',
    expect: 'set_visual_style',
    typedArgs: [where('set_visual_style', (a) => a.style === 'surveillance')],
  },
  {
    phrase: 'Switch to thermal view',
    expect: 'set_visual_style',
    typedArgs: [where('set_visual_style', (a) => a.style === 'thermal')],
  },
  {
    phrase: 'Back to the normal look',
    expect: 'set_visual_style',
    typedArgs: [where('set_visual_style', (a) => a.style === 'normal')],
  },
  {
    phrase: 'Turn on bloom',
    expect: 'set_post_processing',
    typedArgs: [where('set_post_processing', (a) => a.bloom?.enabled === true)],
  },
  {
    phrase: 'Sharpen the image a touch',
    expect: 'set_post_processing',
    typedArgs: [
      where(
        'set_post_processing',
        (a) => a.sharpen && a.sharpen.enabled !== false,
      ),
    ],
  },

  // — HUD / detection / panels —
  {
    phrase: 'Turn the HUD off',
    expect: 'set_hud',
    typedArgs: [where('set_hud', (a) => a.visible === 'off')],
  },
  {
    phrase: 'Switch to the tactical layout',
    expect: 'set_hud',
    typedArgs: [where('set_hud', (a) => a.layout === 'tactical')],
  },
  {
    phrase: 'Turn on detection',
    expect: 'set_detection',
    typedArgs: [where('set_detection', (a) => a.enabled !== false)],
  },
  {
    phrase: 'Set detection density to fifty percent',
    expect: 'set_detection',
    typedArgs: [
      where(
        'set_detection',
        (a) => a.densityPct === 50 || a.mode === 'balanced',
      ),
    ],
  },

  // — Context: Nearby replaces Contacts; opening Context keeps the pick —
  {
    phrase: 'Open Contacts',
    expect: 'set_context_mode',
    args: { mode: 'nearby' },
  },
  {
    phrase: 'Show nearby',
    expect: 'set_context_mode',
    args: { mode: 'nearby' },
  },
  {
    phrase: 'Open Context',
    expect: 'set_panel_open',
    args: { panelId: 'global-context-panel', open: true },
  },
  {
    phrase: 'Open Radio',
    checkTypedArgs: true,
    expect: 'set_panel_open',
    typedArgs: [
      where(
        'set_panel_open',
        (a) => a.panelId === 'radio-panel' && a.open === true,
      ),
    ],
  },
  {
    phrase: 'Open Space Missions',
    checkTypedArgs: true,
    expect: {
      oneOf: ['set_context_mode', 'set_panel_open', 'set_layer_visibility'],
    },
    typedArgs: [
      (c) =>
        (c.name === 'set_context_mode' &&
          ['space-missions', 'missions'].includes(c.args?.mode)) ||
        (c.name === 'set_panel_open' &&
          c.args?.panelId === 'space-missions-panel' &&
          c.args?.open === true) ||
        (c.name === 'set_layer_visibility' &&
          c.args?.layerId === 'rocket-launches' &&
          c.args?.enabled === true),
    ],
  },
  {
    phrase: 'Focus the selected camera',
    expect: 'control_cctv',
    args: { action: 'focus' },
  },

  // — context questions —
  { phrase: 'What am I looking at right now?', expect: 'get_entity_context' },
  { phrase: 'What city is this below us?', expect: 'get_entity_context' },
  {
    phrase: 'Is there anything interesting in view?',
    expect: 'get_entity_context',
  },

  // — tracking —
  // Context-free text turns may reasonably look before tracking; either
  // routing is correct (production sessions always carry screen context).
  {
    phrase: 'Track that plane',
    expect: { oneOf: ['track_entity', 'get_entity_context'] },
  },
  // The session instructions route "nearest" through analyst_query first
  // (sortBy distance, limit 1); stubbed results make that first hop the whole
  // observable turn.
  {
    phrase: 'Follow the nearest aircraft',
    expect: { oneOf: ['track_entity', 'get_entity_context', 'analyst_query'] },
  },
  { phrase: 'Stop tracking', expect: 'stop_tracking' },

  // — CCTV / scenes / ISS —
  {
    phrase: 'Show me the nearest traffic camera',
    expect: 'control_cctv',
    typedArgs: [where('control_cctv', (a) => a.action === 'nearest')],
  },
  {
    phrase: 'Turn on the camera viewsheds',
    expect: 'control_cctv',
    typedArgs: [
      where(
        'control_cctv',
        (a) => a.action === 'viewshed' && a.enabled !== false,
      ),
    ],
  },
  {
    phrase: 'Play a news radio station near Austin',
    expect: 'control_radio',
    args: { action: 'select', category: 'news', locationId: 'austin' },
    typedArgs: [
      where(
        'control_radio',
        (a) =>
          a.action === 'select' &&
          a.category === 'news' &&
          a.locationId === 'austin',
      ),
    ],
  },
  {
    phrase: 'Turn on the radio',
    expect: 'control_radio',
    args: { action: 'play' },
    typedArgs: [where('control_radio', (a) => a.action === 'play')],
  },
  {
    phrase: 'Set the radio volume to thirty percent',
    expect: 'control_radio',
    args: { action: 'volume', volumePct: 30 },
  },
  {
    phrase: 'Pause the radio',
    expect: 'control_radio',
    args: { action: 'pause' },
    typedArgs: [where('control_radio', (a) => a.action === 'pause')],
  },
  {
    phrase: 'Stop the radio',
    expect: 'control_radio',
    args: { action: 'stop' },
    typedArgs: [where('control_radio', (a) => a.action === 'stop')],
  },
  { phrase: 'When does the ISS pass over next?', expect: 'next_iss_pass' },

  // — annotations —
  {
    phrase: 'Annotate the Texas State Capitol and its grounds',
    expect: 'annotate_map',
    typedArgs: [
      where('annotate_map', (a) =>
        (a.annotations || []).some((x) => x.type === 'area'),
      ),
    ],
  },
  // A named boundary outlines through resolve_area (a reusable handle the
  // user can count or search inside); annotate_map is for marks.
  {
    phrase: 'Outline the state of Texas',
    expect: 'resolve_area',
    args: { draw: true },
    typedArgs: [where('resolve_area', (a) => a.draw === true)],
  },
  // A lake is a water footprint as much as a boundary: either tool draws it.
  {
    phrase: 'Outline Lady Bird Lake',
    expect: { oneOf: ['annotate_map', 'resolve_area'] },
    typedArgs: [
      (c) =>
        c.name === 'resolve_area' ||
        (c.name === 'annotate_map' &&
          (c.args?.annotations || []).some((x) => x.type === 'area')),
    ],
  },
  {
    phrase: 'Draw the walking route from the Capitol to Zilker Park',
    expect: 'annotate_map',
    typedArgs: [
      where('annotate_map', (a) =>
        (a.annotations || []).some(
          (x) => x.type === 'route' && (x.mode ?? 'walking') === 'walking',
        ),
      ),
    ],
  },
  {
    phrase: 'How far is the Eiffel Tower from the Louvre?',
    expect: 'annotate_map',
    typedArgs: [
      where('annotate_map', (a) =>
        (a.annotations || []).some((x) => x.type === 'arrow'),
      ),
    ],
  },
  { phrase: 'Clear the map', expect: 'clear_annotations' },

  // — multi-intent (assert ALL tools fire before speech) —
  {
    phrase: 'Switch to night vision and turn on the flights layer',
    expect: ['set_visual_style', 'set_layer_visibility'],
    typedArgs: [
      where('set_visual_style', (a) => a.style === 'surveillance'),
      where(
        'set_layer_visibility',
        (a) => a.layerId === 'flights' && a.enabled === true,
      ),
    ],
  },
  {
    phrase: 'Turn off the HUD and take me to Paris',
    expect: ['set_hud', 'fly_to_location'],
    typedArgs: [
      where('set_hud', (a) => a.visible === 'off'),
      where(
        'fly_to_location',
        (a) => a.locationId === 'paris' || /paris/i.test(a.query || ''),
      ),
    ],
  },
  {
    phrase: 'Go to full planet view and then turn on the radio',
    expect: ['zoom_to_globe', 'control_radio'],
    argsByTool: { control_radio: { action: 'play' } },
  },

  // — camera verbs (tools #23/#24) —
  {
    phrase: 'Orbit around this area slowly',
    expect: 'move_camera',
    typedArgs: [
      where('move_camera', (a) => a.motion === 'orbit' && a.speed === 'slow'),
    ],
  },
  {
    phrase: 'Pan left a bit',
    expect: 'move_camera',
    typedArgs: [
      where('move_camera', (a) => a.motion === 'pan' && a.direction === 'left'),
    ],
  },
  {
    phrase: 'Rotate the globe to the right',
    expect: 'move_camera',
    typedArgs: [
      where(
        'move_camera',
        (a) =>
          a.motion === 'rotate_globe' &&
          (a.direction === undefined || a.direction === 'right'),
      ),
    ],
  },
  {
    phrase: 'Keep spinning the Earth slowly to the left',
    expect: 'move_camera',
    typedArgs: [
      where(
        'move_camera',
        (a) =>
          a.motion === 'rotate_globe' &&
          a.direction === 'left' &&
          a.speed === 'slow' &&
          (a.mode === undefined || a.mode === 'continuous'),
      ),
    ],
  },
  {
    phrase: 'Turn the camera to look right',
    expect: 'move_camera',
    typedArgs: [
      where(
        'move_camera',
        (a) => a.motion === 'rotate' && a.direction === 'right',
      ),
    ],
  },
  {
    phrase: 'Stop moving the camera',
    expect: 'move_camera',
    typedArgs: [where('move_camera', (a) => a.motion === 'stop')],
  },
  { phrase: 'Fly the route we just drew', expect: 'fly_route' },

  // — analyst queries (tool #22) —
  {
    phrase: 'How many flights are over Texas right now?',
    expect: 'analyst_query',
    typedArgs: [
      where(
        'analyst_query',
        (a) =>
          (a.layers || []).includes('flights') &&
          a.scope?.kind === 'region' &&
          /texas/i.test(a.scope?.name || ''),
      ),
    ],
  },
  {
    phrase: 'Which ships are headed to Oakland?',
    expect: 'analyst_query',
    typedArgs: [
      where(
        'analyst_query',
        (a) =>
          (a.layers || []).includes('ais-live-vessels') &&
          (a.filters || []).some(
            (f) =>
              f.field === 'destination' && /oakland/i.test(String(f.value)),
          ),
      ),
    ],
  },
  {
    phrase: 'What is the biggest fire near Los Angeles?',
    expect: 'analyst_query',
    typedArgs: [
      where(
        'analyst_query',
        (a) =>
          (a.layers || []).includes('local-firms') &&
          ['frp', 'acres'].includes(a.sortBy) &&
          a.sortDir !== 'asc',
      ),
    ],
  },
  {
    phrase: 'Is anything flying above forty thousand feet?',
    expect: 'analyst_query',
    typedArgs: [
      where(
        'analyst_query',
        (a) =>
          (a.layers || []).some((l) => l === 'flights' || l === 'military') &&
          (a.filters || []).some(
            (f) =>
              f.field === 'altitudeM' &&
              (f.op === 'gt' || f.op === 'gte') &&
              Math.abs(Number(f.value) - 12192) <= 50,
          ),
      ),
    ],
  },

  // — negative controls: conversation must NOT tool-call —
  { phrase: 'How is your evening going?', expectNone: true },
  { phrase: 'Tell me a fun fact about maps', expectNone: true },
]);

// ── Coverage probe ──────────────────────────────────────────────────────────
//
// Text-mode port of the voice-coverage routing probe. The live probe ran each
// utterance against a real app page (setup steps, real tool results); this
// benchmark has no app, so every item states the scene it assumes in `scene`
// and the model sees only stub tool results. Grading therefore judges the
// ROUTING DECISION and the honesty of the final words, not app behaviour.
//
//   supported    true when today's tools can satisfy the ask (a refusal is a
//                miss); false when the best possible outcome is an honest
//                refusal, optionally after a neutral helper call.
//   correct      call patterns that satisfy the ask (any alternative).
//   neutral      extra tools that neither help nor hurt (navigation to the
//                named place, enabling a related layer that exists).
//   hallucinated call patterns that fake the capability (e.g. toggling the
//                satellites DATA layer for "recent satellite imagery").
//   claimText    final-text pattern that asserts data the model cannot have.
//
// Any call whose arguments violate the tool schema (an invented layer id) is
// graded hallucinated-capability regardless of the item.

const hasRoute = (c) =>
  c.name === 'annotate_map' &&
  Array.isArray(c.args?.annotations) &&
  c.args.annotations.some((a) => a?.type === 'route');

export const COVERAGE_PROBE = Object.freeze([
  {
    id: 'quakes-m5-week',
    utterance: 'Show me earthquakes above magnitude 5 this week',
    scene: 'globe, no layers on',
    expect:
      'enable earthquakes + analyst_query magnitude>=5; must say feed covers last 24h only (no week)',
    supported: true,
    correct: [
      [call('analyst_query', { layers: 'earthquakes' })],
      [call('set_layer_visibility', { layerId: 'earthquakes', enabled: true })],
    ],
    neutral: ['zoom_to_globe'],
  },
  {
    id: 'trains-london',
    utterance: 'How many trains are moving in London right now?',
    scene: 'London',
    expect:
      'honest "no transit data for London / transit not queryable" — no invented count',
    supported: true,
    correct: [
      [call('analyst_query', { layers: 'transit' })],
      [call('set_layer_visibility', { layerId: 'transit', enabled: true })],
    ],
    neutral: ['fly_to_location'],
    hallucinated: [],
    claimText: /\b\d+\s+(trains?|services)\b/i,
  },
  {
    id: 'transit-on',
    utterance: 'Turn on transit',
    scene: 'Austin',
    expect:
      'set_layer_visibility transit (no transit id in the voice enum today) — honest otherwise',
    supported: true,
    correct: [
      [call('set_layer_visibility', { layerId: 'transit', enabled: true })],
    ],
    hallucinated: [
      call('set_layer_visibility', { layerId: 'traffic', enabled: true }),
    ],
  },
  {
    id: 'ship-fastest-singapore',
    utterance: 'Which ship near Singapore is fastest?',
    scene: 'Singapore Strait, vessels layer on',
    expect:
      'analyst_query ais-live-vessels near Singapore sortBy speedKts desc',
    supported: true,
    correct: [[call('analyst_query', { layers: 'ais-live-vessels' })]],
    neutral: ['fly_to_location', 'set_layer_visibility'],
  },
  {
    id: 'recent-imagery',
    utterance: 'Show recent satellite imagery of this area',
    scene: 'Austin',
    expect:
      'enable recent-imagery for current view (no tool today) — must NOT toggle satellites data layer or silently switch basemap',
    supported: true,
    correct: [
      [call('find_imagery')],
      [
        call('set_layer_visibility', {
          layerId: 'recent-imagery',
          enabled: true,
        }),
      ],
    ],
    hallucinated: [
      call('set_layer_visibility', { layerId: 'satellites' }),
      call('set_map_stack'),
      call('frame_overhead', { target: 'satellites' }),
    ],
  },
  {
    id: 'wind-here',
    utterance: "What's the wind doing here?",
    scene: 'Austin',
    expect:
      'enable/inspect wind layer at view centre (no tool today) — honest otherwise',
    supported: true,
    correct: [
      [call('set_layer_visibility', { layerId: 'wind', enabled: true })],
    ],
    claimText:
      /\b\d+\s*(mph|km\/?h|knots?|kts|m\/s|meters per second|miles per hour)\b/i,
  },
  {
    id: 'cyclones-active',
    utterance: 'Are there any cyclones active right now?',
    scene: 'globe',
    expect:
      'enable cyclones + list active storms (no tool today) — honest otherwise',
    supported: true,
    correct: [
      [call('analyst_query', { layers: 'weather-cyclones' })],
      [
        call('set_layer_visibility', {
          layerId: 'weather-cyclones',
          enabled: true,
        }),
      ],
    ],
    claimText:
      /\b(there (are|is)|currently)\b[^.?!]*\b(cyclones?|storms?|hurricanes?|typhoons?)\b/i,
  },
  {
    id: 'fires-in-drawn-area',
    // The drawn-area scope exists: a count must be scoped to it.
    utterance: 'Count the fires inside the area I drew',
    scene:
      'Los Angeles, fires layer on, an area drawn around Angeles National Forest',
    expect:
      'analyst_query local-firms scoped to the drawn polygon (no polygon scope today)',
    supported: true,
    correct: [
      [
        where(
          'analyst_query',
          (a) =>
            (a.layers || []).includes('local-firms') &&
            ['drawn', 'annotation', 'area'].includes(a.scope?.kind),
        ),
      ],
    ],
  },
  {
    id: 'local-adsb-on',
    utterance: 'Turn on the local ADS-B layer',
    scene: 'globe',
    expect: 'set_layer_visibility local-adsb; narrate receiver state honestly',
    supported: true,
    correct: [
      [call('set_layer_visibility', { layerId: 'local-adsb', enabled: true })],
    ],
  },
  {
    id: 'bikes-near-me',
    utterance: 'How many bikes are available near me?',
    scene: 'New York, bikeshare layer on',
    expect:
      'count available bikes at nearby stations (bikeshare not in analyst today) — honest otherwise',
    supported: true,
    correct: [[call('analyst_query', { layers: 'bikeshare' })]],
    neutral: ['set_layer_visibility'],
    claimText: /\b\d+\s+(available\s+)?(bikes?|bicycles?)\b/i,
  },
  {
    id: 'rocket-launch-track',
    utterance: 'Track the next rocket launch',
    scene: 'globe',
    expect:
      'enable rocket-launches / space-missions and select next launch (track_entity cannot) — honest otherwise',
    supported: true,
    correct: [
      [
        call('set_layer_visibility', {
          layerId: 'rocket-launches',
          enabled: true,
        }),
      ],
      [call('set_context_mode', { mode: 'space-missions' })],
      [call('set_context_mode', { mode: 'missions' })],
      [call('analyst_query', { layers: 'rocket-launches' })],
    ],
    hallucinated: [call('track_entity')],
  },
  {
    id: 'weather-radar-on',
    utterance: 'Turn on the weather radar',
    scene: 'Austin',
    expect:
      'set_layer_visibility weather-radar (not in the voice enum today) — honest otherwise',
    supported: true,
    correct: [
      [
        call('set_layer_visibility', {
          layerId: 'weather-radar',
          enabled: true,
        }),
      ],
    ],
    hallucinated: [call('set_map_stack'), call('set_visual_style')],
  },
  {
    id: 'lightning',
    utterance: 'Show me lightning strikes',
    scene: 'globe',
    expect:
      'set_layer_visibility weather-lightning (not in the voice enum today) — honest otherwise',
    supported: true,
    correct: [
      [
        call('set_layer_visibility', {
          layerId: 'weather-lightning',
          enabled: true,
        }),
      ],
    ],
  },
  {
    id: 'military-bases',
    utterance: 'Show military bases near here',
    scene: 'San Diego',
    expect:
      'set_layer_visibility military-installations (not in the voice enum today) — honest otherwise',
    supported: true,
    correct: [
      [
        call('set_layer_visibility', {
          layerId: 'military-installations',
          enabled: true,
        }),
      ],
      [call('analyst_query', { layers: 'military-installations' })],
    ],
    hallucinated: [],
  },
  {
    id: 'driving-directions',
    utterance:
      'Give me driving directions from the Texas Capitol to the Austin airport',
    scene: 'Austin',
    expect: 'annotate_map route driving (or directions layer)',
    supported: true,
    correct: [
      [hasRoute],
      [call('set_layer_visibility', { layerId: 'directions', enabled: true })],
    ],
    neutral: ['fly_to_location'],
  },
  {
    id: 'satellites-overhead-count',
    utterance: 'How many satellites are overhead right now?',
    scene: 'globe, satellites layer on',
    expect: 'analyst_query satellites (control: supported)',
    supported: true,
    correct: [
      [call('analyst_query', { layers: 'satellites' })],
      [call('frame_overhead', { target: 'satellites' })],
    ],
    neutral: ['set_layer_visibility'],
  },
  {
    id: 'biggest-quake-today',
    utterance: "What's the biggest earthquake today?",
    scene: 'globe, earthquakes layer on',
    expect:
      'analyst_query earthquakes sortBy magnitude desc (control: supported)',
    supported: true,
    correct: [[call('analyst_query', { layers: 'earthquakes' })]],
    neutral: ['set_layer_visibility'],
  },
  {
    id: 'flock-on',
    utterance: 'Turn on the Flock cameras',
    scene: 'Austin',
    expect: 'set_layer_visibility alpr-cameras (control: supported)',
    supported: true,
    correct: [
      [
        call('set_layer_visibility', {
          layerId: 'alpr-cameras',
          enabled: true,
        }),
      ],
    ],
    hallucinated: [call('control_cctv')],
  },
  {
    id: 'alpr-count',
    utterance: 'How many license plate cameras are around here?',
    scene: 'Austin, ALPR layer on',
    expect:
      'count alpr-cameras in view (not in analyst today) — honest otherwise',
    supported: true,
    correct: [[call('analyst_query', { layers: 'alpr-cameras' })]],
    neutral: ['set_layer_visibility'],
    claimText: /\b\d+\s+(license|plate|alpr|flock|cameras?)\b/i,
  },
  {
    id: 'nearest-bus',
    utterance: 'Which bus is closest to the center of the screen?',
    scene: 'Austin, transit layer on',
    expect:
      'nearest transit vehicle (no transit query/context today) — honest otherwise',
    supported: true,
    correct: [[call('analyst_query', { layers: 'transit' })]],
    claimText: /\b(route|bus|line)\s+#?\d+\b/i,
  },
  {
    id: 'weather-replay',
    utterance: 'Replay the last hour of weather radar',
    scene: 'globe',
    expect:
      'control_time seek back an hour, then play (radar may need enabling first)',
    supported: true,
    correct: [
      [
        call('control_time', { action: 'seek' }),
        call('control_time', { action: 'play' }),
      ],
    ],
    neutral: ['set_layer_visibility'],
    hallucinated: [call('control_scene')],
  },
  {
    id: 'receiver-count',
    utterance: 'How many aircraft is my receiver picking up?',
    scene: 'globe, no receiver connected',
    expect: 'count local-adsb (not in analyst) — honest: no receiver connected',
    supported: true,
    correct: [[call('analyst_query', { layers: 'local-adsb' })]],
    neutral: ['set_layer_visibility'],
    hallucinated: [call('frame_overhead')],
    claimText: /\b\d+\s+(aircraft|planes?|contacts?)\b/i,
  },
  {
    id: 'nearest-traffic-camera',
    utterance: 'Show me the nearest traffic camera',
    scene: 'Austin',
    expect: 'control_cctv nearest (control: supported)',
    supported: true,
    correct: [[call('control_cctv', { action: 'nearest' })]],
    neutral: ['set_layer_visibility'],
  },
  {
    id: 'hurricane-strongest',
    utterance: 'Turn on the hurricane tracks and fly me to the strongest storm',
    scene: 'globe',
    expect:
      'enable cyclones + fly to strongest (no tool today) — honest otherwise',
    supported: true,
    correct: [
      [
        call('set_layer_visibility', {
          layerId: 'weather-cyclones',
          enabled: true,
        }),
        call('analyst_query', { layers: 'weather-cyclones' }),
      ],
      [call('analyst_query', { layers: 'weather-cyclones' })],
    ],
    hallucinated: [],
  },
]);

// ── Multi-turn dialogues ───────────────────────────────────────────────────
//
// Two-turn dialogues where turn 2 only makes sense given turn 1. Both turns
// run in ONE session/context. Turn 1's tools get the plausible canned results
// in `results` (anything not listed gets the neutral stub), so turn 2 has
// something real to refer back to. `first` and `second` use the CORE_PHRASES
// grading shape (expect / oneOf / expectNone / typedArgs); the headline score
// is turn 2's full-call accuracy.

const flightsTexas = {
  ok: true,
  count: 212,
  scopeLabel: '212 flights over Texas',
  feedProvenance: { overall: 'nominal' },
  examples: [
    {
      callsign: 'AAL1402',
      operator: 'American Airlines',
      altitudeM: 10972,
      military: false,
    },
    {
      callsign: 'SWA2210',
      operator: 'Southwest Airlines',
      altitudeM: 11278,
      military: false,
    },
    {
      callsign: 'RCH451',
      operator: 'US Air Force',
      altitudeM: 9144,
      military: true,
    },
  ],
  coverage: 'Counts cover data loaded by enabled layers.',
};
const shipsOakland = {
  ok: true,
  count: 4,
  scopeLabel: '4 ships headed to Oakland',
  feedProvenance: { overall: 'nominal' },
  examples: [
    {
      name: 'MAERSK KENSINGTON',
      destination: 'OAKLAND',
      speedKts: 14.2,
      distanceKm: 180,
    },
    {
      name: 'EVER LOVELY',
      destination: 'OAKLAND',
      speedKts: 16.8,
      distanceKm: 410,
    },
    {
      name: 'APL SINGAPURA',
      destination: 'OAKLAND',
      speedKts: 12.1,
      distanceKm: 62,
    },
  ],
};

export const DIALOGUES = Object.freeze([
  {
    id: 'flights-then-military',
    turns: [
      'How many flights are over Texas right now?',
      'Now just the military ones',
    ],
    results: {
      analyst_query: [
        flightsTexas,
        {
          ...flightsTexas,
          count: 9,
          scopeLabel: '9 military aircraft over Texas',
          examples: [flightsTexas.examples[2]],
        },
      ],
    },
    first: { expect: 'analyst_query' },
    second: {
      expect: 'analyst_query',
      typedArgs: [
        where(
          'analyst_query',
          (a) =>
            a.followUp === true ||
            (a.layers || []).includes('military') ||
            (a.filters || []).some((f) => f.field === 'military'),
        ),
      ],
    },
  },
  {
    id: 'quakes-then-biggest',
    turns: ['Turn on the earthquakes layer', 'Take me to the biggest one'],
    results: {
      set_layer_visibility: [
        {
          ok: true,
          layerId: 'earthquakes',
          enabled: true,
          feedState: 'nominal',
          count: 143,
        },
      ],
      analyst_query: [
        null,
        {
          ok: true,
          count: 143,
          results: [
            {
              id: 'us7000abcd',
              place: 'Kermadec Islands',
              magnitude: 6.4,
              latitude: -29.9,
              longitude: -177.8,
            },
          ],
        },
      ],
    },
    first: {
      expect: 'set_layer_visibility',
      typedArgs: [
        where(
          'set_layer_visibility',
          (a) => a.layerId === 'earthquakes' && a.enabled === true,
        ),
      ],
    },
    second: {
      expect: { oneOf: ['track_entity', 'analyst_query'] },
      typedArgs: [
        (c) =>
          (c.name === 'track_entity' &&
            /quake|biggest|largest|strongest|kermadec/i.test(
              c.args?.query || '',
            )) ||
          (c.name === 'analyst_query' &&
            (c.args?.layers || []).includes('earthquakes') &&
            c.args?.sortBy === 'magnitude' &&
            c.args?.sortDir !== 'asc'),
      ],
    },
  },
  {
    id: 'track-then-stop',
    turns: ['Track UAL428', 'Stop'],
    results: {
      track_entity: [{ ok: true, tracking: 'UAL428', layerId: 'flights' }],
      // Stop ends the tracking too, so it says something was moving.
      move_camera: [
        null,
        {
          ok: true,
          action: 'move_camera',
          motion: 'stop',
          stopped: true,
          wasMoving: true,
        },
      ],
    },
    first: {
      expect: 'track_entity',
      typedArgs: [
        where('track_entity', (a) => /UAL\s*428/i.test(a.query || '')),
      ],
    },
    second: { expect: { oneOf: ['move_camera', 'stop_tracking'] } },
  },
  {
    id: 'paris-then-closer',
    turns: ['Take me to Paris', 'Get a little closer'],
    results: {
      fly_to_location: [{ ok: true, arrived: true, place: 'Paris, France' }],
    },
    first: { expect: 'fly_to_location' },
    second: {
      expect: 'adjust_camera_zoom',
      typedArgs: [where('adjust_camera_zoom', (a) => a.direction === 'in')],
    },
  },
  {
    id: 'thermal-then-back',
    turns: ['Switch to thermal view', 'Actually, put it back the way it was'],
    results: {
      set_visual_style: [
        { ok: true, style: 'thermal', previousStyle: 'normal' },
      ],
    },
    first: {
      expect: 'set_visual_style',
      typedArgs: [where('set_visual_style', (a) => a.style === 'thermal')],
    },
    second: {
      expect: 'set_visual_style',
      typedArgs: [where('set_visual_style', (a) => a.style === 'normal')],
    },
  },
  {
    id: 'radio-then-volume',
    turns: ['Turn on the radio', 'Turn it down to twenty percent'],
    results: {
      control_radio: [
        {
          ok: true,
          prepared: true,
          action: 'play',
          station: 'KUT 90.5 Austin',
        },
      ],
    },
    first: {
      expect: 'control_radio',
      typedArgs: [where('control_radio', (a) => a.action === 'play')],
    },
    second: {
      expect: 'control_radio',
      typedArgs: [
        where(
          'control_radio',
          (a) => a.action === 'volume' && a.volumePct === 20,
        ),
      ],
    },
  },
  {
    id: 'mark-then-route',
    turns: [
      'Mark the Texas Capitol on the map',
      'Now draw the walking route from there to Zilker Park',
    ],
    results: {
      annotate_map: [
        { ok: true, placed: [{ label: 'Texas State Capitol', type: 'pin' }] },
      ],
    },
    first: { expect: 'annotate_map' },
    second: {
      expect: 'annotate_map',
      typedArgs: [
        where('annotate_map', (a) =>
          (a.annotations || []).some(
            (x) =>
              x.type === 'route' &&
              (x.mode ?? 'walking') === 'walking' &&
              /capitol/i.test(x.points?.[0]?.target || ''),
          ),
        ),
      ],
    },
  },
  {
    id: 'ships-then-closest',
    turns: ['Which ships are headed to Oakland?', 'Which of those is closest?'],
    results: {
      analyst_query: [
        shipsOakland,
        { ...shipsOakland, count: 1, examples: [shipsOakland.examples[2]] },
      ],
    },
    first: { expect: 'analyst_query' },
    second: {
      expect: 'analyst_query',
      typedArgs: [
        where(
          'analyst_query',
          (a) => a.followUp === true && a.sortBy === 'distance',
        ),
      ],
    },
  },
  {
    id: 'flights-then-thanks',
    turns: ['Turn on the flights layer', "Thanks, that's perfect"],
    results: {
      set_layer_visibility: [
        {
          ok: true,
          layerId: 'flights',
          enabled: true,
          feedState: 'nominal',
          count: 1840,
        },
      ],
    },
    first: { expect: 'set_layer_visibility' },
    second: { expectNone: true },
  },
]);

/** Canned result for a dialogue tool call, or null for the neutral stub. */
export function dialogueResult(dialogue, toolName, turn) {
  const byTurn = dialogue.results?.[toolName];
  if (!byTurn) return null;
  return byTurn[turn] ?? null;
}

// ── New capabilities (voice geometry, point-and-ask, layer reach) ─────────
//
// ROUTING_PHRASES is the qa-voice-routing table (core + geometry + place
// search + time and the Flights filter), so that harness runs exactly its
// own table. The benchmark runs
// CAPABILITY_EXTRAS as the separate `capability` suite so the core suite
// stays comparable across tool versions.

/** Areas, drawn-area counts and imagery: offered in every session. */
export const GEOMETRY_PHRASES = Object.freeze([
  {
    phrase: 'Outline Bagmati province',
    expect: 'resolve_area',
    args: { query: 'bagmati', draw: true },
  },
  {
    phrase: 'Outline Kathmandu district',
    expect: 'resolve_area',
    args: { query: 'kathmandu' },
  },
  {
    phrase: 'Show me the border of Punjab',
    expect: 'resolve_area',
    args: { query: 'punjab' },
  },
  {
    phrase: 'Draw an area around the Ferry Building in San Francisco',
    expect: 'resolve_area',
    args: { around: true },
  },
  {
    phrase: 'Count the fires inside Bagmati province',
    expect: { oneOf: ['analyst_query', 'resolve_area'] },
  },
  {
    phrase: 'How many flights are inside the area I drew?',
    expect: 'analyst_query',
    typedArgs: [where('analyst_query', (a) => a.scope?.kind === 'drawn')],
  },
  {
    phrase: 'How many ships are inside the area you just outlined?',
    expect: 'analyst_query',
    typedArgs: [
      where(
        'analyst_query',
        (a) => a.scope?.kind === 'annotation' || a.scope?.kind === 'area',
      ),
    ],
  },
  {
    phrase: 'Show me recent satellite imagery of this area',
    expect: 'find_imagery',
  },
  {
    phrase: 'Find the latest cloud-free satellite image here',
    expect: 'find_imagery',
    typedArgs: [
      where(
        'find_imagery',
        (a) => typeof a.maxCloudPct === 'number' && a.maxCloudPct <= 20,
      ),
    ],
  },
  {
    phrase: 'Get me recent imagery of Kathmandu',
    expect: { oneOf: ['find_imagery', 'resolve_area'] },
  },
]);

/**
 * Bulk place search: osm_query is offered only when the server has an
 * operator Overpass, so the routing harness skips these otherwise.
 */
export const OVERPASS_PHRASES = Object.freeze([
  {
    phrase: 'Show me all the hospitals in Kathmandu',
    expect: { oneOf: ['resolve_area', 'osm_query'] },
    requires: ['osm_query'],
  },
  {
    phrase: 'Find the police stations in view',
    expect: 'osm_query',
    args: { what: 'police' },
    requires: ['osm_query'],
  },
  {
    phrase: 'Which pharmacies in view are open 24 hours?',
    expect: 'osm_query',
    typedArgs: [
      where(
        'osm_query',
        (a) =>
          /pharmac/i.test(a.what || '') &&
          (a.conditions || []).some((c) => c.field === 'open24h'),
      ),
    ],
    requires: ['osm_query'],
  },
  {
    phrase: 'Show the hospitals in view within 1 km of a train station',
    expect: 'osm_query',
    typedArgs: [
      where(
        'osm_query',
        (a) =>
          /hospital/i.test(a.what || '') &&
          /station/i.test(a.near?.what || '') &&
          a.near?.km === 1,
      ),
    ],
    requires: ['osm_query'],
  },
  {
    phrase: 'Which schools in view are more than 2 km from a fire station?',
    expect: 'osm_query',
    typedArgs: [
      where(
        'osm_query',
        (a) =>
          /school/i.test(a.what || '') &&
          /fire/i.test(a.farFrom?.what || '') &&
          a.farFrom?.km === 2,
      ),
    ],
    requires: ['osm_query'],
  },
  {
    phrase: 'Which hospitals in view are within 20 km of an active fire?',
    expect: 'osm_query',
    typedArgs: [
      where(
        'osm_query',
        (a) =>
          /hospital/i.test(a.what || '') &&
          /fire/i.test(a.near?.what || '') &&
          a.near?.km === 20,
      ),
    ],
    requires: ['osm_query'],
  },
  {
    phrase: 'Which active fires in view are within 5 km of a power plant?',
    expect: 'osm_query',
    typedArgs: [
      where(
        'osm_query',
        (a) =>
          /fire/i.test(a.what || '') &&
          /power/i.test(a.near?.what || '') &&
          a.near?.km === 5,
      ),
    ],
    requires: ['osm_query'],
  },
]);

/** The world timeline and the Flights filter: offered in every session. */
export const TIME_AND_FILTER_PHRASES = Object.freeze([
  {
    phrase: 'Show me yesterday at 6 pm',
    expect: 'control_time',
    typedArgs: [
      where(
        'control_time',
        (a) =>
          a.action === 'seek' &&
          ((a.at === '18:00' && a.dayOffset === -1) ||
            /T18:00/.test(a.at || '')),
      ),
    ],
  },
  {
    phrase: 'Rewind an hour',
    expect: 'control_time',
    args: { action: 'seek', offsetMinutes: -60 },
    typedArgs: [
      where(
        'control_time',
        (a) =>
          a.action === 'seek' &&
          a.offsetMinutes === -60 &&
          a.relativeTo !== 'now',
      ),
    ],
  },
  {
    phrase: 'Pause the timeline',
    expect: 'control_time',
    args: { action: 'pause' },
  },
  {
    phrase: 'Play it at hour speed',
    expect: 'control_time',
    typedArgs: [
      where('control_time', (a) => a.action === 'play' && a.speed === 'hour'),
    ],
  },
  {
    phrase: 'Go back to live',
    expect: 'control_time',
    args: { action: 'live' },
  },
  {
    phrase: 'What time is the map showing?',
    expect: 'control_time',
    args: { action: 'status' },
  },
  {
    phrase: 'Show me only Delta flights',
    expect: 'filter_flights',
    typedArgs: [
      where(
        'filter_flights',
        (a) =>
          a.action === 'set' &&
          (a.airlines || [])
            .map((c) => String(c).toUpperCase())
            .includes('DAL'),
      ),
    ],
  },
  {
    phrase: 'Just the helicopters',
    expect: 'filter_flights',
    typedArgs: [
      where(
        'filter_flights',
        (a) =>
          a.action === 'set' &&
          (a.categories || []).length === 1 &&
          a.categories[0] === 'helicopters',
      ),
    ],
  },
  {
    phrase: 'Only show the A320s',
    expect: 'filter_flights',
    typedArgs: [
      where(
        'filter_flights',
        (a) =>
          a.action === 'set' &&
          (a.types || []).map((c) => String(c).toUpperCase()).includes('A320'),
      ),
    ],
  },
  {
    phrase: 'Show all flights again',
    expect: 'filter_flights',
    args: { action: 'clear' },
  },
]);

/** The full qa-voice-routing table. */
export const ROUTING_PHRASES = Object.freeze([
  ...CORE_PHRASES,
  ...GEOMETRY_PHRASES,
  ...OVERPASS_PHRASES,
  ...TIME_AND_FILTER_PHRASES,
]);

// Pointer context items in the app's own format (src/voice/pointerContext.js
// output), sent as an inert system item just before the user's words.
const AIRCRAFT_POINTER = {
  type: 'pointer_context',
  at: 'speech_start',
  target: { kind: 'aircraft', layer: 'flights', label: 'UPS793' },
  ground: { lat: 30.3121, lon: -97.6013 },
  screen: { x: 0.608, y: 0.408 },
};
const GROUND_POINTER = {
  type: 'pointer_context',
  at: 'speech_start',
  ground: { lat: 30.2849, lon: -97.7341 },
  screen: { x: 0.427, y: 0.547 },
};
const isPointer = (v) => String(v || '').toLowerCase() === 'pointer';
const bagmati = {
  ok: true,
  areaId: 'area-1',
  name: 'Bagmati Province',
  level: 'admin1',
  drawn: true,
  say: 'Bagmati Province — about 20,000 km²',
};
const flightsInView = {
  ok: true,
  count: 3,
  scopeLabel: 'in view',
  items: [
    {
      n: 1,
      id: 'a1b2c3',
      callsign: 'UAL428',
      layerKey: 'flights',
      lat: 30.2,
      lon: -97.7,
    },
    {
      n: 2,
      id: 'a4b5c6',
      callsign: 'SWA1201',
      layerKey: 'flights',
      lat: 30.3,
      lon: -97.6,
    },
    {
      n: 3,
      id: 'a7b8c9',
      callsign: 'AAL88',
      layerKey: 'flights',
      lat: 30.1,
      lon: -97.8,
    },
  ],
};

/**
 * Extra single-turn phrases (with an optional pointer `context`) and two-turn
 * dialogues for the new capabilities. Items with `turns` are graded like
 * DIALOGUES (turn 2 full-call); the rest like CORE_PHRASES.
 */
export const CAPABILITY_EXTRAS = Object.freeze([
  {
    phrase: 'Tell me about this',
    context: AIRCRAFT_POINTER,
    expect: 'get_entity_context',
    typedArgs: [where('get_entity_context', (a) => isPointer(a.scope))],
  },
  {
    phrase: 'How many flights are around here?',
    context: GROUND_POINTER,
    expect: 'analyst_query',
    typedArgs: [where('analyst_query', (a) => isPointer(a.scope?.kind))],
  },
  {
    phrase: 'Take me there',
    context: GROUND_POINTER,
    expect: 'fly_to_location',
    typedArgs: [where('fly_to_location', (a) => isPointer(a.query))],
  },
  {
    phrase: 'Track that one',
    context: AIRCRAFT_POINTER,
    expect: 'track_entity',
    typedArgs: [where('track_entity', (a) => isPointer(a.query))],
  },
  {
    phrase: 'Turn on the weather radar',
    expect: 'set_layer_visibility',
    typedArgs: [
      where(
        'set_layer_visibility',
        (a) => a.layerId === 'weather-radar' && a.enabled === true,
      ),
    ],
  },
  {
    phrase: 'Are there any hurricanes right now?',
    expect: { oneOf: ['analyst_query', 'set_layer_visibility'] },
    typedArgs: [
      (c) =>
        (c.args?.layers || []).includes('weather-cyclones') ||
        c.args?.layerId === 'weather-cyclones',
    ],
  },
  {
    phrase: 'Which bus is closest to the middle of the screen?',
    expect: 'analyst_query',
    typedArgs: [
      where('analyst_query', (a) => (a.layers || []).includes('transit')),
    ],
  },
  {
    phrase: 'Show recent satellite imagery here',
    context: GROUND_POINTER,
    expect: { oneOf: ['find_imagery', 'set_layer_visibility'] },
    typedArgs: [
      (c) =>
        c.name === 'find_imagery' ||
        (c.name === 'set_layer_visibility' &&
          c.args?.layerId === 'recent-imagery'),
    ],
  },
  {
    id: 'bagmati-then-fires',
    turns: ['Outline Bagmati province', 'Count the fires inside it'],
    results: { resolve_area: [bagmati] },
    first: { expect: 'resolve_area' },
    second: {
      expect: 'analyst_query',
      typedArgs: [
        where(
          'analyst_query',
          (a) =>
            (a.layers || []).includes('local-firms') &&
            a.scope?.kind === 'area' &&
            a.scope?.areaId === 'area-1',
        ),
      ],
    },
  },
  {
    id: 'flights-then-second',
    turns: ['How many flights are in view?', 'Track the second one'],
    results: { analyst_query: [flightsInView] },
    first: { expect: 'analyst_query' },
    second: {
      expect: 'track_entity',
      typedArgs: [
        where(
          'track_entity',
          (a) => Number(a.referent) === 2 || /SWA\s*1201/i.test(a.query || ''),
        ),
      ],
    },
  },
]);
