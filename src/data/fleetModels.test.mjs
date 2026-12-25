import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLASS_MODELS,
  DEFAULT_AID_MODEL,
  FLEET_MODEL_BASE,
  aidToNavigationModel,
  aircraftModelSpec,
  aisShipTypeCode,
  emitterCategory,
  fleetModelSet,
  fleetModelSpec,
  hullBeam,
  hullLength,
  loadFleetModelSet,
  placeScale,
  resetFleetModelSet,
  resolveAircraft,
  resolveTransit,
  resolveVessel,
  transitModelSpec,
  vesselModelSpec,
} from './fleetModels.js';
import { nonVesselKind } from './vesselTypes.js';
import { FLEET_TRAIL_ANCHORS } from './fleetTrailAnchors.js';
import { TRANSIT_MODES } from './transitFeeds.js';
import {
  centrelineSegments,
  distanceToSurface,
  fleetMesh,
  measuredTrailAnchor,
  readGlb,
  vertexBounds,
} from '../testSupport/fleetGlb.mjs';

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);
const DIR = path.join(ROOT, 'public', 'models', 'fleet');
const json = (name) =>
  JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));
const catalog = json('catalog.json');
const types = json('types.json');
const set = { catalog, types };

// A slice of the set's types.json and catalog.json, as the resolver's own
// reference tests use, so these read independently of later model changes.
const sliceTypes = {
  aircraft: {
    A320: ['a320', 37.57],
    A21N: ['a320', 44.51],
    A319: ['a320', 33.84],
    B38M: ['b738', 39.52],
    ZVEH: ['car', 4.61],
    GRND: ['radio_mast', 1.9],
  },
  helicopters: { EC35: ['ec35', 10.2] },
  aircraft_callsign: {
    ZVEH: [
      { prefixes: ['FIRE'], model: 'fire_truck', length: 11.01 },
      { prefixes: ['PUSH', 'TUG'], model: 'pushback', length: 6 },
      { prefixes: ['DEICER', 'SQUID', 'SQB'], model: 'van', length: 5.51 },
    ],
  },
  categories: { A1: ['c172', 8.3] },
  vessels: [
    {
      types: [70, 79],
      typical_len: 300,
      rules: [
        { min_len: 70, max_len: 140, max_bl: 0.12, model: 'inland_cargo' },
        {
          name_re: '\\b(LEADER|HIGHWAY|ACE|GLOVIS|HOEGH|SPIRIT OF)\\b',
          min_len: 150,
          model: 'car_carrier',
        },
        { min_len: 250, model: 'container_ship' },
        { model: 'general_cargo' },
      ],
    },
    { types: [31, 32], rules: [{ model: 'tug' }] },
    { types: [52, 52], rules: [{ model: 'tug' }] },
    { types: [0, 99], rules: [{ model: 'generic_vessel' }] },
  ],
  default_aircraft: ['generic_plane', 36],
  default_vessel: 'generic_vessel',
};
const model = (category, file, length, beam, clearance) => ({
  category,
  file,
  min: [0, 0, 0],
  max: [0, 0, 0],
  length,
  beam,
  clearance,
  tris: 1,
  icon: 'jet',
});
const sliceCatalog = {
  a320: model('aircraft', 'aircraft/a320.glb', 37.57, 35.6, 3.063),
  container_ship: model('ships', 'ships/container_ship.glb', 309.9, 48, 13.9),
};

test('aircraft resolve by type, then emitter category, then the generic plane', () => {
  assert.deepEqual(resolveAircraft(sliceTypes, 'A320'), {
    model: 'a320',
    length: 37.57,
  });
  assert.deepEqual(resolveAircraft(sliceTypes, ' b38m '), {
    model: 'b738',
    length: 39.52,
  });
  assert.equal(resolveAircraft(sliceTypes, 'EC35').model, 'ec35');
  assert.deepEqual(resolveAircraft(sliceTypes, 'ZZZZ', 'A1'), {
    model: 'c172',
    length: 8.3,
  });
  assert.deepEqual(resolveAircraft(sliceTypes, undefined, 'Q9'), {
    model: 'generic_plane',
    length: 36,
  });
});

