import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { fakeInput, fakeInputUnderLabel } from '../../input/testDoubles.mjs';
import { setClickCardHitTest } from '../../data/pickRegistry.js';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';
import { bindFakeCesiumScene } from '../../testSupport/fakeCesiumScene.mjs';
import {
  ALPR_ATLAS_SELECTED_WIDTH_PX,
  alprAtlasCalloutClearancePx,
  alprIconPosition,
  alprMarkers,
  createAlprMarkerSet,
} from './markerState.js';
import { markerScale } from './visuals.js';
import { readEntityRecord } from '../../data/entityRecords.js';
import { SELECTED_MARKER_ICON_SIZE } from './policy.js';
import { createAlprPresentation } from './presentation.js';
import { describeEntity } from '../../data/entityContext.js';
import { registerEntityContext } from '../../data/contextStore.js';
import { atlasUpAxis } from '../../data/atlasMarkers.js';
import { placementVariants } from '../../overlays/worldOverlayDraw.js';

const ATLAS = Object.freeze({ accent: '#ff5f87', selectedAccent: '#fff1c2' });

/**
 * One camera drawn and painted at (100, 100), over a viewer whose clicks a
 * label may take. `project` replaces the scene's projection, `eye` the
 * camera's position (counted in `eyeReads`), `floor` the ground floor.
 */
function harness(
  t,
  {
    atlas = null,
    project = null,
    eye = null,
    floor = 150,
    registerContext = () => {},
    recordFields = {},
  } = {},
) {
  const previousImage = globalThis.Image;
  const sceneProject = Cesium.SceneTransforms.worldToWindowCoordinates;
  globalThis.Image = class {
    complete = true;
    naturalWidth = 128;
  };
  const projections = { count: 0 };
  Cesium.SceneTransforms.worldToWindowCoordinates = (_scene, position) => {
    projections.count += 1;
    return project ? project(position) : { x: 100, y: 100 };
  };
  const record = {
    id: 'camera:0',
    latitude: 30,
    longitude: -97,
    directionDeg: 90,
    ...recordFields,
  };
  const drawPort = fakeDrawPort();
  const markers = createAlprMarkerSet({ atlas });
  markers.attach(drawPort.icons({ id: 'alpr-cameras:test:markers' }), {
    gpuLod: Boolean(atlas),
  });
  const eyeAt = {
    position: eye ?? Cesium.Cartesian3.fromDegrees(-97, 30, 500),
  };
  const eyeReads = { count: 0 };
  const floorReads = { count: 0 };
  const viewer = {
    camera: {
      get positionWC() {
        eyeReads.count += 1;
        return eyeAt.position;
      },
      pickEllipsoid: () => Cesium.Cartesian3.fromDegrees(-97, 30),
    },
    scene: {
      canvas: { clientWidth: 800, clientHeight: 600 },
      globe: { show: true, getHeight: () => 150 },
      pick: () => null,
    },
  };
  const { unbind } = bindFakeCesiumScene(viewer, { draw: drawPort });
  const fake = fakeInputUnderLabel(viewer);
  const state = {
    viewer,
    enabled: true,
    selectedId: null,
    markers,
    records: [record],
    recordById: new Map([[record.id, record]]),
    renderRevision: 0,
    lastAnchorSampleAt: 0,
  };
  let selected = null;
  let paint;
  const readouts = [];
  const presentation = createAlprPresentation({
    state,
    source: { label: 'Test cameras' },
    services: {
      render: { governorRequestRender() {} },
      context: {
        clearSelectedEntityContextForLayer() {
          selected = null;
        },
        getSelectedEntityContext: () => selected,
        registerEntityContext: registerContext,
        removeEntityContextsForLayer() {},
        selectEntityContext(carrier) {
          selected = { id: carrier.id, layerId: 'alpr-cameras' };
        },
      },
      groundFloor: {
        cachedGroundFloor: () => {
          floorReads.count += 1;
          return floor;
        },
      },
      overlays: {
        registerPaintLane(_lane, painter) {
          paint = painter;
          return { setActive() {}, requestPaint() {}, unregister() {} };
        },
        keyholeAlpha: () => 1,
        refreshReadout: (carrier) => readouts.push(carrier.id),
      },
    },
  });
  presentation.initOverlay();
  presentation.installInteraction(viewer);
  t.after(() => {
    presentation.destroyOverlay();
    fake.destroy();
    unbind();
    if (previousImage === undefined) delete globalThis.Image;
    else globalThis.Image = previousImage;
    Cesium.SceneTransforms.worldToWindowCoordinates = sceneProject;
  });
  presentation.renderRecords();
  const ctx = {
    globalAlpha: 1,
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    stroke() {},
    fill() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    drawImage() {},
    translate() {},
    rotate() {},
  };
  const paintFrame = () => paint({ ctx, width: 800, height: 600 });
  paintFrame();
  return {
    state,
    eyeAt,
    eyeReads,
    floorReads,
    projections,
    paintFrame,
    carrier: () => markers.get(record.id),
    fake,
    at: { x: 100, y: 100 },
    record,
    markers,
    presentation,
    readouts,
    labelModel: () => readEntityRecord(markers.get(record.id))?.labelModel,
  };
}

