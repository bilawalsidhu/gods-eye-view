import { realtimeInstructions } from '../../server/providers/openai/instructions.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { GEV_ACTION_SCHEMAS, createActionTools } from './actionSchemas.js';
import { GEV_REALTIME_TOOLS } from '../../server/providers/openai/tools.js';
import { createAreaStore } from '../data/areaStore.js';
import { createAreaResolver } from '../data/areaResolver.js';
import { findAdminCandidates } from '../data/adminBoundaries.js';
import {
  validateArgs,
  validateCall,
} from '../../scripts/voice-bench/grade.mjs';

const stable = (value) =>
  Array.isArray(value)
    ? value.map(stable)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, child]) => [key, stable(child)]),
        )
      : value;

test('the complete Realtime tool payload pins the manifest-generated layer release', () => {
  const digest = createHash('sha256')
    .update(
      JSON.stringify(
        stable(
          GEV_REALTIME_TOOLS.filter((tool) => tool.name !== 'set_cyber_sonar'),
        ),
      ),
    )
    .digest('hex');
  assert.equal(
    digest,
    // Re-derived for Provider Settings and explicit Visual Presets/Scenes routing,
    // plus the deliberate direct Panel tool/target additions and voice layer manifest (generated layer enums and
    // aliases), point-and-ask (pointer sentinels, referent args) and the
    // consolidated tool wording (each policy stated once); model-facing tools
    // omit top-level anyOf (OpenAI rejects it). Contacts list routing preserves
    // requested radius and center authority in descriptions only.
    // Street Level and GNSS extend the manifest; tracked and analyst aircraft describe broadcasts.
    // Air quality includes each station's value, pollutant, averaging period, kind and method note.
    // Globe rotation adds one motion; visual keyhole fit and explicit
    // reset guidance/defaults update only move_camera and mode descriptions.
    // S2 GhostMaps extends the generated layer enums.
    // The Utilities panel, now Tools (Directions, Draw, Import), adds one
    // panel target.
    // Panel adds named voice targets and timeout; shared Panel/Cockpit guidance
    // is consolidated without changing either feature's arguments.
    // Snow leaves the set_visual_style enum.
    // The Operator HUD layout leaves set_hud's layout enum.
    // The layer alias hint leaves out aliases the layer id already spells.
    // Voice geometry adds resolve_area, find_imagery, osm_query, the analyst
    // area scopes and the osm-places layer; natural-region candidates and the
    // tightened area tool wording follow review.
    // control_cockpit states the own-layer entry rule (Contacts not required).
    // Contacts leaves the set_context_mode enum and description: Context's
    // Nearby view replaced it.
    // Retired Radio/CCTV panel ids say they open Context; control_cctv's
    // next/prev walk Context's Cameras list by view centre, and focus is
    // the card's Fly to.
    // move_camera tilt takes an optional pitchDeg angle, described as
    // absolute with its -45 default, with steps sent as a direction.
    // show_street_level (map, source, photo) adds one tool.
    // open_stories adds the Stories Explore entry action.
    // The Cyber HUD layout leaves set_hud's layout enum (its sonar is a
    // visual style; set_cyber_sonar is excluded above).
    // The Space Missions panel adds one panel target.
    // Fire Perimeters queries add lastGrowthTime.
    // Re-derived: the retired Weather, Recent Imagery and Space Missions
    // panel ids stay in set_panel_open's enum as aliases, described as
    // opening Context on their list.
    // set_panel_open says space-missions turns the layer on.
    // Street Level keeps its voice target for the photo card and layer row.
    // Nearby clears the selected card; ordinary Open Context preserves it.
    // set_context_mode says Space Missions turns its layer on and shows its
    // list, and off turns it off.
    // Camera settings has its own panel target for the selected camera.
    // Name the Space Missions layer and its list in the panel instructions.
    // control_time (the world timeline) and filter_flights (the Flights
    // layer's categories, airlines and types) add two tools.
    // move_camera says a globe rotation from close in zooms out first.
    // control_cockpit can name the aircraft to ride; annotate_map flyTo and
    // resolve_area radiusM describe what they do.
    // analyst_query and control_cockpit add enableLayers (turn the layers
    // that are off on, in the same call); analyst_query reports layersOff,
    // and control_time and filter_flights describe their results.
    // control_cctv, track_entity (fires), frame_overhead and set_panel_open
    // (radio/cctv) say they turn their layer on; control_cockpit and
    // resolve_area's AREA_TIMEOUT describe what they do.
    // control_cockpit's aircraft says analyst_query can find one to name,
    // and that in Cockpit it switches the ride.
    // Mapped installations expose originalName to analyst queries.
    // find_imagery's source gains s2 and its description names Sentinel-2
    // 10 m and describes the size and sources-off refusals.
    // Semantic spotlight adds spotlight_entities, clear_spotlight and
    // analyst_query.spotlight.
    // Extended spotlight_entities adds mode, layers, vesselCategory, flag,
    // minMagnitude, maxMagnitude, minFrpMw, maxFrpMw, and spatial region scoping.
    // track_entity adds lookupOnly for aircraft feed lookups.
    // Unified analyst_query.show adds show (list|highlight|only|hide), marks
    // spotlight_entities and legacy analyst_query.spotlight internal for
    // model-facing catalogs, adds vesselCategory and flag to ais-live-vessels,
    // and clarifies kind="region" vs kind="radius" and sortBy field names.
    // run_workflow adds one tool, then areaId and buffer_km.
    // find_imagery adds beforeDate: an earlier day beside the pick (A/B);
    // then kind and show: an imagery kind, a display preset.
    // track_entity's lookupOnly wording is shortened to fit the prompt budget.
    // run_workflow's where names drawn ("my area").
    // run_workflow adds satellite, for a workflow whose Setup takes one,
    // then params, for any other input a workflow takes.
    // analyst_query's drawn scope names "my area" and the selected one.
    // osm_query adds conditions, near, farFrom, sortBy, sortDir and center;
    // osm-places gains the facts they read as analyst fields.
    // resolve_area adds reach: a flight time, its aircraft, there and back.
    // set_layer_visibility adds "all".
    // osm_query adds liveFilters, for a live layer as one side.
    // ais-live-vessels adds lengthM.
    '00567e6f662fa811b04596e13c498ece3615e62c6a416ea73f06777540c322b0',
  );
});

