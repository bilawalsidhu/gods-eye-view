import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAircraftModels,
  paceSpanMs,
  partsAltitudeM,
} from './aircraftModelLayer.js';
import { fakeDrawPort } from '../testSupport/fakeDrawPort.mjs';
import { bindRenderer } from '../render/rendererOf.js';
import { fromDegrees } from '../geo/ellipsoid.js';
import { createScreenSpeed, paceHzForSpeed } from '../renderPace.js';
import * as flightsPolicy from '../layers/flights/policy.js';

// The flights layer's own model policy: its radii, ceiling and caps.
const POLICY = {
  ...flightsPolicy,
  MODEL_MAX: 40,
  MODEL_HEADING_OFFSET_DEG: 0,
};

/** The eye's height (m): 1 km above the contacts. */
const EYE_M = 11_000;

const SPEC = {
  url: 'plane.glb',
  scale: 1,
  bellyM: 3,
  nativeRadiusM: 20,
  blendAmount: 0.9,
};

/**
 * A fleet of airborne contacts at `positions` (icao → ECEF), drawn by a
 * models layer over a fake draw port whose fleet set can be told to fail a
 * write. The eye sits at `eyeM`, by default 1 km above them (`EYE_M`).
 */
function fleetFixture(
  positions,
  {
    eyeM = EYE_M,
    trackedRegime = false,
    isTr3b = () => false,
    policy = POLICY,
    spec = SPEC,
  } = {},
) {
  const base = fakeDrawPort();
  const removes = [];
  let failNextUpsert = false;
  const draw = {
    ...base,
    models(spec) {
      const set = base.models(spec);
      return {
        ...set,
        get show() {
          return set.show;
        },
        set show(value) {
          set.show = value;
        },
        id: set.id,
        upsert(items) {
          if (failNextUpsert && spec.id.includes('-models:')) {
            failNextUpsert = false;
            throw new Error('simulated write failure');
          }
          return set.upsert(items);
        },
        remove(ids) {
          removes.push([...ids]);
          return set.remove(ids);
        },
      };
    },
  };
  let eye = fromDegrees(-97.71, 30.21, eyeM);
  const viewer = {};
  bindRenderer(viewer, {
    draw,
    camera: {
      pose: () => ({
        position: eye,
        direction: { x: 0, y: 0, z: -1 },
        up: { x: 0, y: 1, z: 0 },
        right: { x: 1, y: 0, z: 0 },
        fovy: Math.PI / 3,
        aspectRatio: 1,
        height: eyeM,
      }),
    },
  });
  const shown = new Map([...positions.keys()].map((id) => [id, true]));
  let alphaOf = 1;
  let focusOf = 1;
  const unseenIds = new Set();
  const icons = {
    show: true,
    setId: 'flights-icons:1',
    ids: () => [...positions.keys()],
    has: (id) => positions.has(id),
    position: (id) => positions.get(id),
    positionAt: (id) => positions.get(id),
    course: () => 90,
    alpha: () => alphaOf,
    focus: () => focusOf,
    setShown: (id, value) => shown.set(id, value),
    unseen: (id) => unseenIds.has(id),
    flush() {},
  };
  const state = {
    _viewer: viewer,
    _icons: icons,
    _models: new Map(),
    _modelSets: null,
    _trackedIcao: null,
    _trackedModel: null,
    _models3dEnabled: true,
    _models3dMode: 'proximity',
    _cockpitContactMode: false,
    _irBoost: false,
    _lastFleetTickMs: 0,
    _lastModelCapWarnMs: 0,
    records: {
      data: new Map(
        [...positions.keys()].map((id) => [id, { klass: 'airliner' }]),
      ),
    },
  };
  let now = 1_000_000;
  let iconRecedeSyncs = 0;
  const replanViews = [];
  const parts = {
    icons: {
      _displayMs: () => now,
      _syncImageSwitch() {},
      _replanExpired(_t, view) {
        replanViews.push(view);
      },
      _focusIcons() {},
      _occluder: () => null,
      _aboveHorizon: () => true,
      _syncRecede() {
        iconRecedeSyncs += 1;
      },
    },
    motion: {
      _displayTimeAt: () => null,
      _trackedDisplayPosition: (id) => positions.get(id) ?? null,
      _trackedDisplayCourse: () => 90,
    },
    tracking: {
      _refreshCockpitNearContacts() {},
      // Opted in: the layer's own rule (tracking.js), the fleet pass's
      // eligibility under the fleet's regime.
      _trackedModelRegimeActive: () =>
        trackedRegime &&
        Boolean(state._trackedIcao) &&
        state._trackedModelEligible === true &&
        models._modelRegimeActive(),
    },
  };
  /** Whether the frame under way is an update frame (renderGovernor.js). */
  const frame = { update: true };
  const models = createAircraftModels({
    state,
    services: {
      render: { isUpdateFrame: () => frame.update },
      aircraftPresentation: { isTr3b },
      camera: { trackedModelScaleForPixelCap: ({ baseScale }) => baseScale },
      focus: { focusNowMs: () => now, getFocusTarget: () => null },
    },
    parts,
    resolveAsset: (url) => url,
    logLabel: 'Test',
    setPrefix: 'flights',
    policy,
    // A spec, or the spec of a contact's record.
    modelSpec: typeof spec === 'function' ? spec : () => spec,
    modelColor: () => ({ red: 1, green: 1, blue: 1, alpha: 1 }),
  });
  models._createModelSets(viewer);
  const fleetId = models._modelSetIds()[0];
  return {
    models,
    state,
    parts,
    frame,
    draw: base,
    fleet: () => base.set(fleetId),
    fleetId,
    removes,
    shown,
    failNextUpsert: () => (failNextUpsert = true),
    /** How often the icons were told to recede by the tuning as it is now. */
    iconRecedeSyncs: () => iconRecedeSyncs,
    /** The camera each fleet tick re-planned the icons with. */
    replanViews,
    get eye() {
      return eye;
    },
    /** Move the camera's eye, keeping where it looks. */
    moveEye(position) {
      eye = position;
    },
    /** The set the tracked model draws in. */
    tracked: () => base.set(models._modelSetIds()[1]),
    trackedId: () => models._modelSetIds()[1],
    /** Mark a contact as not there yet at the time drawn, or there again. */
    setUnseen(id, value) {
      if (value) unseenIds.add(id);
      else unseenIds.delete(id);
    },
    /** The icons' alpha and focus the fleet models take. */
    look(alpha, focus) {
      alphaOf = alpha;
      focusOf = focus;
    },
    /** One fleet tick, past the tick interval. */
    tick() {
      now += 1000;
      models._fleetTick();
    },
  };
}