test('airport vehicles (ZVEH) by callsign, first rule wins, else the type: spaces and case ignored', () => {
  const zveh = (callsign) =>
    resolveAircraft(sliceTypes, 'ZVEH', undefined, callsign);
  assert.deepEqual(zveh('FIRE 2'), { model: 'fire_truck', length: 11.01 });
  assert.deepEqual(resolveAircraft(sliceTypes, 'zveh', undefined, ' fire2 '), {
    model: 'fire_truck',
    length: 11.01,
  });
  assert.equal(zveh('PUSH 14').model, 'pushback');
  assert.equal(zveh('TUG3').model, 'pushback');
  assert.deepEqual(zveh('DEICER 4'), { model: 'van', length: 5.51 });
  assert.equal(zveh('SQUID20').model, 'van');
  assert.equal(zveh('SQB9').model, 'van');
  assert.equal(zveh('S Q B 9').model, 'van');
  assert.deepEqual(zveh('LEADER 7'), { model: 'car', length: 4.61 });
  assert.deepEqual(zveh(undefined), { model: 'car', length: 4.61 });
  // Callsign rules belong to their type: a fire-named airliner is still an airliner.
  assert.equal(
    resolveAircraft(sliceTypes, 'A320', undefined, 'FIRE1').model,
    'a320',
  );
  assert.deepEqual(resolveAircraft(sliceTypes, 'GRND', undefined, 'RX5'), {
    model: 'radio_mast',
    length: 1.9,
  });
});

test('vessels: the first matching rule of the first type range with one, else the generic vessel', () => {
  assert.equal(resolveVessel(sliceTypes, 70, 366, 51).model, 'container_ship');
  assert.equal(
    resolveVessel(sliceTypes, 71, 199, 32, 'GLOVIS SPIRIT').model,
    'car_carrier',
  );
  assert.equal(resolveVessel(sliceTypes, 79, 110, 11.4).model, 'inland_cargo');
  assert.equal(resolveVessel(sliceTypes, 70, 90, 15).model, 'general_cargo');
  assert.deepEqual(resolveVessel(sliceTypes, 52, 30, 10), {
    model: 'tug',
    length: 30,
  });
  assert.deepEqual(resolveVessel(sliceTypes, undefined, 50), {
    model: 'generic_vessel',
    length: 50,
  });
  assert.deepEqual(resolveVessel(sliceTypes, 0), {
    model: 'generic_vessel',
    length: null,
  });
});

test("vessels of unknown length are chosen and drawn at their range's typical length", () => {
  assert.deepEqual(resolveVessel(sliceTypes, 70), {
    model: 'container_ship',
    length: 300,
  });
  assert.deepEqual(resolveVessel(sliceTypes, 70, 511, 126), {
    model: 'container_ship',
    length: 300,
  });
  assert.deepEqual(resolveVessel(sliceTypes, 70, 90, 15), {
    model: 'general_cargo',
    length: 90,
  });
  assert.deepEqual(resolveVessel(sliceTypes, 31), {
    model: 'tug',
    length: null,
  });
  // Every passenger, cargo and tanker range of the set has one.
  for (const code of [60, 70, 80]) {
    assert.ok(resolveVessel(types, code).length > 100, String(code));
  }
});

test("vessels: AIS's out-of-range sizes (511 m long, 126 m abeam) are unknown, drawn as built", () => {
  assert.deepEqual(resolveVessel(sliceTypes, 52, 511), {
    model: 'tug',
    length: null,
  });
  assert.equal(hullLength(511), undefined);
  assert.equal(hullLength(0), undefined);
  assert.equal(hullBeam(126), undefined);
  assert.equal(hullBeam(32), 32);
  const ship = sliceCatalog.container_ship;
  assert.deepEqual(placeScale(ship, ship.length, 126), [1, 1, 1]);
});

test('scale: aircraft by the type length, vessels by length and beam', () => {
  const a320 = sliceCatalog.a320;
  const [sx, sy, sz] = placeScale(a320, 44.51);
  assert.ok(Math.abs(sx - 44.51 / 37.57) < 1e-12);
  assert.equal(sy, sx);
  assert.equal(sz, sx);
  const ship = sliceCatalog.container_ship;
  assert.deepEqual(placeScale(ship, ship.length / 2, 24), [0.5, 0.5, 0.5]);
  assert.deepEqual(placeScale(ship, null), [1, 1, 1]);
});

/**
 * Every model the type map names, defaults and fallbacks included.
 * @param {object} types Parsed `types.json`.
 * @returns {Set<string>}
 */
function namedFleetModels(types) {
  const pairs = (map) => Object.values(map).map(([model]) => model);
  const transit = types.transit;
  return new Set([
    ...pairs(types.aircraft),
    ...pairs(types.helicopters),
    ...pairs(types.categories),
    ...Object.values(types.aircraft_callsign ?? {}).flatMap((rules) =>
      rules.map((rule) => rule.model),
    ),
    ...types.vessels.flatMap((group) => group.rules.map((rule) => rule.model)),
    types.default_aircraft[0],
    types.default_vessel,
    ...pairs(transit.modes),
    ...pairs(transit.route_types),
    ...Object.values(transit.rail).flatMap(pairs),
    transit.default[0],
    ...Object.keys(transit.elevation),
    ...Object.values(CLASS_MODELS),
    DEFAULT_AID_MODEL,
  ]);
}

