import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  AIRCRAFT_VIEW_EDGE_SHRINK,
  AIRCRAFT_VIEW_FILL,
  VEHICLE_SPRITE_FILL,
  aircraftViewFrame,
  aircraftViewQuadDiameterM,
  aircraftViewRef,
  registerAircraftViews,
  AIRCRAFT_VIEWS,
} from './aircraftViews.js';
import {
  aircraftIcon,
  FLEET_ICON_PX,
  ROTOR_FRAMES,
  ROTOR_STILL_FRAME,
} from './aircraftIcons.js';
import { CLASS_MODELS } from './fleetModels.js';
import manifest from './aircraftViews.json' with { type: 'json' };

const STILL_KINDS = [
  'airliner',
  'widebody',
  'quadjet',
  'turboprop',
  'light',
  'glider',
  'fastjet',
  'bizjet',
  'uav',
];

test('every aircraft class draws its own block of the view sheet', () => {
  for (const kind of STILL_KINDS)
    assert.deepEqual(
      aircraftViewRef(kind),
      {
        views: AIRCRAFT_VIEWS.id,
        first: AIRCRAFT_VIEWS.subjects[kind],
        fallback: aircraftIcon(kind, FLEET_ICON_PX),
      },
      kind,
    );
  const firsts = STILL_KINDS.map((kind) => aircraftViewRef(kind).first);
  assert.equal(
    new Set(firsts).size,
    STILL_KINDS.length,
    'no two share a block',
  );
  assert.equal(
    aircraftViewRef('airliner'),
    aircraftViewRef('airliner'),
    'one ref per block, so an unchanged image writes nothing',
  );
  assert.ok(Object.isFrozen(aircraftViewRef('airliner')));
});

test('a helicopter draws the block of its rotor frame, the still frame by default', () => {
  for (let frame = 0; frame < ROTOR_FRAMES; frame++) {
    const ref = aircraftViewRef('helicopter', frame);
    assert.equal(
      ref.first,
      AIRCRAFT_VIEWS.subjects.helicopter + frame * AIRCRAFT_VIEWS.frames,
      `frame ${frame}: the subject's blocks follow one another`,
    );
    assert.equal(
      ref.fallback,
      aircraftIcon('helicopter', FLEET_ICON_PX, frame),
      `its fallback is the glyph of rotor frame ${frame}`,
    );
  }
  assert.equal(
    aircraftViewRef('helicopter').fallback,
    aircraftIcon('helicopter', FLEET_ICON_PX, ROTOR_STILL_FRAME),
  );
  const still =
    AIRCRAFT_VIEWS.subjects.helicopter +
    ROTOR_STILL_FRAME * AIRCRAFT_VIEWS.frames;
  for (const frame of [undefined, -1, 3, 1.5, NaN])
    assert.equal(aircraftViewRef('helicopter', frame).first, still, `${frame}`);
});

test("every rotor frame of a helicopter's view is framed by the helicopter's own model", () => {
  // Each frame's box is sized from the model this names, so a frame named by
  // another subject (or none) made the box change shape as the rotor turned.
  const still = aircraftViewFrame(aircraftViewRef('helicopter'));
  assert.equal(still.name, 'generic_heli');
  for (let frame = 0; frame < ROTOR_FRAMES; frame++)
    assert.deepEqual(
      aircraftViewFrame(aircraftViewRef('helicopter', frame)),
      still,
      `rotor frame ${frame}`,
    );
  // The subject after the helicopter's frames keeps its own.
  assert.equal(aircraftViewFrame(aircraftViewRef('vehicle'))?.name, 'car');
});

test('the TR-3B, ground stations and unknown kinds have no views', () => {
  for (const kind of ['tr3b', 'tr3bHot', 'station', 'jet', '', undefined])
    assert.equal(aircraftViewRef(kind), null, String(kind));
  assert.equal(
    aircraftViewRef('airliner', 1).first,
    0,
    'a frame means nothing to a fixed wing',
  );
});