// About 0.5 km apart, within 2 km of the eye.
const near = (k) => fromDegrees(-97.71 + k * 0.005, 30.21, 10_000);
/** A contact at the eye's height, `m` metres north of it. */
const north = (m) => fromDegrees(-97.71, 30.21 + m / 110_850, EYE_M);
const far = (k) => fromDegrees(-90 + k * 0.01, 30.21, 10_000);

test('the fleet tick hands contacts to ready models and back without a gap', () => {
  const positions = new Map([
    ['a1', near(1)],
    ['a2', near(2)],
  ]);
  const f = fleetFixture(positions);
  f.tick();
  assert.deepEqual([...f.fleet().items.keys()].sort(), ['a1', 'a2']);
  assert.equal(
    f.shown.get('a1'),
    true,
    'icons carry contacts until models load',
  );
  f.draw.ready(f.fleetId, 'a1');
  f.tick();
  assert.equal(f.shown.get('a1'), false, 'a ready, placed model takes over');
  assert.equal(f.fleet().items.get('a1').show, true);
  assert.equal(
    f.shown.get('a2'),
    true,
    'a model still loading leaves its icon',
  );
});

test('contacts leaving the model band are released in one write', () => {
  const positions = new Map([
    ['a1', near(1)],
    ['a2', near(2)],
    ['a3', near(3)],
  ]);
  const f = fleetFixture(positions);
  f.tick();
  for (const id of ['a1', 'a2', 'a3']) f.draw.ready(f.fleetId, id);
  f.tick();
  positions.set('a2', far(2));
  positions.set('a3', far(3));
  f.removes.length = 0;
  f.tick();
  assert.deepEqual(
    f.removes,
    [['a2', 'a3']],
    'one remove for every evicted model',
  );
  assert.deepEqual([...f.fleet().items.keys()], ['a1']);
  assert.equal(
    f.shown.get('a2'),
    true,
    'a released model hands back to its icon',
  );
  assert.equal(f.shown.get('a3'), true);
});

test('a failed fleet write leaves the icons in charge and is sent again', () => {
  const positions = new Map([['a1', near(1)]]);
  const f = fleetFixture(positions);
  f.tick();
  f.draw.ready(f.fleetId, 'a1');
  const realWarn = console.warn;
  console.warn = () => {};
  try {
    f.failNextUpsert();
    f.tick();
  } finally {
    console.warn = realWarn;
  }
  assert.equal(f.shown.get('a1'), true, 'the contact keeps its icon');
  assert.equal(
    f.fleet().items.get('a1').show,
    false,
    'the set still has the hidden model',
  );
  assert.equal(f.models._modelOwnsVisual('a1'), false);
  f.tick();
  assert.equal(
    f.fleet().items.get('a1').show,
    true,
    'the next tick sends it again',
  );
  assert.equal(f.shown.get('a1'), false);
});

test('a fleet model whose load failed is loaded again after a wait, not before', () => {
  const positions = new Map([['a1', near(1)]]);
  const f = fleetFixture(positions);
  const realNow = Date.now;
  let clock = 50_000_000;
  Date.now = () => clock;
  try {
    f.tick();
    const writes = f.fleet().writes;
    clock += 60_000;
    f.tick();
    assert.equal(
      f.fleet().writes,
      writes,
      'a model still loading is not rewritten, however long it takes',
    );
    f.draw.loadFailed(f.fleetId, 'a1');
    f.removes.length = 0;
    clock += 4_999;
    f.tick();
    assert.deepEqual(f.removes, [], 'not before the wait');
    assert.equal(f.shown.get('a1'), true, 'the icon carries the contact');
    clock += 1;
    f.tick();
    assert.deepEqual(f.removes, [['a1']], 'removed once the wait is over');
    assert.ok(f.fleet().items.has('a1'), 'and added again in the same tick');
    assert.equal(f.state._models.get('a1').failedAt, 0);
    assert.equal(f.state._models.get('a1').ready, false, 'a fresh load');
    f.removes.length = 0;
    clock += 60_000;
    f.tick();
    assert.deepEqual(f.removes, [], 'tried again only after another failure');
    // A renderer's own retry that loads before the layer's: nothing is due.
    f.draw.loadFailed(f.fleetId, 'a1');
    f.draw.ready(f.fleetId, 'a1');
    clock += 60_000;
    f.tick();
    assert.deepEqual(f.removes, [], 'a model that loaded is not tried again');
    assert.equal(
      f.shown.get('a1'),
      false,
      'the model takes over once it loads',
    );
  } finally {
    Date.now = realNow;
  }
});

test('fleet model alpha is worked out once a fleet tick from the camera then, as base × max(floor, focus × haze); the IR boost draws full strength', async () => {
  const {
    aircraftTreatmentAlpha,
    setAircraftRecessionParams,
    resetAircraftRecessionParams,
  } = await import('./aircraftRecession.js');
  const position = near(1);
  const f = fleetFixture(new Map([['a1', position]]));
  assert.equal(f.fleet().spec.recede ?? null, null, 'the set does not recede');
  const eye = fromDegrees(-97.71, 30.21, EYE_M);
  const expected = (focusFactor) =>
    aircraftTreatmentAlpha({
      baseAlpha: 0.8,
      focusFactor,
      cameraDistanceM: Math.hypot(
        eye.x - position.x,
        eye.y - position.y,
        eye.z - position.z,
      ),
      cameraHeightM: EYE_M,
    });
  try {
    // Recede from the eye on, so the haze is not 1 here.
    setAircraftRecessionParams({ startLimbRatio: 0, alphaFloor: 0.05 });
    f.look(0.8, 0.5);
    f.tick();
    f.draw.ready(f.fleetId, 'a1');
    f.tick();
    const item = f.fleet().items.get('a1');
    assert.equal(item.tint[3], expected(0.5), 'the tint carries it all');
    assert.equal(item.focus ?? 1, 1, 'with no focus for the set to compose');
    // A frame inside the fleet interval writes nothing, whatever changed.
    f.look(0.8, 0.25);
    f.models._fleetTick();
    assert.equal(f.fleet().items.get('a1').tint[3], item.tint[3]);
    f.tick();
    assert.equal(
      f.fleet().items.get('a1').tint[3],
      expected(0.25),
      'the next tick takes it',
    );
  } finally {
    resetAircraftRecessionParams();
  }
  f.state._irBoost = true;
  f.models._reloadModelsForIrBoost();
  f.tick();
  assert.equal(f.fleet().items.get('a1').tint[3], 1, 'boosted: full strength');
});