test('a click on a mission label over a camera never selects it, and keeps the selected camera', (t) => {
  const h = harness(t);
  h.fake.label.over = true;
  h.fake.click(h.at);
  assert.equal(h.state.selectedId, null, 'the camera under the label');

  // Off the label, the same click selects the camera.
  h.fake.label.over = false;
  h.fake.click(h.at);
  assert.equal(h.state.selectedId, 'camera:0');

  // The label on top is its own click: the selection stays.
  h.fake.label.over = true;
  h.fake.click(h.at);
  assert.equal(h.state.selectedId, 'camera:0', 'the selection stays');
});

// The card or label painted on top takes the click: ALPR does not even pick
// under another layer's card, so no camera is selected or released there.
test("another layer's card over an ALPR camera keeps the click", (t) => {
  let picks = 0;
  const viewer = {
    scene: {
      canvas: new EventTarget(),
      pick: () => {
        picks++;
        return null;
      },
    },
  };
  const input = fakeInput(viewer);
  const noop = () => {};
  const state = {
    enabled: true,
    viewer,
    clickSubscription: null,
    markers: { icons: null },
    recordById: new Map(),
    selectedId: null,
  };
  const presentation = createAlprPresentation({
    state,
    services: {
      render: { governorRequestRender: noop },
      context: {
        clearSelectedEntityContextForLayer: noop,
        getSelectedEntityContext: () => null,
        registerEntityContext: noop,
        removeEntityContextsForLayer: noop,
        selectEntityContext: noop,
      },
      groundFloor: { cachedGroundFloor: () => null },
    },
  });
  presentation.installInteraction(viewer);
  let top = { sourceId: 'earthquake-card', entryId: 'earthquake-card:ak1' };
  setClickCardHitTest(() => top);
  t.after(() => {
    setClickCardHitTest(null);
    state.clickSubscription?.();
    input.destroy();
  });
  input.tap({ x: 10, y: 10 });
  assert.equal(picks, 0, 'covered: the scene under the card is not picked');
  top = null;
  input.tap({ x: 10, y: 10 });
  assert.ok(picks > 0, 'open map: the click reaches the scene');
});

test('the classic selected callout keeps its elbow leader around the flat badge', (t) => {
  const h = harness(t);
  const model = h.labelModel();
  assert.equal(model.leaderStyle, 'elbow');
  assert.equal(model.anchorRadiusPx, SELECTED_MARKER_ICON_SIZE / 2);
});

/** The camera's ground point and local frame (ECEF), as the harness has it. */
const GROUND = Cesium.Cartesian3.fromDegrees(-97, 30, 150);
const UP = atlasUpAxis(-97, 30);
const EAST = {
  x: -Math.sin((-97 * Math.PI) / 180),
  y: Math.cos((-97 * Math.PI) / 180),
  z: 0,
};
const NORTH = {
  x: UP.y * EAST.z - UP.z * EAST.y,
  y: UP.z * EAST.x - UP.x * EAST.z,
  z: UP.x * EAST.y - UP.y * EAST.x,
};
const add = (p, v, k) => ({
  x: p.x + v.x * k,
  y: p.y + v.y * k,
  z: p.z + v.z * k,
});
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a, b) => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const unit = (v) => {
  const n = Math.hypot(v.x, v.y, v.z);
  return { x: v.x / n, y: v.y / n, z: v.z / n };
};