test('every model the type map names is in the catalog, and its file is a GLB on disk', () => {
  for (const name of namedFleetModels(types))
    assert.ok(
      catalog[name],
      `${name}: named by types.json but not in the catalog`,
    );
  assert.equal(catalog.generic_plane?.category, 'aircraft');
  assert.equal(catalog.generic_vessel?.category, 'ships');
  assert.equal(catalog.city_bus?.category, 'transit');
  for (const [name, metres] of Object.entries(types.transit.elevation)) {
    assert.ok(catalog[name], name);
    assert.ok(metres > 0, name);
  }
  let total = 0;
  for (const [name, entry] of Object.entries(catalog)) {
    const file = path.join(DIR, entry.file);
    assert.ok(fs.existsSync(file), `${name}: ${entry.file} is missing`);
    const bytes = fs.readFileSync(file);
    assert.equal(bytes.subarray(0, 4).toString('latin1'), 'glTF', name);
    assert.ok(entry.length > 0, name);
    assert.ok(entry.tris <= 50_000, name);
    total += bytes.length;
  }
  // The set ships with the repository and loads up front: keep it small.
  assert.ok(total < 3 * 1024 * 1024, `fleet GLBs total ${total} bytes`);
});

test('transit bodies mark the share of the route colour they take; other models mark none', () => {
  for (const [name, entry] of Object.entries(catalog)) {
    const { json: gltf } = readGlb(path.join(DIR, entry.file));
    for (const mesh of gltf.meshes)
      for (const primitive of mesh.primitives)
        assert.equal(
          '_TINT' in primitive.attributes,
          entry.category === 'transit',
          name,
        );
    assert.equal(
      fleetModelSpec(set, name, null).tinted,
      entry.category === 'transit',
    );
  }
});

test('aircraft specs: airport vehicles by callsign, ground stations as a mast, as the set says', () => {
  const zveh = (callsign) =>
    aircraftModelSpec(set, { typeCode: 'ZVEH', category: 'UNKNOWN', callsign })
      .model;
  assert.equal(zveh('FIRE 2'), 'fire_truck');
  assert.equal(zveh('PUSHBACK1'), 'pushback');
  assert.equal(zveh('TUG 4'), 'pushback');
  assert.equal(zveh('DEICER 4'), 'van');
  assert.equal(zveh('SQUID20'), 'van');
  assert.equal(zveh('SQB9'), 'van');
  assert.equal(zveh('LEADER 7'), 'car');
  assert.equal(zveh('AOPS'), 'car');
  assert.equal(zveh(null), 'car');
  const mast = aircraftModelSpec(set, { typeCode: 'GRND', callsign: 'RX5' });
  assert.equal(mast.model, 'radio_mast');
  assert.equal(mast.scale, 1);
});

test('a callsign rule outranks the class model of a type the map lacks', () => {
  const ruled = {
    ...set,
    types: {
      ...set.types,
      aircraft_callsign: {
        ...set.types.aircraft_callsign,
        PUMA: [{ prefixes: ['FIRE'], model: 'fire_truck', length: 11.01 }],
      },
    },
  };
  assert.equal(
    aircraftModelSpec(ruled, { typeCode: 'PUMA', callsign: 'FIRE 1' }).model,
    'fire_truck',
  );
  // No rule matched: the class model, as before.
  assert.equal(
    aircraftModelSpec(ruled, { typeCode: 'PUMA', callsign: 'RESCUE1' }).model,
    'generic_heli',
  );
});

test('aircraft specs: by type, then class for an unlisted type, then emitter category', () => {
  assert.equal(aircraftModelSpec(set, { typeCode: 'A320' }).model, 'a320');
  assert.equal(aircraftModelSpec(set, { type: 'b744' }).model, 'b744');
  // An unlisted fast jet is still a fast jet, not the generic airliner.
  assert.equal(
    aircraftModelSpec(set, { typeCode: 'FA18', category: 'A3' }).model,
    't38',
  );
  assert.equal(aircraftModelSpec(set, { typeCode: 'MQ9' }).model, 'mq9');
  assert.equal(
    aircraftModelSpec(set, { typeCode: 'PUMA' }).model,
    'generic_heli',
  );
  // An unlisted type of no special class falls to its category.
  assert.equal(
    aircraftModelSpec(set, { typeCode: 'ZZZZ', category: 'A5' }).model,
    'b77w',
  );
  // OpenSky's integer category: 8 is rotorcraft (A7), 2 light (A1).
  assert.equal(emitterCategory(8), 'A7');
  assert.equal(emitterCategory('a3'), 'A3');
  assert.equal(emitterCategory(1), undefined);
  assert.equal(aircraftModelSpec(set, { category: 8 }).model, 'generic_heli');
  assert.equal(aircraftModelSpec(set, { category: 2 }).model, 'c172');
  assert.equal(aircraftModelSpec(set, {}).model, types.default_aircraft[0]);
});