test('a tuning change reaches the icons on the next frame, icons shown or not', async () => {
  const f = fleetFixture(new Map([['a1', near(1)]]));
  f.state._icons.show = false;
  const before = f.iconRecedeSyncs();
  f.models._fleetTick();
  assert.ok(f.iconRecedeSyncs() > before, 'the icons are told');
});

test('the fleet does its own work on update frames only, while the map draws every frame', () => {
  const f = fleetFixture(new Map([['a1', near(1)]]));
  const before = f.iconRecedeSyncs();
  f.frame.update = false;
  f.models._fleetTick();
  f.models._updateTrackedModel();
  assert.equal(f.iconRecedeSyncs(), before, 'nothing between update frames');
  f.frame.update = true;
  f.models._fleetTick();
  assert.equal(f.iconRecedeSyncs(), before + 1, 'an update frame');
});

test('a contact not there yet at the time drawn has its fleet model hidden, as one beyond the horizon', () => {
  const f = fleetFixture(new Map([['a1', near(1)]]));
  f.tick();
  f.draw.ready(f.fleetId, 'a1');
  f.tick();
  assert.equal(f.fleet().items.get('a1').show, true, 'drawn while there');
  f.setUnseen('a1', true);
  f.tick();
  assert.equal(f.fleet().items.get('a1').show, false, 'hidden while unseen');
  f.setUnseen('a1', false);
  f.tick();
  f.tick();
  assert.equal(f.fleet().items.get('a1').show, true, 'drawn again');
});

test('aircraft draw as models only within 3 km of the camera, in either mode', () => {
  for (const mode of ['proximity', 'all']) {
    const positions = new Map([
      ['inside', north(2_900)],
      ['outside', north(3_100)],
    ]);
    const f = fleetFixture(positions);
    f.state._models3dMode = mode;
    f.tick();
    for (const id of positions.keys())
      if (f.fleet().items.has(id)) f.draw.ready(f.fleetId, id);
    f.tick();
    assert.equal(f.shown.get('inside'), false, `${mode}: a model at 2.9 km`);
    assert.equal(f.fleet().items.get('inside').show, true);
    assert.equal(
      f.fleet().items.get('inside').environmentMap,
      false,
      `${mode}: no dynamic environment map`,
    );
    assert.equal(f.shown.get('outside'), true, `${mode}: an icon at 3.1 km`);
    assert.equal(f.fleet().items.has('outside'), false);
  }
});

test('a model is kept out to about 3.6 km, then its icon takes over', () => {
  const positions = new Map([['a1', north(2_000)]]);
  const f = fleetFixture(positions);
  f.tick();
  f.draw.ready(f.fleetId, 'a1');
  f.tick();
  assert.equal(f.shown.get('a1'), false, 'a model at 2 km');
  positions.set('a1', north(3_500));
  f.tick();
  assert.equal(f.shown.get('a1'), false, 'kept at 3.5 km');
  assert.equal(f.fleet().items.get('a1').show, true);
  positions.set('a1', north(3_700));
  f.tick();
  assert.equal(f.shown.get('a1'), true, 'released at 3.7 km');
  assert.equal(f.fleet().items.has('a1'), false);
  positions.set('a1', north(3_300));
  f.tick();
  assert.equal(
    f.fleet().items.has('a1'),
    false,
    'not taken again until it is back within 3 km',
  );
});

test('a camera high above the ground still models an aircraft within 3 km of it', () => {
  // A plane at 30 km with the camera 2 km above it: the altitude ceiling
  // sits above every contact's height plus the keep radius.
  const plane = fromDegrees(-97.71, 30.21, 30_000);
  const f = fleetFixture(new Map([['high', plane]]), { eyeM: 32_000 });
  f.tick();
  f.draw.ready(f.fleetId, 'high');
  f.tick();
  assert.equal(f.shown.get('high'), false, 'its model draws it');
  assert.equal(
    POLICY.MODEL_ALT_CEIL_M,
    POLICY.MODEL_HIGHEST_CONTACT_M + POLICY.MODEL_KEEP_M,
  );
});

test('with 3D off every contact stays an icon; on again, it is modelled', () => {
  for (const cockpit of [false, true]) {
    const f = fleetFixture(new Map([['a1', north(1_000)]]));
    // With no model drawn, the layer paces the loop by its icons' speed.
    Object.assign(f.state._icons, { shown: () => true, expires: () => null });
    f.state._cockpitContactMode = cockpit;
    f.state._models3dEnabled = false;
    f.tick();
    f.tick();
    assert.equal(f.fleet().items.has('a1'), false, `cockpit ${cockpit}`);
    assert.equal(f.shown.get('a1'), true, `cockpit ${cockpit}: icon shown`);
    f.state._models3dEnabled = true;
    f.tick();
    assert.equal(f.fleet().items.has('a1'), true, `cockpit ${cockpit}`);
  }
});

test('a converted TR-3B stays an icon and leaves the model slot to an ordinary contact', () => {
  const f = fleetFixture(
    new Map([
      ['conv', north(500)],
      ['plain', north(1_000)],
    ]),
    { isTr3b: (id) => id === 'conv', policy: { ...POLICY, MODEL_MAX: 1 } },
  );
  f.tick();
  f.draw.ready(f.fleetId, 'plain');
  f.tick();
  assert.equal(f.fleet().items.has('conv'), false);
  assert.equal(f.shown.get('conv'), true);
  assert.equal(f.fleet().items.get('plain')?.show, true);
  assert.equal(f.shown.get('plain'), false);
});