test('descriptions customize wording without changing immutable shared arguments', () => {
  const descriptions = {
    fly_to_location: {
      description: 'Navigate',
      parameters: { properties: { query: { description: 'A place' } } },
    },
  };
  const tools = createActionTools(descriptions);
  const tool = tools.find((tool) => tool.name === 'fly_to_location');
  assert.equal(tool.description, 'Navigate');
  assert.equal(tool.parameters.properties.query.description, 'A place');
  assert.equal(tool.parameters.properties.query.type, 'string');
  tool.parameters.properties.query.type = 'number';
  assert.equal(
    createActionTools()[0].parameters.properties.query.type,
    'string',
  );
  assert.throws(() => {
    GEV_ACTION_SCHEMAS[0].parameters.properties.query.type = 'number';
  }, TypeError);
  assert.equal(
    JSON.stringify(GEV_ACTION_SCHEMAS).includes('"description"'),
    false,
  );
});

test('every emitted area candidate round-trips through the production schema', async () => {
  const candidateSchema = GEV_ACTION_SCHEMAS.find(
    (tool) => tool.name === 'resolve_area',
  ).parameters.properties.candidateId;
  const resolver = createAreaResolver({
    store: createAreaStore(),
    findAdminCandidates,
  });
  const ambiguous = await resolver.resolve({ query: 'Georgia' });
  assert.equal(ambiguous.needsClarification, true);
  for (const choice of ambiguous.candidates) {
    assert.ok(choice.candidateId.length >= candidateSchema.minLength);
    assert.ok(choice.candidateId.length <= candidateSchema.maxLength);
    assert.match(choice.candidateId, new RegExp(candidateSchema.pattern, 'u'));
    assert.equal(
      (await resolver.resolve({ candidateId: choice.candidateId })).ok,
      true,
    );
  }
  assert.equal(ambiguous.candidates[0].candidateId.length, 44);
  const grammar = new RegExp(candidateSchema.pattern, 'u');
  for (const malformed of [
    'ne:state:bad slug',
    'ne:state:../../etc',
    'ne:state:!!!',
    'ne:state:a_b',
  ])
    assert.doesNotMatch(malformed, grammar);
  assert.ok(`ne:state:${'x'.repeat(80)}`.length > candidateSchema.maxLength);
});