test('aircraft specs are life size, standing on their scaled clearance', () => {
  const spec = aircraftModelSpec(set, { typeCode: 'A21N' });
  const [, length] = types.aircraft.A21N;
  assert.equal(spec.model, types.aircraft.A21N[0]);
  assert.ok(Math.abs(spec.length - length) < 1e-9);
  assert.ok(Math.abs(spec.scale - length / catalog[spec.model].length) < 1e-12);
  assert.ok(
    Math.abs(spec.clearanceM - catalog[spec.model].clearance * spec.scale) <
      1e-12,
  );
  assert.equal(spec.url, `${FLEET_MODEL_BASE}${catalog[spec.model].file}`);
  assert.equal(spec.tinted, false);
  assert.equal(spec.elevationM, 0);
  assert.ok(
    spec.nativeRadiusM * spec.scale > 25 &&
      spec.nativeRadiusM * spec.scale < 60,
  );
  assert.deepEqual(spec.trailAnchorNative, FLEET_TRAIL_ANCHORS[spec.model]);
  // A grounded service vehicle and an obstacle are drawn as built: the
  // tower's 60 m is its height, not a length to stretch it to.
  const tower = aircraftModelSpec(set, { category: 'C3' });
  assert.equal(tower.model, 'tower');
  assert.equal(tower.scale, 1);
  assert.equal(aircraftModelSpec(set, { category: 'C1' }).scale, 1);
});

test('the Starship rockets are in the set at their published lengths, drawn as built', () => {
  for (const [name, length] of [
    ['starship', 124.4],
    ['super_heavy', 72.3],
    ['starship_ship', 52.1],
  ]) {
    const entry = catalog[name];
    assert.equal(entry?.category, 'rockets', name);
    assert.equal(entry.file, `rockets/${name}.glb`, name);
    assert.ok(Math.abs(entry.length - length) < 1e-9, name);
    // The origin is at the centre of the length, as every fleet model's.
    assert.ok(Math.abs(entry.max[0] - length / 2) < 1e-9, name);
    assert.ok(Math.abs(entry.min[0] + length / 2) < 1e-9, name);
    const spec = fleetModelSpec(set, name, null);
    assert.equal(spec.scale, 1, name);
    assert.equal(spec.tinted, false, name);
  }
});

test('vessel specs read AIS codes and text families, stretched to the reported beam', () => {
  assert.equal(aisShipTypeCode('70'), 70);
  assert.equal(aisShipTypeCode(' Cargo '), 70);
  assert.equal(aisShipTypeCode('Tanker'), 80);
  assert.equal(aisShipTypeCode('Tug'), 52);
  assert.equal(aisShipTypeCode('0'), undefined);
  assert.equal(aisShipTypeCode(''), undefined);
  const box = vesselModelSpec(set, { type: '71', length: 366, beam: 51 });
  assert.equal(box.model, 'container_ship');
  assert.ok(Math.abs(box.length - 366) < 1e-9);
  const [sx, sy, sz] = box.scaleXYZ;
  assert.ok(Math.abs(sy - 51 / catalog.container_ship.beam) < 1e-12);
  assert.ok(Math.abs(sz - (sx + sy) / 2) < 1e-12);
  // A beam with no reported length: the type's typical length, in the model's
  // own proportions, not a typical-length hull squeezed to that beam.
  const unsized = vesselModelSpec(set, { type: '70', length: 0, beam: 14 });
  assert.equal(unsized.model, 'container_ship');
  const [ux, uy, uz] = unsized.scaleXYZ;
  assert.ok(Math.abs(uy - ux) < 1e-12 && Math.abs(uz - ux) < 1e-12);
  assert.equal(vesselModelSpec(set, { type: 'Tug', length: 30 }).model, 'tug');
  assert.equal(vesselModelSpec(set, { type: '36' }).model, 'sailboat');
  // No type, no size: the generic vessel as built.
  const unknown = vesselModelSpec(set, {});
  assert.equal(unknown.model, types.default_vessel);
  assert.equal(unknown.scale, 1);
});