test('Cockpit only ever lowers the model cap', () => {
  const f = fleetFixture(new Map([['a1', north(1_000)]]));
  const caps = [];
  for (const mode of ['proximity', 'all']) {
    f.state._models3dMode = mode;
    for (const cockpit of [false, true]) {
      f.state._cockpitContactMode = cockpit;
      caps.push(f.models._modelCap());
    }
  }
  assert.deepEqual(caps, [40, 40, POLICY.MODEL_MAX_ALL, 60]);
});

test('a contact model is drawn from its own bytes, its animation looping, and the icon hands over to it', () => {
  const gltf = new Uint8Array([1, 2, 3]);
  const f = fleetFixture(new Map([['s1', near(1)]]), {
    spec: {
      ...SPEC,
      model: null,
      url: 'contact-models/glider9.glb',
      gltf,
      animation: 'run',
    },
  });
  f.tick();
  const item = f.fleet().items.get('s1');
  assert.equal(item.url, 'contact-models/glider9.glb');
  assert.equal(item.gltf, gltf);
  assert.equal(item.animation, 'run');
  assert.equal(item.scale, 1);
  f.draw.ready(f.fleetId, 's1');
  f.tick();
  assert.equal(f.shown.get('s1'), false);
  // A fleet model plays no animation.
  const g = fleetFixture(new Map([['a1', near(1)]]));
  g.tick();
  assert.equal('animation' in g.fleet().items.get('a1'), false);
});

test('a contact whose own model key changes, its type the same, is drawn with the new model', () => {
  const own = (key, animation) => ({
    ...SPEC,
    model: null,
    url: `contact-models/${key}.glb`,
    gltf: new Uint8Array([key.length]),
    animation,
    key: `contact:${key}`,
  });
  const specs = { glider9: own('glider9', 'run'), kite2: own('kite2', 'fly') };
  const f = fleetFixture(new Map([['s1', near(1)]]), {
    spec: (meta) => specs[meta?.model] ?? SPEC,
  });
  f.state.records.data.set('s1', { klass: 'airliner', model: 'glider9' });
  f.tick();
  assert.equal(f.fleet().items.get('s1').url, 'contact-models/glider9.glb');
  f.draw.ready(f.fleetId, 's1');
  f.tick();
  // The same type, another model of its own.
  f.state.records.data.set('s1', { klass: 'airliner', model: 'kite2' });
  f.models._syncModelToClass('s1');
  f.tick();
  const item = f.fleet().items.get('s1');
  assert.equal(item.url, 'contact-models/kite2.glb');
  assert.equal(item.animation, 'fly');
  assert.equal(item.gltf, specs.kite2.gltf);
});

test('models are drawn at their true size, with no minimum pixel size', () => {
  const f = fleetFixture(new Map([['a1', near(1)]]));
  f.tick();
  assert.equal(f.fleet().items.get('a1').minPixelSize ?? 0, 0);
});

test('the selected contact keeps a loaded, hidden fleet model that takes it back on deselect', () => {
  const positions = new Map([['a1', near(1)]]);
  const f = fleetFixture(positions);
  // Selected while an icon: the fleet pass admits its model all the same.
  f.state._trackedIcao = 'a1';
  f.shown.set('a1', false); // selecting it hides its icon
  f.tick();
  assert.ok(f.fleet().items.has('a1'), 'admitted and loading while selected');
  f.draw.ready(f.fleetId, 'a1');
  positions.set('a1', near(2));
  f.tick();
  const item = f.fleet().items.get('a1');
  assert.equal(item.show, false, 'never drawn while selected');
  assert.deepEqual(
    item.pos,
    { x: near(2).x, y: near(2).y, z: near(2).z },
    'placed where its icon is',
  );
  assert.equal(f.shown.get('a1'), false, 'the icon stays hidden');

  // Deselected: its model draws it in the same frame, its icon never shows.
  f.state._trackedIcao = null;
  f.models._handBackDeselected('a1');
  assert.equal(f.fleet().items.get('a1').show, true);
  assert.equal(f.shown.get('a1'), false);
});

test('a selected contact the camera leaves behind has its model hidden in the same frame, before it draws', () => {
  const positions = new Map([['a1', north(2_000)]]);
  const f = fleetFixture(positions, { trackedRegime: true });
  f.state._trackedIcao = 'a1';
  f.shown.set('a1', false);
  // The fleet pass admits it; the tracked model loads and draws it.
  f.tick();
  assert.equal(f.state._trackedModelEligible, true);
  f.models._updateTrackedModel();
  f.draw.ready(f.trackedId(), 'a1');
  f.models._updateTrackedModel();
  assert.equal(f.tracked().items.get('a1').show, true, 'its model draws it');
  assert.equal(f.models._modelOwnsVisual('a1'), true);

  // The camera pulls out past the keep radius between two frames. The
  // frame's fleet pass (preRender) takes the contact out of the model band:
  // from then on its icon owns the visual (and is lifted onto the ground
  // floor), so its model must not draw in this frame too.
  f.moveEye(north(-4_000));
  f.tick();
  assert.equal(f.state._trackedModelEligible, false);
  assert.equal(f.models._modelOwnsVisual('a1'), false, 'the icon owns it');
  assert.equal(
    f.tracked().items.get('a1').show,
    false,
    'its model is not drawn beside the icon that owns it',
  );
});

test('the fleet tick re-plans the icons with the camera: its eye, and what it sees', () => {
  const f = fleetFixture(new Map([['a1', far(1)]]));
  f.tick();
  const [view] = f.replanViews;
  assert.equal(view.eye, f.eye);
  // The camera looks along -z: ahead of the eye is in view, behind it not.
  const ahead = { x: f.eye.x, y: f.eye.y, z: f.eye.z - 10_000 };
  const behind = { x: f.eye.x, y: f.eye.y, z: f.eye.z + 10_000 };
  assert.equal(view.inView(ahead), true);
  assert.equal(view.inView(behind), false);
});