test('the sheet is registered once per draw port, only with the capability', () => {
  const calls = [];
  const port = { views: (id, sheet) => calls.push([id, sheet]) };
  const caps = new Set(['viewSheets']);
  assert.equal(registerAircraftViews(port, new Set()), false);
  assert.equal(registerAircraftViews(port, null), false);
  assert.equal(calls.length, 0, 'nothing registered without the capability');
  assert.equal(registerAircraftViews(port, caps), true);
  assert.equal(registerAircraftViews(port, caps), true);
  assert.deepEqual(calls, [[AIRCRAFT_VIEWS.id, AIRCRAFT_VIEWS.sheet]]);
  const other = { views: (id) => calls.push([id]) };
  assert.equal(registerAircraftViews(other, caps), true);
  assert.equal(calls.length, 2, 'a second port registers its own');
  assert.equal(
    registerAircraftViews({}, caps),
    false,
    'a port without views()',
  );
  assert.equal(registerAircraftViews(null, caps), false);
});

test('the sheet is registered with its image resolved as the layer resolves its assets', () => {
  const calls = [];
  const port = { views: (id, sheet) => calls.push([id, sheet]) };
  const caps = new Set(['viewSheets']);
  registerAircraftViews(port, caps, (url) => `https://cdn.example/app${url}`);
  assert.equal(calls.length, 1);
  const [id, sheet] = calls[0];
  assert.equal(id, AIRCRAFT_VIEWS.id);
  assert.equal(
    sheet.image,
    'https://cdn.example/app/sprites/aircraft-views.webp',
  );
  assert.equal(
    sheet.halfImage,
    'https://cdn.example/app/sprites/aircraft-views-half.webp',
  );
  assert.deepEqual(
    {
      ...sheet,
      image: AIRCRAFT_VIEWS.sheet.image,
      halfImage: AIRCRAFT_VIEWS.sheet.halfImage,
    },
    { ...AIRCRAFT_VIEWS.sheet },
    'the layout as it is',
  );
});