test('aids to navigation are the buoy of the mark their type names', () => {
  const cases = [
    ['Cardinal Mark N', 'buoy_cardinal_north'],
    ['Beacon, Cardinal E', 'buoy_cardinal_east'],
    ['Cardinal Mark S', 'buoy_cardinal_south'],
    ['Beacon, Cardinal W', 'buoy_cardinal_west'],
    ['Port Hand Mark', 'buoy_lateral_port'],
    ['Beacon, Port hand', 'buoy_lateral_port'],
    ['Starboard Hand Mark', 'buoy_lateral_starboard'],
    ['Preferred Channel Starboard hand', 'buoy_lateral_starboard'],
    ['Safe Water', 'buoy_safe_water'],
    ['Isolated danger', 'buoy_isolated_danger'],
    ['Beacon, Special Mark', 'buoy_special'],
    ['Special Mark', 'buoy_special'],
    ['RACON', 'buoy_special'],
    ['Light, with Sectors', 'buoy_special'],
    ['Reference point', 'buoy_special'],
    ['Navigation aid', 'buoy_special'],
  ];
  for (const [type, model] of cases) {
    assert.equal(aidToNavigationModel(type), model, type);
    assert.ok(catalog[model], model);
    const spec = vesselModelSpec(set, { type, mmsi: '993672001' });
    assert.equal(spec.model, model, type);
    assert.equal(spec.category, 'buoys', type);
    assert.equal(spec.fixed, true, type);
    // A buoy is drawn as built, whatever length the report gives.
    assert.equal(spec.scale, 1, type);
  }
  assert.equal(
    vesselModelSpec(set, { type: 'Safe Water', length: 120, beam: 30 }).scale,
    1,
  );
  // An aid of no stated kind, known only by its MMSI, is the default can.
  assert.ok(catalog[DEFAULT_AID_MODEL]);
  const unnamed = vesselModelSpec(set, { type: '', mmsi: '993660123' });
  assert.equal(unnamed.model, DEFAULT_AID_MODEL);
  assert.equal(unnamed.fixed, true);
  assert.equal(aidToNavigationModel('Fixed structure off shore'), undefined);
  // A virtual aid is broadcast where nothing stands: it keeps its disc.
  assert.equal(
    vesselModelSpec(set, {
      type: 'Cardinal Mark N',
      mmsi: '993672001',
      virtual: true,
    }),
    null,
  );
  // Vessels, including those that work on buoys, keep their hulls.
  for (const vessel of [
    { type: 'Buoy Tender', mmsi: '366999001', length: 60 },
    { type: '70', mmsi: '366999002' },
    { type: 'Tug', mmsi: '' },
  ]) {
    const spec = vesselModelSpec(set, vessel);
    assert.notEqual(spec.category, 'buoys', vessel.type);
    assert.equal(spec.fixed, undefined, vessel.type);
  }
});

test('a platform no aid report names has no model: it keeps its mark', () => {
  for (const vessel of [
    { type: 'Offshore Platform' },
    { type: 'Drilling Rig' },
    { type: 'Drilling Jack Up' },
    { type: '', destination: 'STEADY OBJECT' },
  ]) {
    assert.equal(nonVesselKind(vessel), 'platform', JSON.stringify(vessel));
    assert.equal(vesselModelSpec(set, vessel), null, JSON.stringify(vessel));
  }
  assert.equal(catalog.offshore_platform, undefined);
});

test('an aid-kind platform, lightship or LANBY gets the special-mark buoy', () => {
  // Aid types 3 and 31 also mark wind-farm turbines: the buoy, as any aid.
  for (const vessel of [
    { type: 'Fixed structure off shore', mmsi: '993672001' },
    { type: 'Light Vessel / LANBY / Rigs', mmsi: '993672001' },
    { type: 'Fixed structure off shore' },
  ]) {
    assert.equal(nonVesselKind(vessel), 'platform', JSON.stringify(vessel));
    const spec = vesselModelSpec(set, vessel);
    assert.equal(spec?.model, 'buoy_special', JSON.stringify(vessel));
    assert.equal(spec.fixed, true);
  }
  assert.equal(
    vesselModelSpec(set, {
      type: 'Fixed structure off shore',
      mmsi: '993672001',
      virtual: true,
    }),
    null,
  );
  for (const type of ['Lightship', 'Light Vessel', 'LANBY'])
    for (const mmsi of ['', '993672001']) {
      const vessel = { type, mmsi };
      assert.equal(nonVesselKind(vessel), 'aid', JSON.stringify(vessel));
      const spec = vesselModelSpec(set, vessel);
      assert.equal(spec?.model, 'buoy_special', JSON.stringify(vessel));
      assert.equal(spec.fixed, true);
    }
  // A vessel that tends one or a jack-up barge keeps its hull.
  for (const type of ['Lightship Tender', 'Jack Up Barge']) {
    assert.equal(nonVesselKind({ type }), null, type);
    assert.equal(vesselModelSpec(set, { type }).fixed, undefined, type);
  }
});