test('metadata cannot add tools, fields, types or enum values', () => {
  for (const descriptions of [
    { execute_shell: { description: 'not an action' } },
    {
      fly_to_location: {
        parameters: { properties: { description: 'new field' } },
      },
    },
    { fly_to_location: { $position: -1, description: 'invalid position' } },
    { fly_to_location: { name: 'other' } },
    {
      fly_to_location: {
        parameters: { properties: { arbitrary: { description: 'new field' } } },
      },
    },
    {
      fly_to_location: {
        parameters: { properties: { query: { type: 'number' } } },
      },
    },
    { fly_to_location: { parameters: { required: { 0: 'another' } } } },
    { fly_to_location: { description: { nested: 'invalid' } } },
  ])
    assert.throws(() => createActionTools(descriptions), TypeError);
});

test('all legacy action arguments are byte-identical after removing the deliberate additions', () => {
  const legacy = structuredClone(GEV_ACTION_SCHEMAS).filter(
    (tool) =>
      ![
        'next_satellite_pass',
        'set_cyber_sonar',
        'set_voice_inactivity_timeout',
        'resolve_area',
        'find_imagery',
        'osm_query',
        'show_street_level',
        'open_stories',
        'control_time',
        'filter_flights',
        'spotlight_entities',
        'clear_spotlight',
        'run_workflow',
      ].includes(tool.name),
  );
  // Layer enums are generated from the voice layer manifest and pinned by
  // layerManifest.test.mjs; the two shipped right-rail panels are additive.
  const property = (name) =>
    legacy.find((tool) => tool.name === name).parameters.properties;
  delete property('analyst_query').show;
  delete property('analyst_query').spotlight;
  delete property('control_cockpit').voicePanel;
  // Cockpit entry can name the aircraft to ride.
  delete property('control_cockpit').aircraft;
  // Cockpit entry and analyst queries can turn their layers that are off on.
  delete property('control_cockpit').enableLayers;
  delete property('analyst_query').enableLayers;
  delete property('set_layer_visibility').layerId.enum;
  delete property('show_data_layers_menu').layerId.enum;
  delete property('get_entity_context').layerId.enum;
  // The dock's Location and Visual Presets trays are gone, and their panel
  // ids with them.
  property('set_panel_open').panelId.enum.splice(
    1,
    0,
    'location-bar',
    'control-panel',
  );
  delete property('analyst_query').layers.items.enum;
  // Earth-centered rotation is additive; local camera yaw keeps its contract.
  const motion = property('move_camera').motion;
  assert.deepEqual(motion.enum, [
    'orbit',
    'pan',
    'tilt',
    'rotate',
    'rotate_globe',
    'stop',
  ]);
  motion.enum = motion.enum.filter((value) => value !== 'rotate_globe');
  // Tilt to an angle is additive.
  delete property('move_camera').pitchDeg;
  const panels = property('set_panel_open').panelId;
  assert.ok(panels.enum.includes('camera-settings'));
  panels.enum = panels.enum.filter(
    (id) =>
      ![
        'camera-settings',
        'weather-panel',
        'recent-imagery-panel',
        'voice-settings',
        'voice-preview',
        'provider-settings',
        'utilities-panel',
        'space-missions-panel',
        'street-level-panel',
      ].includes(id),
  );
  for (const tool of legacy) {
    // Point-and-ask adds `referent` arguments and 'pointer' enum values.
    delete tool.parameters.properties.referent;
    for (const value of Object.values(tool.parameters.properties)) {
      if (value.enum)
        value.enum = value.enum.filter((key) => key !== 'pointer');
    }
  }
  const track = legacy.find((tool) => tool.name === 'track_entity').parameters;
  // Feed lookup reuses tracking without changing legacy follow arguments.
  delete track.properties.lookupOnly;
  delete track.anyOf;
  delete track.properties.query.minLength;
  delete track.properties.query.pattern;
  track.required = ['query'];
  const analystScopeKind = legacy.find((tool) => tool.name === 'analyst_query')
    .parameters.properties.scope.properties.kind;
  analystScopeKind.enum = analystScopeKind.enum.filter(
    (key) => key !== 'pointer',
  );
  // Area handles add three scope kinds and their two identifiers.
  const scope = property('analyst_query').scope;
  scope.properties.kind.enum = scope.properties.kind.enum.filter(
    (kind) => !['area', 'drawn', 'annotation'].includes(kind),
  );
  delete scope.properties.areaId;
  delete scope.properties.id;
  // The analyst centre now requires a real coordinate.
  const center = property('analyst_query').scope.properties.center;
  delete center.required;
  for (const axis of ['lat', 'lon']) {
    delete center.properties[axis].minimum;
    delete center.properties[axis].maximum;
  }
  // Operator and then Cyber were retired.
  const hud = property('set_hud').layout;
  assert.deepEqual(hud.enum, ['tactical', 'minimal']);
  hud.enum = ['tactical', 'operator', 'minimal'];
  // Snow is retired from set_visual_style; restore it to keep the legacy pin.
  const visualStyle = legacy.find((tool) => tool.name === 'set_visual_style')
    .parameters.properties.style;
  assert.deepEqual(visualStyle.enum, [
    'normal',
    'retro',
    'surveillance',
    'thermal',
    'anime',
    'noir',
  ]);
  visualStyle.enum = [...visualStyle.enum, 'snow'];
  // Contacts is retired from set_context_mode; restore it for the legacy pin.
  const contextMode = legacy.find((tool) => tool.name === 'set_context_mode')
    .parameters.properties.mode;
  assert.deepEqual(contextMode.enum, [
    'off',
    'nearby',
    'space-missions',
    'missions',
  ]);
  contextMode.enum = [
    'off',
    'contacts',
    'flights',
    'space-missions',
    'missions',
  ];
  // Derived by applying the same removals to the 4b56d0e9 actionSchemas.
  assert.equal(
    createHash('sha256').update(JSON.stringify(legacy)).digest('hex'),
    '9d91bffa0fc2b03bb6a6de276e0c08efba3d6836c5c2111207d5b4c6b06ceae2',
  );
});