/**
 * A perspective (pinhole) view of the camera's ground point from `upM` above
 * and `backM` south of it, rolled `rollDeg` about the line of sight.
 */
function pinholeView({ upM, backM, rollDeg = 0, focalPx = 900 }) {
  const eye = add(add(GROUND, UP, upM), NORTH, -backM);
  return pinhole(eye, GROUND, { rollDeg, focalPx, level: backM > 1 });
}

/**
 * A perspective (pinhole) view from `eye` looking at `target`, rolled
 * `rollDeg`; `level` keeps the local vertical up the screen (else north).
 */
function pinhole(
  eye,
  target,
  { rollDeg = 0, focalPx = 900, level = true } = {},
) {
  const forward = unit(sub(target, eye));
  const right0 = unit(cross(forward, level ? UP : NORTH));
  const up0 = cross(right0, forward);
  const roll = (rollDeg * Math.PI) / 180;
  const right = add({ x: 0, y: 0, z: 0 }, right0, Math.cos(roll));
  const right1 = add(right, up0, Math.sin(roll));
  const up1 = add(
    add({ x: 0, y: 0, z: 0 }, up0, Math.cos(roll)),
    right0,
    -Math.sin(roll),
  );
  const project = (p) => {
    const d = sub(p, eye);
    const z = dot(d, forward);
    if (!(z > 0)) return undefined;
    return {
      x: 400 + (focalPx * dot(d, right1)) / z,
      y: 300 - (focalPx * dot(d, up1)) / z,
    };
  };
  return { eye: new Cesium.Cartesian3(eye.x, eye.y, eye.z), project };
}

/** Select the harness camera in an atlas view and read its callout. */
function selectInView(t, view, [variant, street], options = {}) {
  const h = harness(t, { atlas: ATLAS, ...view, ...options });
  h.markers.setAtlasView(variant, street);
  h.markers.flush();
  h.paintFrame();
  h.presentation.selectRecord(h.record.id);
  const carrier = h.carrier();
  const anchor = alprIconPosition(carrier);
  const sprite = h.markers.atlasSprite(true);
  const scale = markerScale(Cesium.Cartesian3.distance(view.eye, anchor));
  return { h, carrier, anchor, sprite, scale };
}