test('a beacon gets the red can', () => {
  for (const mmsi of ['970123456', '972123456', '974123456']) {
    const spec = vesselModelSpec(set, { type: '', mmsi });
    assert.equal(spec?.key.split('@')[0], 'can_red', mmsi);
    assert.equal(spec.model, 'can_red');
    assert.equal(spec.fixed, true);
  }
});

test('a SAR aircraft suppresses 3D ship models whether known by MMSI, type text or Message 9 altitude', () => {
  for (const aircraft of [
    { mmsi: '111244100', type: '' },
    { mmsi: '31937', type: 'SAR Aircraft', name: 'SAR 31937' },
    { mmsi: '31937', type: 'SAR Helicopter', name: 'SAR 31937' },
    { mmsi: '31937', type: '', altitudeM: 450 },
  ]) {
    assert.equal(nonVesselKind(aircraft), 'aircraft', JSON.stringify(aircraft));
    assert.equal(
      vesselModelSpec(set, aircraft),
      null,
      JSON.stringify(aircraft),
    );
  }
});

test('every transit mode but unknown draws its own model, and a route type a finer one', () => {
  for (const mode of TRANSIT_MODES.filter((m) => m !== 'unknown')) {
    assert.ok(types.transit.modes[mode], `${mode} has a model`);
    assert.equal(
      resolveTransit(types, { mode }).model,
      types.transit.modes[mode][0],
    );
  }
  for (const [mode, model] of [
    ['trolleybus', 'trolleybus'],
    ['cable_tram', 'cable_tram'],
    ['aerial_lift', 'gondola'],
    ['funicular', 'funicular'],
    ['monorail', 'monorail'],
  ])
    assert.equal(resolveTransit(types, { mode }).model, model, mode);
  // A route type outranks the mode: a coach and a high-speed set are still
  // the bus and rail modes.
  for (const [routeType, mode, model] of [
    [200, 'bus', 'coach'],
    [101, 'rail', 'high_speed'],
    [106, 'rail', 'regional_dmu'],
    [710, 'bus', 'double_decker'],
  ])
    assert.equal(resolveTransit(types, { routeType, mode }).model, model);
  // A type the table lacks falls back to the mode.
  assert.equal(
    resolveTransit(types, { routeType: 300, mode: 'rail' }).model,
    'commuter_emu',
  );
});

test('transit specs: rail category and mode, then route type, then mode, then the default', () => {
  assert.deepEqual(resolveTransit(types, { railCategory: 'national' }), {
    model: 'intercity',
    length: types.transit.rail.national.rail[1],
  });
  assert.equal(
    resolveTransit(types, { railCategory: 'transit', railMode: 'metro' }).model,
    'metro',
  );
  assert.equal(
    resolveTransit(types, { railCategory: 'regional', railMode: 'tram' }).model,
    'light_rail',
  );
  assert.equal(resolveTransit(types, { routeType: 3 }).model, 'city_bus');
  assert.equal(resolveTransit(types, { routeType: '0' }).model, 'tram');
  assert.equal(resolveTransit(types, { routeType: 109 }).model, 'commuter_emu');
  assert.equal(resolveTransit(types, { mode: 'subway' }).model, 'metro');
  assert.equal(resolveTransit(types, { mode: 'ferry' }).model, 'fast_ferry');
  assert.equal(
    resolveTransit(types, { mode: 'unknown' }).model,
    types.transit.default[0],
  );
  const tram = transitModelSpec(set, { mode: 'tram' });
  assert.equal(tram.tinted, true);
  assert.equal(tram.clearanceM, 0);
  assert.ok(Math.abs(tram.length - types.transit.modes.tram[1]) < 1e-9);
  assert.equal(
    transitModelSpec(set, { routeType: 12 }).elevationM,
    types.transit.elevation.monorail,
  );
  assert.equal(
    transitModelSpec(set, { mode: 'gondola' }).elevationM,
    types.transit.elevation.gondola,
  );
  assert.equal(transitModelSpec(set, { mode: 'ferry' }).tinted, false);
});