test('globe rotation is an additive camera motion with the existing control arguments', () => {
  const schema = GEV_ACTION_SCHEMAS.find(
    (tool) => tool.name === 'move_camera',
  ).parameters;
  for (const motion of ['rotate_globe', 'rotate', 'orbit', 'pan', 'tilt']) {
    assert.deepEqual(
      validateArgs(schema, {
        motion,
        direction: 'right',
        speed: 'slow',
        mode: 'continuous',
      }),
      [],
    );
  }
  assert.ok(validateArgs(schema, { motion: 'spin_camera' }).length > 0);
});

test('track_entity accepts a referent alone but rejects an empty target', () => {
  const schema = GEV_ACTION_SCHEMAS.find(
    (tool) => tool.name === 'track_entity',
  ).parameters;
  assert.deepEqual(validateArgs(schema, { referent: 2 }), []);
  assert.deepEqual(validateArgs(schema, { referent: -1 }), []);
  assert.deepEqual(validateArgs(schema, { query: 'UPS793' }), []);
  assert.ok(validateArgs(schema, {}).length > 0);
  assert.ok(validateArgs(schema, { query: '' }).length > 0);
  assert.ok(validateArgs(schema, { query: '   ' }).length > 0);
  assert.ok(validateArgs(schema, { referent: 0 }).length > 0);
  assert.ok(validateArgs(schema, { referent: 6 }).length > 0);
});