test('the selected atlas callout anchors on its flat badge: oblique, rolled, sideways and straight down', (t) => {
  const views = [
    { name: 'oblique', upM: 600, backM: 900, at: ['full', true] },
    { name: 'rolled', upM: 600, backM: 900, rollDeg: 35, at: ['full', true] },
    {
      name: 'rolled 45',
      upM: 600,
      backM: 900,
      rollDeg: 45,
      at: ['full', true],
    },
    {
      name: 'sideways',
      upM: 500,
      backM: 700,
      rollDeg: 100,
      at: ['full', true],
    },
    {
      name: 'metro',
      upM: 4_000,
      backM: 6_000,
      rollDeg: -20,
      at: ['full', false],
    },
    {
      name: 'nadir',
      upM: 800,
      backM: 0.5,
      rollDeg: 20,
      at: ['none', true],
    },
  ];
  for (const { name, at, ...camera } of views) {
    const view = pinholeView(camera);
    const { h, carrier, anchor, sprite, scale } = selectInView(t, view, at);
    // Selected, the badge is flat on its ground point in every tier and
    // view: the callout anchors there, where the view wedge's apex is.
    assert.equal(sprite.stemUnits, 0, `${name}: no stem`);
    const head = readEntityRecord(carrier).visualPosition();
    assert.equal(head, anchor, `${name}: the badge is its anchor`);
    const got = view.project(head);
    // The tick stops ~3 px past the focus brackets on every side the card
    // may stand: one symmetric clearance about the badge, which is upright
    // however the view is rolled.
    const clearance = h.labelModel().anchorRadiusPx;
    const reach = (ALPR_ATLAS_SELECTED_WIDTH_PX * scale * 20) / 48;
    assert.ok(Math.abs(clearance - reach - 3) < 1e-9, `${name}: ${clearance}`);
    const placements = placementVariants({
      anchorX: got.x,
      anchorY: got.y,
      width: 180,
      height: 60,
      viewportWidth: 4_000,
      viewportHeight: 4_000,
      gap: clearance + 10,
      leaderOffset: clearance,
      continuous: false,
    });
    assert.deepEqual(placements.map((p) => p.corner).sort(), [
      'above',
      'below',
      'left',
      'right',
    ]);
    for (const p of placements) {
      const vertical = p.corner === 'above' || p.corner === 'below';
      const startX = p.leadFromX + (vertical ? 0 : p.leaderOffset);
      const startY = p.leadFromY + (vertical ? p.leaderOffset : 0);
      const air = Math.hypot(startX - got.x, startY - got.y) - reach;
      assert.ok(air >= 2.5 && air <= 3.5, `${name} ${p.corner}: ${air} px air`);
      // On the card's side of the head, heading for the card.
      const towardCard = vertical
        ? Math.sign(p.leadToY - got.y) === Math.sign(startY - got.y)
        : Math.sign(p.leadToX - got.x) === Math.sign(startX - got.x);
      assert.ok(towardCard, `${name} ${p.corner}: tick faces the card`);
    }
  }
});

test('the atlas callout scales with the eye distance to the drawn marker, on raised ground', (t) => {
  // Ground 2,600 m up, eye 3,000 m up: the marker is ~400 m away, not 3 km.
  const eye = Cesium.Cartesian3.fromDegrees(-97, 30, 3_000);
  const { h, anchor, sprite, scale } = selectInView(
    t,
    { eye, project: () => ({ x: 100, y: 100 }) },
    ['none', true],
    { floor: 2_600 },
  );
  const toMarker = Cesium.Cartesian3.distance(eye, anchor);
  assert.ok(toMarker < 500, `${toMarker} m to the marker`);
  const clearance = h.labelModel().anchorRadiusPx;
  assert.ok(Math.abs(clearance - alprAtlasCalloutClearancePx(scale)) < 1e-9);
  const sea = alprAtlasCalloutClearancePx(
    markerScale(
      Cesium.Cartesian3.distance(
        eye,
        Cesium.Cartesian3.fromDegrees(-97, 30, 0),
      ),
    ),
  );
  assert.ok(clearance - sea > 2, `${clearance} px, not sea level's ${sea}`);
});

test('an unchanged frame re-reads nothing: no pose, no new anchor, no publish', (t) => {
  const view = pinholeView({ upM: 600, backM: 900, rollDeg: 15 });
  const { h, carrier } = selectInView(t, view, ['full', true]);
  const visual = readEntityRecord(carrier).visualPosition;
  h.presentation.updateSelectedAnchor();
  const head = visual();
  const published = h.readouts.length;
  const model = h.labelModel();
  const eyeReads = h.eyeReads.count;
  const projections = h.projections.count;
  for (let frame = 0; frame < 20; frame++) {
    h.presentation.updateSelectedAnchor();
    assert.equal(visual(), head, 'the same anchor object');
  }
  assert.equal(h.eyeReads.count, eyeReads, 'no pose read on a still view');
  // Three projections a look: the anchor and fixed points up and east of it.
  assert.ok(h.projections.count - projections <= 20 * 3 * 2);
  assert.equal(h.readouts.length, published, 'nothing republished');
  assert.equal(h.labelModel(), model);
  // A moved view measures again; the flat badge stays on its anchor.
  const moved = pinholeView({ upM: 450, backM: 800, rollDeg: 15 });
  h.eyeAt.position = moved.eye;
  Cesium.SceneTransforms.worldToWindowCoordinates = (_scene, p) =>
    moved.project(p);
  h.presentation.updateSelectedAnchor();
  assert.equal(visual(), head);
  assert.ok(h.eyeReads.count > eyeReads);
});

