import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchPublicFile } from '../../testSupport/fleetGlb.mjs';
import { loadFleetModelSet } from '../../data/fleetModels.js';
import { contactModelSpecs } from './modelSpec.js';
import { createRendering } from './rendering.js';

/** A few bytes standing for a GLB: specs never read them. */
const GLB = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0]).buffer;

const CONTACT_MODELS = Object.freeze({
  glider9: {
    gltf: GLB,
    lengthM: 17,
    clearanceM: 1.5,
    icon: { svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' },
    clip: 'run',
    colour: true,
  },
});

/** The flights layer's rendering part, given the layer's contact models. */
function rendering(contactModels = CONTACT_MODELS) {
  const flightState = {
    _specCache: new Map(),
    records: { data: new Map() },
  };
  return createRendering({
    flightState,
    services: {
      militaryRegistry: { isMilitaryIcao: () => false },
      aircraftPresentation: { tr3bIconKind: (_, kind) => kind },
      focus: {},
    },
    parts: {},
    layer: {},
    resolveAsset: (url) => url,
    contactModels,
  });
}

test('a contact model’s spec draws it as built, from its own bytes', () => {
  const spec = contactModelSpecs(CONTACT_MODELS).get('glider9');
  assert.equal(spec.contactModel, 'glider9');
  assert.equal(spec.model, null);
  assert.equal(spec.scale, 1);
  assert.deepEqual(spec.scaleXYZ, [1, 1, 1]);
  assert.equal(spec.length, 17);
  assert.equal(spec.nativeRadiusM, 8.5);
  assert.equal(spec.clearanceM, 1.5);
  assert.equal(spec.bellyM, 1.5);
  assert.ok(spec.gltf instanceof Uint8Array);
  assert.equal(spec.gltf.buffer, GLB);
  assert.equal(spec.animation, 'run');
  assert.equal(spec.icon, CONTACT_MODELS.glider9.icon);
  assert.equal(spec.colour, true);
  assert.equal(typeof spec.url, 'string');
  assert.equal(spec.key, 'contact:glider9');
  assert.ok(Object.isFrozen(spec));
});

test('a contact model without a clip, icon or colour has none', () => {
  const spec = contactModelSpecs({
    plain: { gltf: GLB, lengthM: 4, clearanceM: 0 },
  }).get('plain');
  assert.equal(spec.animation, null);
  assert.equal(spec.icon, null);
  assert.equal(spec.colour, false);
});

test('an entry with no bytes or no length is refused', () => {
  assert.throws(() => contactModelSpecs({ bad: { lengthM: 3 } }), TypeError);
  assert.throws(
    () => contactModelSpecs({ bad: { gltf: GLB, lengthM: 0 } }),
    TypeError,
  );
  assert.equal(contactModelSpecs(undefined).size, 0);
});

test('a record’s model key selects the registered model at its built length', () => {
  const r = rendering();
  const spec = r._modelSpec({ model: 'glider9', typeCode: 'B738' });
  assert.deepEqual(spec, contactModelSpecs(CONTACT_MODELS).get('glider9'));
  assert.equal(spec.length, 17);
  assert.equal(spec.scale, 1);
  assert.equal(r._ownModelSpec({ model: 'glider9' }), spec);
  assert.equal(r._ownModelSpec({ typeCode: 'B738' }), null);
});

test('an unknown key falls back to the type’s model', async () => {
  await loadFleetModelSet({ fetchImpl: fetchPublicFile });
  const r = rendering();
  const typed = r._modelSpec({ typeCode: 'B738' });
  assert.ok(typed.model, 'the fleet set has loaded');
  assert.equal(r._modelSpec({ model: 'nothing', typeCode: 'B738' }), typed);
  assert.equal(r._ownModelSpec({ model: 'nothing' }), null);
  // A layer given no contact models draws every record by its type.
  assert.equal(
    rendering(null)._modelSpec({ model: 'glider9', typeCode: 'B738' }),
    typed,
  );
});

test('a contact model in its own colours is drawn untinted, whatever its state', () => {
  const r = rendering();
  const info = { model: 'glider9', emergency: { severity: 'emergency' } };
  assert.deepEqual(
    r._fleetBillboardColor('sim1', info),
    r._fleetBillboardColor('x', {}),
  );
  assert.notDeepEqual(
    r._fleetBillboardColor('sim2', { emergency: info.emergency }),
    r._fleetBillboardColor('x', {}),
  );
});

/** A small sheet of views: 2 frames of a 4-cell block, in colour. */
const SHEET = Object.freeze({
  image: '/test/glider-views.webp',
  cellPx: 16,
  columns: 4,
  rows: 3,
  ringStepDeg: 60,
  rings: [1, 2, 1],
  fill: 0.8,
  colour: true,
});

const VIEWED = Object.freeze({
  glider9: {
    ...CONTACT_MODELS.glider9,
    views: {
      id: 'glider-views',
      sheet: SHEET,
      subject: { first: 4, radiusM: 8, frames: { count: 2, fps: 5 } },
    },
  },
});

test('a contact model’s views: its sheet to register, a ref for each frame, its quad’s true size', () => {
  const spec = contactModelSpecs(VIEWED).get('glider9');
  const { views } = spec;
  assert.equal(views.id, 'glider-views');
  assert.equal(views.sheet.image, SHEET.image);
  assert.equal(views.sheet.colour, true);
  assert.equal(views.fps, 5);
  assert.equal(views.still, 1, 'the middle frame of two');
  assert.deepEqual(
    views.refs.map((ref) => ref.first),
    [4, 8],
    'each frame a block of four cells on',
  );
  for (const ref of views.refs) {
    assert.equal(ref.views, 'glider-views');
    assert.equal(ref.fallback, CONTACT_MODELS.glider9.icon);
    assert.equal(ref.upright, true);
    assert.ok(Object.isFrozen(ref));
  }
  // The subject spans `fill` of its cell: the quad is 2 * radius / fill.
  assert.equal(views.sizeM, 20);
  assert.ok(Object.isFrozen(views));
});

test('a contact model’s views are checked: a known layout, a block that fits', () => {
  const broken = (views) => ({
    glider9: {
      ...VIEWED.glider9,
      views: { ...VIEWED.glider9.views, ...views },
    },
  });
  assert.throws(() => contactModelSpecs(broken({ id: '' })), TypeError);
  assert.throws(
    () => contactModelSpecs(broken({ sheet: { ...SHEET, rings: [2] } })),
    TypeError,
  );
  assert.throws(
    () =>
      contactModelSpecs(
        broken({ subject: { first: 8, frames: { count: 2, fps: 5 } } }),
      ),
    /run past its sheet/,
  );
  // A grey sheet for a contact in its own colours is drawn in colour too.
  const grey = contactModelSpecs(
    broken({ sheet: { ...SHEET, colour: undefined } }),
  ).get('glider9');
  assert.equal(grey.views.sheet.colour, true);
  // No frames: one view, frame 0; no radius: the model's length.
  const single = contactModelSpecs(broken({ subject: { first: 0 } })).get(
    'glider9',
  );
  assert.equal(single.views.refs.length, 1);
  assert.equal(single.views.still, 0);
  assert.equal(single.views.sizeM, 17);
});