test('tools sent to the model never carry a top-level schema combinator', () => {
  for (const tool of createActionTools()) {
    assert.equal(tool.parameters.type, 'object', tool.name);
    for (const key of ['anyOf', 'oneOf', 'allOf', 'enum', 'not'])
      assert.equal(tool.parameters[key], undefined, `${tool.name}.${key}`);
  }
  // The runner still knows track_entity needs a query or a referent.
  const track = GEV_ACTION_SCHEMAS.find((s) => s.name === 'track_entity');
  assert.ok(track.parameters.anyOf);
});

test('the benchmark still rejects an empty track_entity although the model-facing tool omits anyOf', () => {
  assert.ok(
    validateCall(GEV_REALTIME_TOOLS, { name: 'track_entity', args: {} })
      .length > 0,
  );
  assert.deepEqual(
    validateCall(GEV_REALTIME_TOOLS, {
      name: 'track_entity',
      args: { referent: 2 },
    }),
    [],
  );
});

test('globe rotation guidance describes rotate_globe, the reset and the refusal', () => {
  const paragraph = realtimeInstructions()
    .split('\n')
    .find((line) => line.includes('globe-view-required'));
  assert.ok(paragraph);
  assert.match(paragraph, /move_camera motion rotate_globe spins Earth/);
  assert.match(paragraph, /zooms out to the whole globe itself, then rotates/);
  assert.match(
    paragraph,
    /waits for the reset and is not run if the reset fails/,
  );
  assert.match(paragraph, /globe-view-required: rotation is not available/);
  assert.doesNotMatch(paragraph, /\b(never|always|only|must|do not)\b/i);
});

test('direct voice timeout schema accepts None and exact integers, rejects malformed duration', () => {
  const tool = GEV_REALTIME_TOOLS.find(
    (tool) => tool.name === 'set_voice_inactivity_timeout',
  );
  for (const minutes of [0, 1, 5, 60])
    assert.equal(validateArgs(tool.parameters, { minutes }).length, 0);
  for (const minutes of [-1, 61, 1.5, '5'])
    assert.ok(validateArgs(tool.parameters, { minutes }).length > 0);
});

test('tilt accepts an angle with no direction', () => {
  const schema = GEV_ACTION_SCHEMAS.find(
    (tool) => tool.name === 'move_camera',
  ).parameters;
  assert.deepEqual(validateArgs(schema, { motion: 'tilt', pitchDeg: -45 }), []);
  assert.deepEqual(validateArgs(schema, { motion: 'tilt' }), []);
  // No range in the schema (prompt budget): the runner clamps to -89..-5.
  assert.ok(
    validateArgs(schema, { motion: 'tilt', pitchDeg: 'steep' }).length > 0,
  );
});

test('set_panel_open accepts the Space Missions panel', () => {
  const schema = GEV_ACTION_SCHEMAS.find(
    (tool) => tool.name === 'set_panel_open',
  ).parameters;
  assert.deepEqual(
    validateArgs(schema, { panelId: 'space-missions-panel', open: true }),
    [],
  );
  assert.ok(
    validateArgs(schema, { panelId: 'space-missions', open: true }).length > 0,
    'the Context mode name is not a panel id',
  );
});