test('a zoom straight down onto a centred atlas marker re-measures its callout', (t) => {
  // Straight down onto the marker at the screen centre: its anchor and the
  // point up its vertical both project to the centre at every height.
  const high = pinholeView({ upM: 3_000, backM: 0 });
  const { h, carrier } = selectInView(t, high, ['none', true]);
  const at = (view) =>
    alprAtlasCalloutClearancePx(
      markerScale(
        Cesium.Cartesian3.distance(view.eye, alprIconPosition(carrier)),
      ),
    );
  assert.ok(Math.abs(h.labelModel().anchorRadiusPx - at(high)) < 1e-9);
  const low = pinholeView({ upM: 320, backM: 0 });
  h.eyeAt.position = low.eye;
  Cesium.SceneTransforms.worldToWindowCoordinates = (_scene, p) =>
    low.project(p);
  h.paintFrame();
  const published = h.readouts.length;
  h.presentation.updateSelectedAnchor();
  assert.ok(at(low) - at(high) > 1, 'the badge grows');
  assert.ok(Math.abs(h.labelModel().anchorRadiusPx - at(low)) < 1e-9);
  assert.equal(h.readouts.length - published, 1);
});

test('an eye just beside the marker keeps its callout when the east point is behind it', (t) => {
  // 12 m east of the marker and 3 m up, looking back at it: the anchor and
  // the point up its vertical project, the point 20 m east is behind the eye.
  const at = add(GROUND, UP, 1.5);
  const eye = add(add(GROUND, EAST, 12), UP, 4.5);
  const view = pinhole(eye, at);
  assert.equal(view.project(add(at, EAST, 20)), undefined, 'east is behind');
  const { h, carrier, scale } = selectInView(t, view, ['full', true]);
  const head = readEntityRecord(carrier).visualPosition();
  assert.equal(head, alprIconPosition(carrier), 'the flat badge stays');
  const clearance = h.labelModel().anchorRadiusPx;
  assert.ok(Math.abs(clearance - alprAtlasCalloutClearancePx(scale)) < 1e-9);
  // Every frame measures again while the east point stays behind; the
  // callout is kept all the same.
  h.presentation.updateSelectedAnchor();
  assert.ok(readEntityRecord(carrier).visualPosition());
  assert.equal(h.labelModel().anchorRadiusPx, clearance);
});

test('a still selected native marker past the canvas range places its readout anchor once', (t) => {
  // 5 km up: outside the close-in canvas (4 km), drawn natively, while the
  // overlay lane is registered. Every projection lands on one reused point.
  const still = { x: 100.25, y: 99.75 };
  const eye = Cesium.Cartesian3.fromDegrees(-97, 30, 5_150);
  for (const atlas of [null, ATLAS]) {
    const h = harness(t, { atlas, eye, project: () => still });
    h.presentation.selectRecord(h.record.id);
    const carrier = h.carrier();
    const marker = alprMarkers.read(carrier);
    assert.equal(marker.canvasPosition ?? null, null, 'not on the canvas');
    h.presentation.updateSelectedAnchor();
    const shown = marker.displayPosition;
    assert.ok(shown, 'the readout anchor is placed');
    // Placed on its resolved floor: still frames read no ground height.
    assert.equal(marker.clamped, false);
    const floorReads = h.floorReads.count;
    for (let frame = 0; frame < 20; frame++) {
      h.presentation.updateSelectedAnchor();
      assert.equal(marker.displayPosition, shown);
    }
    assert.equal(h.floorReads.count, floorReads, 'no ground height read');
  }
});