test("an icon's speed is read over what is left of its drawn path", () => {
  assert.equal(paceSpanMs(1_000, null), 1_000);
  assert.equal(paceSpanMs(1_000, Infinity), 1_000);
  assert.equal(paceSpanMs(1_000, 5_000), 1_000);
  assert.equal(paceSpanMs(1_000, 1_050), 50);
  assert.equal(paceSpanMs(1_000, 1_010), 0);
  assert.equal(paceSpanMs(1_000, 900), 0);
});

test('with iconTrueSize, eligibility uses apparent world size and dissolves smoothly on enter and exit', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const base = fakeDrawPort();
  const viewer = {};
  let eyeHeight = 11_000;
  // Camera looking straight down along -z (in local test coords: place targets along -z from eye).
  const eyePos = () => ({ x: 0, y: 0, z: eyeHeight });
  bindRenderer(viewer, {
    draw: base,
    capabilities: new Set(['viewSheets', 'iconTrueSize']),
    canvas: { clientWidth: 1280, clientHeight: 900 },
    camera: {
      pose: () => ({
        position: eyePos(),
        direction: { x: 0, y: 0, z: -1 },
        up: { x: 0, y: 1, z: 0 },
        right: { x: 1, y: 0, z: 0 },
        fovy: Math.PI / 3,
        aspectRatio: 1280 / 900,
        height: eyeHeight,
      }),
    },
  });
  // Widebody (70 m diameter) and small vehicle (8 m diameter) both 1.1 km below the eye:
  // at 1.1 km depth with H=900, fovy=60deg -> mpp = 2*1100*tan(30)/900 = 1.411 m/px.
  // Widebody truePx = 70 / 1.411 = 49.6 px (with symPx = 30, addPx = 41.8 -> ELIGIBLE!)
  // Vehicle truePx = 8 / 1.411 = 5.7 px (below keepPx = 26 -> NOT eligible!)
  const items = new Map([
    [
      'wide',
      {
        id: 'wide',
        pos: { x: 0, y: 0, z: 9_900 },
        size: [20, 20],
        scale: 1,
        scaleByDistance: {
          near: 1000,
          nearValue: 1.5,
          far: 8e6,
          farValue: 0.5,
        },
        trueSizeM: 70,
        show: true,
        dissolve: undefined,
      },
    ],
    [
      'veh',
      {
        id: 'veh',
        pos: { x: 20, y: 0, z: 9_900 },
        size: [20, 20],
        scale: 0.8,
        scaleByDistance: {
          near: 1000,
          nearValue: 0.75,
          far: 8e6,
          farValue: 0.5,
        },
        trueSizeM: 8,
        show: true,
        dissolve: undefined,
      },
    ],
  ]);
  const icons = {
    show: true,
    setId: 'flights-icons:ts',
    ids: () => [...items.keys()],
    has: (id) => items.has(id),
    item: (id) => items.get(id),
    position: (id) => items.get(id).pos,
    positionAt: (id) => items.get(id).pos,
    course: () => 90,
    alpha: () => 1,
    focus: () => 1,
    shown: (id) => items.get(id).show !== false,
    setShown: (id, v) => {
      items.get(id).show = v;
    },
    update: (id, patch) => Object.assign(items.get(id), patch),
    unseen: () => false,
    expires: () => Infinity,
    flush() {},
  };
  const state = {
    _viewer: viewer,
    _icons: icons,
    _models: new Map(),
    _modelSets: null,
    _trackedIcao: null,
    _trackedModel: null,
    _models3dEnabled: true,
    _models3dMode: 'proximity',
    _cockpitContactMode: false,
    _irBoost: false,
    _lastFleetTickMs: 0,
    _lastModelCapWarnMs: 0,
    records: {
      data: new Map([
        ['wide', { klass: 'widebody' }],
        ['veh', { klass: 'vehicle' }],
      ]),
    },
  };
  const models = createAircraftModels({
    state,
    services: {
      aircraftPresentation: { isTr3b: () => false },
      focus: { focusNowMs: () => Date.now(), getFocusTarget: () => null },
    },
    parts: {
      icons: {
        _displayMs: () => Date.now(),
        _syncImageSwitch() {},
        _replanExpired() {},
        _focusIcons() {},
        _occluder: () => null,
        _aboveHorizon: () => true,
        _syncRecede() {},
        expires: () => Infinity,
      },
      motion: { _displayTimeAt: () => null },
      tracking: {
        _refreshCockpitNearContacts() {},
        _trackedModelRegimeActive: () => false,
      },
    },
    resolveAsset: (u) => u,
    logLabel: 'Test',
    setPrefix: 'flights',
    policy: POLICY,
    modelSpec: () => SPEC,
    modelColor: () => ({ red: 1, green: 1, blue: 1, alpha: 1 }),
  });
  models._createModelSets(viewer);
  const fleetId = models._modelSetIds()[0];
  const tick = (advanceMs = 100) => {
    t.mock.timers.tick(advanceMs);
    models._fleetTick();
  };

  // Tick 1: widebody is admitted by angular size; small vehicle stays a sprite!
  tick();
  assert.deepEqual([...base.set(fleetId).items.keys()], ['wide']);
  assert.equal(items.get('wide').show, true, 'sprite stays while loading');

  // Model becomes ready: shows opaque 3D model and starts 180 ms sprite dissolve OUT!
  base.ready(fleetId, 'wide');
  tick(100);
  assert.equal(base.set(fleetId).items.get('wide').show, true);
  assert.equal(
    items.get('wide').show,
    true,
    'kept visible during 180 ms dissolve',
  );
  assert.equal(items.get('wide').dissolve?.direction, 'out');

  // After 180 ms: sprite hides cleanly and clears dissolve.
  tick(200);
  assert.equal(items.get('wide').show, false);
  assert.equal(items.get('wide').dissolve, undefined);

  // Pull camera out past prewarmPx (widebody truePx ~ 11.7 px < prewarmPx 14 px):
  // model stays alive for 180 ms while sprite dissolves IN!
  eyeHeight = 14_500;
  tick(100);
  assert.equal(items.get('wide').show, true);
  assert.equal(items.get('wide').dissolve?.direction, 'in');
  assert.ok(
    base.set(fleetId).items.has('wide'),
    '3D model kept alive during exit dissolve',
  );

  // After 180 ms: 3D model is released and sprite settles opaque with no dissolve.
  tick(200);
  assert.equal(base.set(fleetId).items.has('wide'), false);
  assert.equal(items.get('wide').show, true);
  assert.equal(items.get('wide').dissolve, undefined);
});