test('each class is baked from the model it is drawn with up close', () => {
  const unmatched = [];
  for (const [name, { model }] of Object.entries(manifest.subjects)) {
    const kind = name.replace(/\d+$/, '');
    if (!(kind in CLASS_MODELS)) {
      unmatched.push(name);
      continue;
    }
    assert.equal(
      model.replace(/^.*\//, '').replace(/\.glb$/, ''),
      CLASS_MODELS[kind],
      name,
    );
  }
  // Airliner has no class model: each airliner type draws its own, so the
  // sheet stands them all in with the A320, the most common. An airport
  // vehicle is a fire truck, tug, van or car by its callsign; the sheet
  // draws them all as the car, the model a vehicle takes by default.
  assert.deepEqual(unmatched, ['airliner', 'vehicle']);
});

test('aircraftViewQuadDiameterM matches real aircraft length without nativeRadiusM box oversize', () => {
  assert.equal(AIRCRAFT_VIEW_FILL, manifest.fill);
  const catalog = JSON.parse(
    readFileSync(
      new URL('../../public/models/fleet/catalog.json', import.meta.url),
      'utf8',
    ),
  );
  // Every still kind's visual subject length matches its baked model's catalog
  // length within ±2% (eliminating the 1.10-1.40x nativeRadiusM box-corner oversize).
  const stillKinds = Object.keys(manifest.subjects).filter(
    (k) => !k.startsWith('helicopter'),
  );
  for (const kind of stillKinds) {
    const subj = manifest.subjects[kind];
    const modelName = subj.model.split('/').pop().replace('.glb', '');
    const cat = catalog[modelName];
    assert.ok(cat, `${kind} catalog entry exists`);
    const trueSizeM = aircraftViewQuadDiameterM(
      kind,
      {
        url: `/models/fleet/${subj.model}`,
        length: cat.length,
        nativeRadiusM: 999, // must be ignored in favor of baked radiusM + length ratio
        scale: 1,
      },
      { view: true },
    );
    const subjectLengthGeom =
      (trueSizeM / AIRCRAFT_VIEW_EDGE_SHRINK) *
      AIRCRAFT_VIEW_FILL *
      (subj.lengthM / (2 * subj.radiusM));
    assert.ok(
      Math.abs(subjectLengthGeom - cat.length) / cat.length < 1e-6,
      `${kind}: geometry length matches catalog (${subjectLengthGeom.toFixed(3)} vs ${cat.length})`,
    );
    // Including the 1.8 cell-px dark outline halo, visual length matches within ±2%.
    const visualLength =
      trueSizeM *
      ((manifest.cellPx * AIRCRAFT_VIEW_FILL + 1.8) / manifest.cellPx) *
      (subj.lengthM / (2 * subj.radiusM));
    assert.ok(
      Math.abs(visualLength - cat.length) / cat.length <= 0.02,
      `${kind}: visual length (${visualLength.toFixed(2)} m) within ±2% of ${cat.length} m`,
    );
  }

  // Proxy airframe (54.9 m B763 drawn with 62.8 m B789 widebody sprite) scales
  // by length ratio to ~59.1 m instead of inflating to 80.3 m.
  const b763Quad = aircraftViewQuadDiameterM('widebody', {
    url: '/models/fleet/aircraft/b763.glb',
    length: 54.9,
    nativeRadiusM: 36.9,
    scale: 1,
  });
  assert.ok(
    b763Quad > 57 && b763Quad < 62,
    `B763 proxy quad is ~59.1 m (got ${b763Quad.toFixed(2)} m)`,
  );

  // Fallback before fleet model set loads uses manifest radiusM directly.
  const a320Fallback = aircraftViewQuadDiameterM('airliner', {
    url: null,
    length: 0,
    nativeRadiusM: 26.42,
    scale: 1,
  });
  assert.ok(
    Math.abs(
      a320Fallback -
        ((2 * manifest.subjects.airliner.radiusM) / AIRCRAFT_VIEW_FILL) *
          AIRCRAFT_VIEW_EDGE_SHRINK,
    ) < 1e-6,
  );

  // Helicopters map to their one subject; airport vehicles (ZVEH) compensate for
  // the ~0.89 van glyph body fill so visual length matches real car length.
  assert.ok(aircraftViewQuadDiameterM('helicopter') > 14);
  const zvehCar = aircraftViewQuadDiameterM('vehicle', {
    url: '/models/fleet/other/car.glb',
    length: 4.62,
    nativeRadiusM: 2.6,
    scale: 1,
  });
  assert.ok(
    Math.abs(zvehCar * VEHICLE_SPRITE_FILL - 4.62) < 1e-6,
    `ZVEH car visual length matches 4.62 m (quad=${zvehCar.toFixed(3)} m)`,
  );
  const vehFallback = aircraftViewQuadDiameterM('vehicle');
  assert.ok(
    Math.abs(vehFallback * VEHICLE_SPRITE_FILL - 5) < 1e-6,
    `ZVEH fallback visual length matches 5 m (quad=${vehFallback.toFixed(3)} m)`,
  );

  // Symbolic-only kinds stay at 0 (no true-size takeover).
  assert.equal(aircraftViewQuadDiameterM('station'), 0);
  assert.equal(aircraftViewQuadDiameterM('tr3b'), 0);
  assert.equal(aircraftViewQuadDiameterM('tr3bHot'), 0);
});

test('a class drawn as the default jet is sized by the airliner sprite it shows', () => {
  const spec = { url: 'model.glb', length: 36 };
  const airliner = aircraftViewQuadDiameterM('airliner', spec);
  assert.ok(airliner > 0);
  for (const kind of ['regionaljet', 'balloon', 'unknown']) {
    assert.equal(aircraftViewQuadDiameterM(kind, spec), airliner, kind);
  }
});