test('a tier and zoom change in renderRecords republishes the readout once', (t) => {
  const view = pinholeView({ upM: 3_000, backM: 4_000 });
  const { h } = selectInView(t, view, ['full', false]);
  const before = h.labelModel().anchorRadiusPx;
  // Down into the street tier, close enough to grow the badge.
  const street = pinholeView({ upM: 400, backM: 500 });
  h.eyeAt.position = street.eye;
  Cesium.SceneTransforms.worldToWindowCoordinates = (_scene, p) =>
    street.project(p);
  h.markers.setAtlasView('full', true);
  const published = h.readouts.length;
  h.presentation.renderRecords();
  assert.equal(h.readouts.length - published, 1, 'one publish');
  assert.ok(h.labelModel().anchorRadiusPx - before > 0.75);
});

test('a moving view brings an arriving camera onto the overlay, wedge and all, without waiting to settle', (t) => {
  // Rendered from 30 km off: outside the close-in overlay, a native badge.
  const far = Cesium.Cartesian3.fromDegrees(-97.3, 30, 500);
  const h = harness(t, { atlas: ATLAS, eye: far });
  h.markers.setAtlasView('full', true);
  h.markers.flush();
  h.paintFrame();
  const marker = () => alprMarkers.read(h.carrier());
  assert.ok(!marker().canvasOwned, 'native while far');
  // The view arrives over the camera and keeps moving: no settle, no reload.
  h.eyeAt.position = Cesium.Cartesian3.fromDegrees(-97, 30, 500);
  assert.equal(h.presentation.followView(1_000), true);
  h.paintFrame();
  assert.equal(marker().canvasOwned, true, 'on the overlay mid-move');
  assert.ok(marker().wedge, 'its direction wedge with it');
  // Further moves inside the interval read nothing; the next one does.
  assert.equal(h.presentation.followView(1_100), false);
  assert.equal(h.presentation.followView(1_200), true);
});

test('the atlas selected callout drops a straight tick to just past its flat badge', (t) => {
  const h = harness(t, { atlas: ATLAS });
  // Only the selected marker measures a callout.
  assert.equal(h.labelModel().anchorRadiusPx, 0);
  h.presentation.selectRecord(h.record.id);
  const model = h.labelModel();
  // A straight cardinal tick, never an elbow swinging out beside the badge.
  assert.equal(model.leaderStyle, 'straight');
  // The eye stands 500 m above the camera's ground (the harness's viewer).
  const scale = markerScale(
    Cesium.Cartesian3.distance(h.eyeAt.position, alprIconPosition(h.carrier())),
  );
  const flat = model.anchorRadiusPx;
  assert.ok(Math.abs(flat - alprAtlasCalloutClearancePx(scale)) < 1e-9);
  assert.ok(flat > 0 && flat < 25, `flat clearance ${flat}`);
  // A view whose glow heads stand on stems leaves the selected badge flat:
  // nothing to republish.
  h.markers.setAtlasView('full', true);
  const published = h.readouts.length;
  h.presentation.updateSelectedAnchor();
  assert.equal(h.markers.atlasSprite(true).stemUnits, 0);
  assert.equal(h.labelModel().anchorRadiusPx, flat);
  assert.equal(h.readouts.length, published);
});

test("a mapped camera's card links to its OpenStreetMap node for fixing", (t) => {
  const previousWindow = globalThis.window;
  globalThis.window = {};
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  });
  // The layer's own registration, kept by the real context store.
  const h = harness(t, {
    registerContext: registerEntityContext,
    recordFields: { osmId: 4242, operator: 'City Police' },
  });
  const layer = {
    id: 'alpr-cameras',
    name: 'ALPR Cameras',
    enabled: true,
    module: {
      getAnalystRecords: () => [
        {
          id: h.record.id,
          lat: h.record.latitude,
          lon: h.record.longitude,
          operator: 'City Police',
        },
      ],
    },
  };
  const dataManager = {
    layers: new Map([[layer.id, layer]]),
    isEnabled: () => true,
    getAll: () => [layer],
  };
  const card = describeEntity(dataManager, {
    layerId: 'alpr-cameras',
    id: h.record.id,
  });
  assert.deepEqual(
    card.links.filter((link) => link.kind === 'osm-edit'),
    [
      {
        kind: 'osm-edit',
        label: 'Fix on OSM',
        href: 'https://www.openstreetmap.org/node/4242',
      },
    ],
  );
});