test('with iconTrueSize, prewarm loads hidden ahead of addPx, minPixelSize updates per frame (between 80 ms ticks), and deep zoom + ZVEH cars use minPixelSize 0', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 3_000_000 });
  const base = fakeDrawPort();
  const viewer = {};
  // Widebody at z=9900 (trueSizeM=67.7, symPx=30 -> prewarm 14 / add 30 / keep 22 / exact >= 38).
  // Airport car (ZVEH) at z=9900 (trueSizeM=4.62, symPx=14 -> prewarm 12 / add 20 / keep 16 / exact >= 22).
  let eyeHeight = 12_900; // 3.0 km above target => mpp ~ 3.85 m/px => widebody truePx ~ 17.6 px (in prewarm!)
  let asked = 1; // The pixel ratio asked for.
  const canvas = { clientWidth: 1280, clientHeight: 900, height: 900 };
  bindRenderer(viewer, {
    draw: base,
    capabilities: new Set(['viewSheets', 'iconTrueSize']),
    canvas,
    quality: { get: () => ({ pixelRatio: asked }) },
    camera: {
      pose: () => ({
        position: { x: 0, y: 0, z: eyeHeight },
        direction: { x: 0, y: 0, z: -1 },
        up: { x: 0, y: 1, z: 0 },
        right: { x: 1, y: 0, z: 0 },
        fovy: Math.PI / 3,
        aspectRatio: 1280 / 900,
        height: eyeHeight,
      }),
    },
  });
  const items = new Map([
    [
      'wide',
      {
        id: 'wide',
        pos: { x: 0, y: 0, z: 9_900 },
        size: [20, 20],
        scale: 1,
        scaleByDistance: {
          near: 1000,
          nearValue: 1.5,
          far: 8e6,
          farValue: 0.5,
        },
        trueSizeM: 67.7,
        show: true,
        dissolve: undefined,
      },
    ],
    [
      'zveh',
      {
        id: 'zveh',
        pos: { x: 10, y: 0, z: 9_900 },
        size: [20, 20],
        scale: 0.7,
        scaleByDistance: {
          near: 1000,
          nearValue: 1.0,
          far: 8e6,
          farValue: 0.5,
        },
        trueSizeM: 4.62,
        show: true,
        dissolve: undefined,
      },
    ],
  ]);
  const icons = {
    show: true,
    setId: 'flights-icons:perframe',
    ids: () => [...items.keys()],
    has: (id) => items.has(id),
    item: (id) => items.get(id),
    position: (id) => items.get(id).pos,
    positionAt: (id) => items.get(id).pos,
    course: () => 90,
    alpha: () => 1,
    focus: () => 1,
    shown: (id) => items.get(id).show !== false,
    setShown: (id, v) => {
      items.get(id).show = v;
    },
    update: (id, patch) => Object.assign(items.get(id), patch),
    unseen: () => false,
    expires: () => Infinity,
    flush() {},
  };
  const state = {
    _viewer: viewer,
    _icons: icons,
    _models: new Map(),
    _modelSets: null,
    _trackedIcao: null,
    _trackedModel: null,
    _models3dEnabled: true,
    _models3dMode: 'proximity',
    _cockpitContactMode: false,
    _irBoost: false,
    _lastFleetTickMs: 0,
    _lastModelCapWarnMs: 0,
    records: {
      data: new Map([
        ['wide', { klass: 'widebody' }],
        ['zveh', { klass: 'vehicle' }],
      ]),
    },
  };
  const specs = {
    wide: {
      url: '/models/fleet/aircraft/b789.glb',
      model: 'b789',
      scale: 1,
      bellyM: 0,
      nativeRadiusM: 43.76,
      key: 'b789@1',
    },
    zveh: {
      url: '/models/fleet/other/car.glb',
      model: 'car',
      scale: 1,
      bellyM: 0,
      nativeRadiusM: 2.6,
      key: 'car@1',
    },
  };
  const models = createAircraftModels({
    state,
    services: {
      aircraftPresentation: { isTr3b: () => false },
      focus: { focusNowMs: () => Date.now(), getFocusTarget: () => null },
    },
    parts: {
      icons: {
        _displayMs: () => Date.now(),
        _syncImageSwitch() {},
        _replanExpired() {},
        _focusIcons() {},
        _occluder: () => null,
        _aboveHorizon: () => true,
        _syncRecede() {},
        expires: () => Infinity,
      },
      motion: { _displayTimeAt: () => null },
      tracking: {
        _refreshCockpitNearContacts() {},
        _trackedModelRegimeActive: () => false,
      },
    },
    resolveAsset: (u) => u,
    logLabel: 'Test',
    setPrefix: 'flights',
    policy: { ...POLICY, MODEL_ALT_CEIL_M: 25_000 },
    modelSpec: (meta) => (meta?.klass === 'vehicle' ? specs.zveh : specs.wide),
    modelColor: () => ({ red: 1, green: 1, blue: 1, alpha: 1 }),
  });
  models._createModelSets(viewer);
  const fleetId = models._modelSetIds()[0];
  const tick = (advanceMs = 100) => {
    t.mock.timers.tick(advanceMs);
    models._fleetTick();
  };

  // At 3.0 km: widebody is in [prewarmPx=14, addPx=30) -> pre-warmed hidden, sprite stays shown!
  tick();
  assert.ok(base.set(fleetId).items.has('wide'), 'widebody pre-warmed hidden');
  assert.equal(base.set(fleetId).items.get('wide').show, false);
  assert.equal(
    base.set(fleetId).items.has('zveh'),
    false,
    'ZVEH car stays sprite at 3 km',
  );
  base.ready(fleetId, 'wide');
  tick(100);
  assert.equal(
    base.set(fleetId).items.get('wide').show,
    false,
    'ready pre-warmed model stays hidden until addPx',
  );

  // Zoom into handoff band (1.7 km above target => mpp ~ 2.18 m/px => widebody truePx ~ 31 px in [30, 38)):
  // already ready -> shows immediately with minPixelSize matching smooth-maxed sprite!
  eyeHeight = 11_600;
  tick(100);
  assert.equal(base.set(fleetId).items.get('wide').show, true);
  const bandMinPx = base.set(fleetId).items.get('wide').minPixelSize;
  assert.ok(
    bandMinPx > 0,
    `handoff band sends positive minPixelSize (${bandMinPx})`,
  );

  // The canvas sets the size, not the pixel ratio asked for.
  asked = 2;
  tick(16);
  assert.equal(base.set(fleetId).items.get('wide').minPixelSize, bandMinPx);
  canvas.height = 1800;
  tick(16);
  assert.equal(base.set(fleetId).items.get('wide').minPixelSize, bandMinPx * 2);

  // Advance ONLY 16 ms (well inside 80 ms FLEET_DR_INTERVAL_MS!) and zoom to deep zoom (100 m above target):
  // per-frame _syncHandoffModelSizes drops widebody minPixelSize to exact 0 immediately!
  eyeHeight = 10_000;
  tick(16);
  assert.equal(
    base.set(fleetId).items.get('wide').minPixelSize,
    0,
    'per-frame sync drops widebody minPixelSize to exact 0 without waiting for 80 ms fleet tick',
  );

  // Next fleet tick at 100 m above target: ZVEH car (4.62 m -> ~36 px >= 22 px) admits with minPixelSize 0 (strictly 1.0x)!
  tick(100);
  base.ready(fleetId, 'zveh');
  tick(100);
  assert.equal(base.set(fleetId).items.get('zveh').show, true);
  assert.equal(
    base.set(fleetId).items.get('zveh').minPixelSize,
    0,
    'ZVEH airport car stays strictly 1.0x (minPixelSize === 0) at deep zoom',
  );
  const drawnCarScale = models._modelDrawnScale(
    state._models.get('zveh'),
    specs.zveh,
  );
  assert.equal(drawnCarScale, specs.zveh.scale);
});