test('semantic spotlight schemas validate analyst_query.show, legacy spotlight, internal spotlight_entities, and clear_spotlight', () => {
  const analyst = GEV_ACTION_SCHEMAS.find(
    (tool) => tool.name === 'analyst_query',
  ).parameters;
  for (const show of ['list', 'highlight', 'only', 'hide']) {
    assert.deepEqual(validateArgs(analyst, { layers: ['flights'], show }), []);
  }
  assert.ok(
    validateArgs(analyst, { layers: ['flights'], show: 'isolate' }).length > 0,
  );
  assert.deepEqual(
    validateArgs(analyst, {
      layers: ['flights'],
      spotlight: true,
    }),
    [],
  );
  assert.ok(
    validateArgs(analyst, { layers: ['flights'], spotlight: 'yes' }).length > 0,
  );

  // Model-facing tool catalogs omit internal spotlight_entities and legacy
  // analyst_query.spotlight while exposing analyst_query.show and clear_spotlight.
  assert.equal(
    GEV_REALTIME_TOOLS.some((tool) => tool.name === 'spotlight_entities'),
    false,
  );
  const modelAnalyst = GEV_REALTIME_TOOLS.find(
    (tool) => tool.name === 'analyst_query',
  );
  assert.deepEqual(modelAnalyst.parameters.properties.show.enum, [
    'list',
    'highlight',
    'only',
    'hide',
  ]);
  assert.equal(
    Object.hasOwn(modelAnalyst.parameters.properties, 'spotlight'),
    false,
  );

  const spotlight = GEV_ACTION_SCHEMAS.find(
    (tool) => tool.name === 'spotlight_entities',
  ).parameters;
  assert.deepEqual(
    validateArgs(spotlight, { layer: 'flights', operator: 'Delta' }),
    [],
  );
  assert.deepEqual(
    validateArgs(spotlight, {
      query: 'Delta flights',
      callsignPrefix: 'DAL',
      aircraftClass: 'widebody',
      label: 'Delta flights',
      filters: [{ field: 'altitudeM', op: 'gt', value: 9000 }],
    }),
    [],
  );
  assert.ok(validateArgs(spotlight, { unknownField: 1 }).length > 0);

  const clear = GEV_ACTION_SCHEMAS.find(
    (tool) => tool.name === 'clear_spotlight',
  ).parameters;
  assert.deepEqual(validateArgs(clear, {}), []);
  assert.ok(validateArgs(clear, { layer: 'flights' }).length > 0);
});

test('run_workflow accepts a satellite name', () => {
  const schema = GEV_ACTION_SCHEMAS.find(
    (tool) => tool.name === 'run_workflow',
  ).parameters;
  assert.deepEqual(
    validateArgs(schema, {
      workflow: 'satellite_pass',
      satellite: 'Landsat 9',
    }),
    [],
  );
  assert.ok(
    validateArgs(schema, { workflow: 'satellite_pass', satellite: 9 }).length >
      0,
  );
});

test('run_workflow accepts params by name, checked against the workflow when it runs', () => {
  const schema = GEV_ACTION_SCHEMAS.find(
    (tool) => tool.name === 'run_workflow',
  ).parameters;
  assert.deepEqual(
    validateArgs(schema, {
      workflow: 'directions',
      params: { from: 'Reno', to: { lat: 38.94, lon: -119.98 } },
    }),
    [],
  );
  assert.ok(
    validateArgs(schema, { workflow: 'directions', params: 'Reno' }).length > 0,
  );
});

test('run_workflow accepts areaId and buffer_km', () => {
  const schema = GEV_ACTION_SCHEMAS.find(
    (tool) => tool.name === 'run_workflow',
  ).parameters;
  assert.deepEqual(
    validateArgs(schema, {
      workflow: 'recent_imagery',
      areaId: 'osm:r42',
      buffer_km: 2,
    }),
    [],
  );
  assert.deepEqual(
    validateArgs(schema, { workflow: 'recent_imagery', buffer_km: -5 }),
    [],
  );
  assert.ok(
    validateArgs(schema, { workflow: 'recent_imagery', buffer_km: 51 }).length >
      0,
  );
  assert.ok(
    validateArgs(schema, { workflow: 'recent_imagery', buffer_km: -6 }).length >
      0,
  );
});