test('a train without a listed category draws its mode’s train, never the road default', () => {
  for (const railCategory of [null, undefined, '', 'suburban']) {
    for (const [railMode, model] of [
      ['rail', 'commuter_emu'],
      ['metro', 'metro'],
      ['tram', 'tram'],
      // A mode the Rail layer does not name is still plain rail.
      ['bus', 'commuter_emu'],
    ])
      assert.equal(
        resolveTransit(types, { railCategory, railMode }).model,
        model,
        `${railCategory}/${railMode}`,
      );
  }
  assert.deepEqual(
    resolveTransit(types, { railCategory: null, railMode: 'rail' }),
    {
      model: 'commuter_emu',
      length: types.transit.modes.rail[1],
    },
  );
  assert.equal(
    transitModelSpec(set, { railCategory: null, railMode: 'metro' }).model,
    'metro',
  );
  // A listed category still picks its own model.
  assert.equal(
    resolveTransit(types, { railCategory: 'national', railMode: 'rail' }).model,
    'intercity',
  );
  // A Transit vehicle (no rail mode) keeps the Transit fallbacks.
  assert.equal(resolveTransit(types, {}).model, types.transit.default[0]);
  assert.equal(resolveTransit(types, { mode: 'bus' }).model, 'city_bus');
});

test('a model missing from the catalog falls back to the default of its kind', () => {
  const thin = {
    catalog: { ...catalog },
    types: {
      ...types,
      aircraft: { ...types.aircraft, XXXX: ['no_such_model', 20] },
    },
  };
  assert.equal(
    aircraftModelSpec(thin, { typeCode: 'XXXX' }).model,
    types.default_aircraft[0],
  );
});

const ANCHORED = Object.entries(catalog).filter(([, entry]) =>
  ['aircraft', 'helicopters', 'other'].includes(entry.category),
);

test('every aircraft-layer model has a trail anchor on its real aft-belly hull', async () => {
  assert.deepEqual(
    new Set(Object.keys(FLEET_TRAIL_ANCHORS)),
    new Set(ANCHORED.map(([name]) => name)),
    're-run scripts/measure-fleet-trail-anchors.mjs',
  );
  for (const [name, entry] of ANCHORED) {
    const mesh = await fleetMesh(path.join(DIR, entry.file));
    const { min, max } = vertexBounds(mesh.verts);
    const anchor = FLEET_TRAIL_ANCHORS[name];
    // On the hull, not in the air beside it.
    const offHull = distanceToSurface(anchor, mesh.verts, mesh.tris);
    assert.ok(
      offHull <= 1e-3,
      `${name}: trail anchor is ${offHull.toFixed(4)} m off the hull`,
    );
    // Aft of the middle, so the head segment does not run into the body.
    assert.ok(
      anchor[0] > (min[0] + max[0]) / 2,
      `${name}: trail anchor is not aft`,
    );
    // Nothing of the centreline hangs lower at or behind its station.
    const lowest = centrelineSegments(mesh.verts, mesh.tris)
      .flat()
      .filter((p) => p[0] >= anchor[0] - 1e-3)
      .reduce((low, p) => Math.min(low, p[1]), Infinity);
    assert.ok(
      anchor[1] <= lowest + 1e-3,
      `${name}: trail anchor is above the hull aft of it`,
    );
    assert.equal(anchor[2], 0, `${name}: trail anchor is off the centreline`);
    // And it is the construction, re-derived.
    const measured = measuredTrailAnchor(mesh);
    for (const axis of [0, 1])
      assert.ok(
        Math.abs(anchor[axis] - measured[axis]) <= 1e-3,
        `${name} axis ${axis}: table ${anchor[axis]} vs measured ${measured[axis].toFixed(4)}`,
      );
  }
});

test('catalog bounds match the GLBs they describe', async () => {
  for (const [name, entry] of Object.entries(catalog)) {
    const { min, max } = vertexBounds(
      (await fleetMesh(path.join(DIR, entry.file))).verts,
    );
    // The catalog is Z up (glTF Y), glTF Z across.
    const tolerance = 0.01 * Math.max(1, entry.length);
    assert.ok(Math.abs(min[0] - entry.min[0]) <= tolerance, `${name} min x`);
    assert.ok(Math.abs(max[0] - entry.max[0]) <= tolerance, `${name} max x`);
    assert.ok(Math.abs(min[1] - entry.min[2]) <= tolerance, `${name} min up`);
    assert.ok(
      Math.abs(-min[1] - entry.clearance) <= tolerance,
      `${name} clearance`,
    );
    assert.ok(
      Math.abs(max[2] - min[2] - (entry.max[1] - entry.min[1])) <= tolerance,
      `${name} beam`,
    );
  }
});