test('with iconTrueSize, selecting mid-dissolve, disabling 3D, and deselecting never leaves an aircraft invisible', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 2_000_000 });
  const base = fakeDrawPort();
  const viewer = {};
  const eyeHeight = 11_000;
  bindRenderer(viewer, {
    draw: base,
    capabilities: new Set(['viewSheets', 'iconTrueSize']),
    canvas: { clientWidth: 1280, clientHeight: 900 },
    camera: {
      pose: () => ({
        position: { x: 0, y: 0, z: eyeHeight },
        direction: { x: 0, y: 0, z: -1 },
        up: { x: 0, y: 1, z: 0 },
        right: { x: 1, y: 0, z: 0 },
        fovy: Math.PI / 3,
        aspectRatio: 1280 / 900,
        height: eyeHeight,
      }),
    },
  });
  const items = new Map([
    [
      'wide',
      {
        id: 'wide',
        pos: { x: 0, y: 0, z: 9_900 },
        size: [20, 20],
        scale: 1,
        scaleByDistance: {
          near: 1000,
          nearValue: 1.5,
          far: 8e6,
          farValue: 0.5,
        },
        trueSizeM: 70,
        show: true,
        dissolve: undefined,
      },
    ],
    [
      'fallback',
      {
        id: 'fallback',
        pos: { x: 10, y: 0, z: 9_900 },
        size: [20, 20],
        scale: 1,
        scaleByDistance: {
          near: 1000,
          nearValue: 1.5,
          far: 8e6,
          farValue: 0.5,
        },
        trueSizeM: 0,
        show: true,
        dissolve: undefined,
      },
    ],
  ]);
  const icons = {
    show: true,
    setId: 'flights-icons:repro',
    ids: () => [...items.keys()],
    has: (id) => items.has(id),
    item: (id) => items.get(id),
    position: (id) => items.get(id).pos,
    positionAt: (id) => items.get(id).pos,
    course: () => 90,
    alpha: () => 1,
    focus: () => 1,
    shown: (id) => items.get(id).show !== false,
    setShown: (id, v) => {
      items.get(id).show = v;
    },
    update: (id, patch) => Object.assign(items.get(id), patch),
    unseen: () => false,
    expires: () => Infinity,
    flush() {},
  };
  const state = {
    _viewer: viewer,
    _icons: icons,
    _models: new Map(),
    _modelSets: null,
    _trackedIcao: null,
    _trackedModel: null,
    _models3dEnabled: true,
    _models3dMode: 'proximity',
    _cockpitContactMode: false,
    _irBoost: false,
    _lastFleetTickMs: 0,
    _lastModelCapWarnMs: 0,
    records: {
      data: new Map([
        ['wide', { klass: 'widebody' }],
        ['fallback', { klass: 'airliner' }],
      ]),
    },
  };
  const models = createAircraftModels({
    state,
    services: {
      aircraftPresentation: { isTr3b: () => false },
      focus: { focusNowMs: () => Date.now(), getFocusTarget: () => null },
    },
    parts: {
      icons: {
        _displayMs: () => Date.now(),
        _syncImageSwitch() {},
        _replanExpired() {},
        _focusIcons() {},
        _occluder: () => null,
        _aboveHorizon: () => true,
        _syncRecede() {},
        expires: () => Infinity,
      },
      motion: { _displayTimeAt: () => null },
      tracking: {
        _refreshCockpitNearContacts() {},
        _trackedModelRegimeActive: () => false,
      },
    },
    resolveAsset: (u) => u,
    logLabel: 'Test',
    setPrefix: 'flights',
    policy: POLICY,
    modelSpec: () => SPEC,
    modelColor: () => ({ red: 1, green: 1, blue: 1, alpha: 1 }),
  });
  models._createModelSets(viewer);
  const fleetId = models._modelSetIds()[0];
  const tick = (advanceMs = 100) => {
    t.mock.timers.tick(advanceMs);
    models._fleetTick();
  };

  // Both true-size widebody AND trueSizeM=0 fallback inside addM admit models!
  tick();
  assert.deepEqual([...base.set(fleetId).items.keys()].sort(), [
    'fallback',
    'wide',
  ]);

  // Ready -> starts enter dissolve ('out') on fleet icon.
  base.ready(fleetId, 'wide');
  tick(100);
  assert.equal(items.get('wide').dissolve?.direction, 'out');

  // Select 'wide' mid-dissolve, disable 3D, advance past 180 ms, then deselect.
  state._trackedIcao = 'wide';
  items.get('wide').show = false;
  state._models3dEnabled = false;
  tick(250);
  state._trackedIcao = null;
  models._handBackDeselected('wide');
  assert.equal(items.get('wide').show, true, 'fleet icon restored on deselect');
  assert.equal(
    items.get('wide').dissolve,
    undefined,
    'expired fade-out dissolve cleared so icon is visible, not alpha 0',
  );
});

test('a contact with no reported altitude poses its gear by the height it is drawn at', () => {
  assert.equal(
    partsAltitudeM({ altitude: null, renderAltitudeM: 10_000 }),
    10_000,
  );
  assert.equal(
    partsAltitudeM({ altitude: 3_000, renderAltitudeM: 10_000 }),
    3_000,
  );
  assert.equal(partsAltitudeM({ altitude: null, renderAltitudeM: null }), null);
});

test('the pace draws as often as the fastest frames in view step: a rotor, or a contact’s own views', () => {
  const f = fleetFixture(new Map([['a1', far(1)]]), { eyeM: 3_000_000 });
  f.state._icons.shown = () => true;
  f.state._icons.expires = () => -Infinity;
  const nowMs = Date.now();
  const still = f.models._paceHz(nowMs);
  assert.ok(Number.isFinite(still) && still < 5, `still: ${still} Hz`);
  f.parts.icons._rotorDrawnAtMs = () => nowMs;
  f.parts.icons._rotorDrawnFps = () => 25;
  assert.equal(f.models._paceHz(nowMs), 25);
  // Long since a frame was drawn: the pace rests.
  assert.equal(f.models._paceHz(nowMs + 5_000), still);
});

test('empty sky below the 33.6 km model altitude ceiling idles instead of holding 30 FPS', () => {
  const f = fleetFixture(new Map(), { eyeM: 5_000 });
  const nowMs = Date.now();
  assert.equal(f.models._modelRegimeActive(), true, 'still inside model band');
  assert.equal(f.state._models.size, 0, 'no active 3D models');
  const hz = f.models._paceHz(nowMs);
  assert.ok(Number.isFinite(hz) && hz < 5, `empty low-alt sky: ${hz} Hz`);

  // Cockpit contact mode still holds full pace even with an empty sky.
  f.state._cockpitContactMode = true;
  assert.equal(f.models._paceHz(nowMs), Infinity);
  f.state._cockpitContactMode = false;

  // Active 3D models still hold full pace.
  f.state._models.set('a1', {});
  assert.equal(f.models._paceHz(nowMs), Infinity);
});

test('a path ending sooner is read stretched to the pace span, as a full one', () => {
  // The fixture's camera looks along -z from its eye; each icon moves
  // sideways (+x) in front of it, 500 km away.
  const eye = fromDegrees(-97.71, 30.21, 3_000_000);
  const start = { x: eye.x, y: eye.y, z: eye.z - 500_000 };
  const hzFor = (endsInMs, metresPerMs) => {
    const f = fleetFixture(new Map([['a', start]]), { eyeM: 3_000_000 });
    const t0 = 1_000_000; // the fixture's display clock
    f.state._icons.shown = () => true;
    f.state._icons.expires = () => (endsInMs == null ? null : t0 + endsInMs);
    f.state._icons.positionAt = (id, clock, out) => {
      out.x = start.x + metresPerMs * (clock.t - t0);
      out.y = start.y;
      out.z = start.z;
      return out;
    };
    return f.models._paceHz(Date.now());
  };
  // 1 km in the half second left reads as twice that move over the full
  // second: what `add` reads given the move and a scale of 2.
  const speed = createScreenSpeed();
  speed.begin(
    { position: eye, direction: { x: 0, y: 0, z: -1 }, fovy: Math.PI / 3 },
    0,
  );
  speed.add(start, { x: start.x + 1_000, y: start.y, z: start.z }, 2);
  const expected = paceHzForSpeed(speed.pxPerSec(1));
  const short = hzFor(500, 2);
  assert.ok(expected > 0, `expected: ${expected}`);
  assert.ok(
    Math.abs(short - expected) <= expected * 1e-9,
    `${short} vs ${expected}`,
  );
  // A full path's second of the same speed reads near it (its end is a
  // little further along).
  assert.ok(Math.abs(hzFor(null, 2) - expected) <= expected * 1e-4);
});

test('the pace works out where an icon is now only for those whose move ends in view', () => {
  // The fixture's camera looks along -z from its eye.
  const eye = fromDegrees(-97.71, 30.21, 3_000_000);
  const at = (dz) => ({ x: eye.x, y: eye.y, z: eye.z + dz });
  const f = fleetFixture(
    new Map([
      ['seen', at(-500_000)],
      ['behind', at(500_000)],
    ]),
    { eyeM: 3_000_000 },
  );
  f.state._icons.shown = () => true;
  f.state._icons.expires = () => null;
  const asked = [];
  const positionAt = f.state._icons.positionAt;
  f.state._icons.positionAt = (id, clock, out) => {
    asked.push(id);
    return positionAt(id, clock, out);
  };
  const hz = f.models._paceHz(Date.now());
  assert.ok(Number.isFinite(hz), `hz: ${hz}`);
  // Two positions for the icon in view (where it ends, then where it is);
  // one for the icon behind the eye, whose move is not counted.
  assert.equal(asked.filter((id) => id === 'seen').length, 2);
  assert.equal(asked.filter((id) => id === 'behind').length, 1);
});