test('the model set loads once, every GLB up front, shared by every layer', async () => {
  resetFleetModelSet();
  const requested = [];
  const fetchImpl = async (url) => {
    requested.push(url);
    const file = path.join(ROOT, 'public', url.replace(/^\/app/, ''));
    if (!fs.existsSync(file)) return { ok: false, status: 404 };
    const bytes = fs.readFileSync(file);
    return {
      ok: true,
      json: async () => JSON.parse(bytes.toString('utf8')),
      arrayBuffer: async () =>
        bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ),
    };
  };
  const resolveAsset = (url) => `/app${url}`;
  const [first, second] = await Promise.all([
    loadFleetModelSet({ resolveAsset, fetchImpl }),
    loadFleetModelSet({ resolveAsset, fetchImpl }),
  ]);
  assert.equal(first, second);
  assert.equal(fleetModelSet(), first);
  assert.equal(first.bytes.size, Object.keys(catalog).length);
  assert.equal(requested.length, Object.keys(catalog).length + 2);
  assert.ok(requested.every((url) => url.startsWith('/app/models/fleet/')));
  assert.ok(first.totalBytes > 0 && Number.isFinite(first.loadMs));
  await loadFleetModelSet({ resolveAsset, fetchImpl });
  assert.equal(requested.length, Object.keys(catalog).length + 2);
  resetFleetModelSet();
});

test('a kept spec is made again when its catalog entry is replaced or changed, or its elevation moves', () => {
  const own = structuredClone({ catalog, types });
  const name = 'tug';
  const first = fleetModelSpec(own, name, 30, { beam: 9 });
  assert.equal(fleetModelSpec(own, name, 30, { beam: 9 }), first, 'kept');
  own.catalog[name] = { ...own.catalog[name], file: 'tug-2.glb' };
  const replaced = fleetModelSpec(own, name, 30, { beam: 9 });
  assert.notEqual(replaced, first);
  assert.equal(replaced.url, `${FLEET_MODEL_BASE}tug-2.glb`);
  own.catalog[name].clearance += 1;
  const changed = fleetModelSpec(own, name, 30, { beam: 9 });
  assert.notEqual(changed, replaced);
  assert.deepEqual(
    changed,
    fleetModelSpec(structuredClone(own), name, 30, { beam: 9 }),
  );
  own.types.transit ??= {};
  own.types.transit.elevation = { ...own.types.transit.elevation, [name]: 7 };
  assert.equal(fleetModelSpec(own, name, 30, { beam: 9 }).elevationM, 7);
  // A fixed mark's spec follows the spec it is made from.
  const aid = vesselModelSpec(own, { type: 'Buoy', mmsi: 992351000 });
  assert.equal(aid.fixed, true);
  own.catalog[aid.model] = { ...own.catalog[aid.model], file: 'buoy-2.glb' };
  const aidAgain = vesselModelSpec(own, { type: 'Buoy', mmsi: 992351000 });
  assert.equal(aidAgain.url, `${FLEET_MODEL_BASE}buoy-2.glb`);
  assert.equal(aidAgain.fixed, true);
});

test('specs asked for again stay kept while many more are asked for once', () => {
  const own = structuredClone({ catalog, types });
  const hot = Array.from({ length: 200 }, (_, i) => 20 + i);
  const kept = hot.map((length) => fleetModelSpec(own, 'tug', length));
  // Far more one-off sizes than a set keeps, the hot ones asked for between.
  for (let i = 0; i < 12_000; i++) {
    fleetModelSpec(own, 'tug', 1000 + i / 8);
    if (i % 50 === 0)
      for (let k = 0; k < hot.length; k++)
        assert.equal(fleetModelSpec(own, 'tug', hot[k]), kept[k]);
  }
  for (let k = 0; k < hot.length; k++)
    assert.equal(
      fleetModelSpec(own, 'tug', hot[k]),
      kept[k],
      `${hot[k]} m kept`,
    );
});

test('a feed asking for more specs than a set keeps, in the same order over and over, finds nearly all', () => {
  const own = structuredClone({ catalog, types });
  // One more than a set keeps.
  const lengths = Array.from({ length: 4097 }, (_, i) => 20 + i / 16);
  for (const length of lengths) fleetModelSpec(own, 'tug', length);
  for (let pass = 0; pass < 3; pass++) {
    const before = lengths.map((length) => fleetModelSpec(own, 'tug', length));
    let found = 0;
    for (let i = 0; i < lengths.length; i++)
      if (fleetModelSpec(own, 'tug', lengths[i]) === before[i]) found++;
    assert.ok(found >= lengths.length - 4, `${found} of ${lengths.length}`);
  }
});
