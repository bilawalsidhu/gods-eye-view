import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createAlprOverlay } from './overlay.js';
import { normalizeAlprNode } from './records.js';
import {
  directionWedgePositions,
  alprLabelDetails,
  markerScale,
} from './visuals.js';
import { alprMarkers, createAlprMarkerSet } from './markerState.js';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';
import { bindFakeCesiumScene } from '../../testSupport/fakeCesiumScene.mjs';
import {
  rendererOf,
  provideUnboundCamera,
  provideUnboundGlobe,
  provideUnboundQuery,
} from '../../render/rendererOf.js';
import { MAX_CANVAS_FRUSTUMS, REMEMBERED_SURFACE_ANSWERS } from './policy.js';

/** An unbound-port factory that serves `port` for `viewer` only. */
const only = (viewer, port) => (host) =>
  host === viewer ? { port, dispose() {} } : null;

function harness(
  t,
  count = 2,
  { floor = null, bound = true, atlas = null } = {},
) {
  const previousImage = globalThis.Image;
  const project = Cesium.SceneTransforms.worldToWindowCoordinates;
  globalThis.Image = class {
    complete = true;
    naturalWidth = 128;
  };
  Cesium.SceneTransforms.worldToWindowCoordinates = () => ({ x: 100, y: 100 });
  const records = Array.from({ length: count }, (_, i) => ({
    id: `camera:${i}`,
    latitude: 30 + i / 10000,
    longitude: -97,
    directionDeg: 90,
  }));
  let floorAt = typeof floor === 'function' ? floor : () => floor;
  const drawPort = fakeDrawPort();
  const markers = createAlprMarkerSet({ atlas });
  markers.attach(drawPort.icons({ id: 'alpr-cameras:test:markers' }), {
    gpuLod: Boolean(atlas),
  });
  const iconSet = drawPort.set('alpr-cameras:test:markers');
  const build = () => {
    for (const record of records)
      Object.assign(alprMarkers.write(markers.add(record.id)), {
        record,
        position: Cesium.Cartesian3.fromDegrees(
          record.longitude,
          record.latitude,
        ),
      });
    markers.flush();
  };
  build();
  const state = {
    enabled: true,
    selectedId: null,
    markers,
    viewer: {
      camera: { positionWC: Cesium.Cartesian3.fromDegrees(-97, 30, 500) },
      scene: { globe: { show: true, getHeight: () => 150 } },
    },
  };
  const ports = bindFakeCesiumScene(state.viewer, { draw: drawPort });
  if (!bound) {
    // The unbound factories supply this viewer's query and camera ports.
    ports.unbind();
    provideUnboundQuery(only(state.viewer, ports.query));
    provideUnboundCamera(only(state.viewer, ports.camera));
  }
  let paint,
    mapListener,
    active,
    removed = 0,
    paints = 0;
  const frames = [];
  const overlay = createAlprOverlay({
    state,
    requestFrame: (step) => frames.push(step),
    services: {
      groundFloor: {
        cachedGroundFloor: (latitude, longitude) =>
          floorAt(latitude, longitude),
      },
      overlays: {
        registerPaintLane(_lane, painter) {
          paint = painter;
          return {
            setActive(value) {
              active = value;
            },
            requestPaint() {
              paints++;
            },
            unregister() {
              removed++;
            },
          };
        },
        keyholeAlpha: () => 1,
        subscribeMapStack(fn) {
          mapListener = fn;
          return () => {
            mapListener = null;
          };
        },
      },
    },
  });
  overlay.init();
  t.after(() => {
    overlay.destroy();
    if (previousImage === undefined) delete globalThis.Image;
    else globalThis.Image = previousImage;
    Cesium.SceneTransforms.worldToWindowCoordinates = project;
    if (bound) ports.unbind();
    else {
      provideUnboundQuery(null);
      provideUnboundCamera(null);
    }
  });
  const draw = [];
  const ctx = {
    globalAlpha: 1,
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    translate() {},
    rotate() {},
    stroke() {},
    fill() {
      draw.push('wedge');
    },
    createLinearGradient: () => ({ addColorStop() {} }),
    drawImage(image) {
      draw.push(image.src);
    },
  };
  return {
    state,
    records,
    overlay,
    markers,
    iconSet,
    /** A marker's carrier, and the icon last sent for it. */
    carrier: (id) => markers.get(id),
    icon: (id) => iconSet.items.get(id),
    draw,
    paint: (occluder) => paint({ ctx, width: 800, height: 600, occluder }),
    /** Run the steps queued for the next frame, as a browser would. */
    frame() {
      const steps = frames.splice(0);
      for (const step of steps) step();
      return steps.length > 0;
    },
    setFloor(value) {
      floorAt = typeof value === 'function' ? value : () => value;
    },
    /** Drop the markers and build them again, as turning the layer on does. */
    rebuildMarkers() {
      markers.clear();
      build();
    },
    mapChanged() {
      mapListener({ detail: { status: 'ready' } });
    },
    get active() {
      return active;
    },
    get removed() {
      return removed;
    },
    get paints() {
      return paints;
    },
  };
}

test('a selected camera without a bearing gets its badge and brackets, never a fabricated wedge', (t) => {
  const h = harness(t, 1);
  h.records[0].directionDeg = null;
  h.state.selectedId = h.records[0].id;
  h.overlay.sync(h.records);
  h.paint();
  assert.equal(h.draw.length, 2);
  assert.ok(h.draw[0].endsWith('alpr-marker-selected.png'));
  assert.ok(h.draw[1].endsWith('alpr-marker-selected-brackets.png'));
  assert.equal(h.overlay.pick({ x: 100, y: 100 }), 'camera:0');
  assert.equal(h.icon('camera:0').show, true);
  assert.equal(h.icon('camera:0').color[3], 0.01, 'a faint pick target');
  assert.equal(
    h.icon('camera:0').meta,
    h.carrier('camera:0'),
    'a pick hands point-and-ask the context carrier',
  );
  assert.equal(directionWedgePositions(h.records[0]), null);
});

test('the overlay bounds its cohort and promotes selection while leaving farther cameras native', (t) => {
  // Floor anchors, so every camera anchors in one paint.
  const h = harness(t, 70, { floor: 150 });
  h.state.selectedId = 'camera:69';
  h.overlay.sync(h.records);
  h.paint();
  const hidden = [...h.markers.values()].filter(
    (carrier) => alprMarkers.read(carrier)?.canvasOwned,
  );
  assert.equal(hidden.length, 64);
  assert.ok(hidden.some((e) => e.id === 'camera:69'));
  assert.equal(
    h.overlay.pick({ x: 100, y: 100 }),
    'camera:69',
    'selected glyph paints and picks on top',
  );
  const firstGlyph = h.draw.findIndex((value) => value !== 'wedge');
  assert.equal(firstGlyph, 64, 'all wedges paint before any glyph');
});

test('surface changes invalidate cached anchors, and disable/disposal release painting and hits', (t) => {
  const h = harness(t, 1);
  h.overlay.sync(h.records);
  h.paint();
  const carrier = h.carrier('camera:0');
  const first = alprMarkers.read(carrier)?.canvasPosition;
  h.paint();
  assert.equal(
    alprMarkers.read(carrier)?.canvasPosition,
    first,
    'stable anchor across frames',
  );
  h.state.viewer.scene.globe.show = false;
  h.mapChanged();
  assert.equal(alprMarkers.read(carrier)?.canvasPosition, null);
  h.state.enabled = false;
  h.overlay.clear();
  assert.equal(h.active, false);
  assert.equal(h.overlay.pick({ x: 100, y: 100 }), null);
  const icon = h.icon('camera:0');
  assert.equal(icon.show, true);
  assert.equal(icon.color, undefined, 'the native badge again');
  assert.equal(icon.pos, alprMarkers.read(carrier).position);
  h.overlay.destroy();
  assert.equal(h.removed, 1);
});

test('an unresolved surface preserves the native marker; the horizon removes overlay hits', (t) => {
  const h = harness(t, 1);
  h.state.viewer.scene.globe.getHeight = () => -15000;
  h.overlay.sync(h.records);
  h.paint();
  assert.equal(h.icon('camera:0').show, true);
  assert.equal(h.icon('camera:0').color, undefined);
  assert.equal(h.draw.length, 0);
  h.state.viewer.scene.globe.getHeight = () => 150;
  h.paint({ isPointVisible: () => false });
  assert.equal(h.overlay.pick({ x: 100, y: 100 }), null);
  assert.equal(h.draw.length, 0);
});

test('repeated paints of a still view never rewrite markers', (t) => {
  // Paint used to hide then show every overlay camera's native marker on
  // every frame.
  const h = harness(t, 3);
  h.overlay.sync(h.records);
  h.paint();
  h.paint();
  const writes = h.iconSet.writes;
  for (let i = 0; i < 5; i++) h.paint();
  assert.equal(h.iconSet.writes, writes);
  assert.equal(h.icon('camera:0').show, true);
});

test('a resync hands back only the cameras that leave the overlay', (t) => {
  const h = harness(t, 2, { floor: 150 });
  h.overlay.sync(h.records);
  h.paint();
  assert.equal(h.icon('camera:0').color[3], 0.01);
  assert.equal(h.icon('camera:1').color[3], 0.01);
  const writes = h.iconSet.writes;
  h.overlay.sync([h.records[0]]);
  h.markers.flush();
  assert.equal(h.icon('camera:1').color, undefined, 'native again');
  assert.equal(h.icon('camera:0').color[3], 0.01, 'still under the canvas');
  assert.equal(
    h.iconSet.writes,
    writes + 1,
    'one write, for the camera that left',
  );
  h.paint();
  assert.equal(h.iconSet.writes, writes + 1, 'the next paint writes nothing');
});

test('adapter labels never claim a custom source is public OSM data', () => {
  assert.deepEqual(
    alprLabelDetails(
      { manufacturer: 'Vendor', operator: 'Vendor' },
      { label: 'Custom directory' },
    ),
    ['Source: Custom directory', 'VENDOR'],
  );
});

test('a mapped bearing that rounds up to a whole turn reads 0°, not 360°', () => {
  const direction = (tag) =>
    alprLabelDetails(
      normalizeAlprNode({
        type: 'node',
        id: 1,
        lat: 30,
        lon: -97,
        tags: { 'surveillance:type': 'ALPR', 'camera:direction': tag },
      }),
      { label: 'Custom directory' },
    ).find((line) => line.startsWith('DIRECTION'));
  assert.equal(direction('359.6'), 'DIRECTION 0°');
  assert.equal(direction('359.4'), 'DIRECTION 359°');
  assert.equal(direction('0.4'), 'DIRECTION 0°');
});

test('overlay glyphs and native badges shrink alike with distance', () => {
  assert.equal(markerScale(100), 1.15);
  assert.equal(markerScale(40_000), 0.45);
  assert.equal(markerScale(90_000), 0.45);
  const t = Math.pow((20_250 ** 2 - 500 ** 2) / (40_000 ** 2 - 500 ** 2), 0.2);
  const expectedMid = 1.15 + (0.45 - 1.15) * t;
  assert.ok(Math.abs(markerScale(20_250) - expectedMid) < 1e-9);
});

/** A photoreal scene: the globe hidden, the rendered surface read by depth samples. */
function photoreal(h, heightAt = () => 172) {
  const scene = h.state.viewer.scene;
  h.state.viewer.camera.directionWC = Cesium.Cartesian3.UNIT_X;
  scene.globe.show = false;
  scene.sampleHeightSupported = true;
  rendererOf(h.state.viewer).globe = {
    isSettled: () => true,
    isGlobeVisible: () => scene.globe.show,
  };
  const sampled = [];
  scene.sampleHeight = (carto) => {
    sampled.push(carto);
    return heightAt(Cesium.Math.toDegrees(carto.latitude));
  };
  return sampled;
}

const anchorHeight = (h, id) =>
  Cesium.Cartographic.fromCartesian(
    alprMarkers.read(h.carrier(id))?.canvasPosition,
  ).height;

const near = (value, expected) =>
  value !== null && Math.abs(value - expected) < 0.01;

function assertAnchor(h, id, expected, message) {
  const height = anchorHeight(h, id);
  assert.ok(
    near(height, expected),
    message ?? `${id} anchored at ${height}, expected ${expected}`,
  );
}

/** Run sampling frames until none is queued, waiting out the 250 ms look-again. */
function settle(t, h, rounds = 400) {
  for (let i = 0; i < rounds; i++) if (!h.frame()) t.mock.timers.tick(250);
}

test('a still view replaces floor anchors with the rendered surface, within the floor window', (t) => {
  // Floors come from ~111 m cells; on a slope a badge floated above the mesh.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const h = harness(t, 2, { floor: 150 });
  const sampled = photoreal(h, (latitude) => (latitude > 30.00005 ? 400 : 172));
  h.overlay.sync(h.records);
  h.paint();
  assertAnchor(h, 'camera:0', 151.5, 'floor anchor first');
  assert.equal(h.frame(), true, 'the paint queued a sampling frame');
  assert.equal(
    sampled.length,
    0,
    'no depth samples while the camera may still be moving',
  );
  settle(t, h);
  assertAnchor(h, 'camera:0', 173.5, 'rendered surface once still');
  assertAnchor(h, 'camera:1', 151.5, 'a rooftop-height sample is rejected');
  assert.equal(sampled.length, 2);
  h.paint();
  settle(t, h);
  assert.equal(sampled.length, 2, 'each anchor is checked once');
});

test('a paint never samples the surface; settled frames take one sample each', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const h = harness(t, 8);
  const sampled = photoreal(h);
  h.overlay.sync(h.records);
  h.paint();
  h.paint();
  assert.equal(sampled.length, 0, 'no sample inside a paint');
  // Cold floor cells: each camera draws at once on a provisional anchor (the
  // loaded terrain here, 150 m, plus the marker lift), not yet checked.
  assert.ok(h.draw.length > 0, 'provisional anchors paint on the overlay');
  for (const record of h.records) {
    assertAnchor(h, record.id, 151.5);
    assert.equal(alprMarkers.read(h.carrier(record.id)).provisional, true);
  }
  const paints = h.paints;
  // First sampling frame records camera pose without taking a depth sample.
  assert.equal(h.frame(), true);
  assert.equal(sampled.length, 0, 'no depth sample before camera proves still');
  t.mock.timers.tick(250);
  for (let taken = 1; taken <= 8; taken++) {
    assert.equal(h.frame(), true);
    assert.equal(sampled.length, taken, 'one sample per settled frame');
  }
  for (const record of h.records) {
    assertAnchor(h, record.id, 173.5);
    assert.equal(alprMarkers.read(h.carrier(record.id)).provisional, false);
  }
  assert.ok(h.paints > paints, 'a checked anchor asks for a paint');
  h.paint();
  assert.ok(h.draw.length > 0, 'anchored cameras paint on the overlay');
});

test('a drawn globe is read from its terrain, never depth-sampled', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const h = harness(t, 3, { floor: 150 });
  const sampled = photoreal(h);
  const scene = h.state.viewer.scene;
  scene.globe.show = true;
  let reads = 0;
  scene.globe.getHeight = () => {
    reads++;
    return 172;
  };
  h.overlay.sync(h.records);
  h.paint();
  settle(t, h);
  assert.equal(sampled.length, 0);
  assert.equal(reads, 3);
  // The same anchor the depth sample gave: the surface plus the marker lift.
  for (const record of h.records) assertAnchor(h, record.id, 173.5);
});

/** Turn the layer off, then on again: markers are built afresh. */
function toggle(h, between = () => {}) {
  h.state.enabled = false;
  h.overlay.clear();
  between();
  h.state.enabled = true;
  h.rebuildMarkers();
  h.overlay.sync(h.records);
  h.paint();
}

test('surface answers outlive rebuilt markers and a re-enable, until the map changes', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const h = harness(t, 4, { floor: 150 });
  const sampled = photoreal(h);
  h.overlay.sync(h.records);
  h.paint();
  settle(t, h);
  assert.equal(sampled.length, 4);
  const before = h.records.map((record) => anchorHeight(h, record.id));

  toggle(h);
  settle(t, h);
  toggle(h);
  settle(t, h);
  assert.equal(sampled.length, 4, 'no camera is sampled again');
  assert.deepEqual(
    h.records.map((record) => anchorHeight(h, record.id)),
    before,
  );

  // A camera that moved is a different question.
  h.records[0] = { ...h.records[0], latitude: h.records[0].latitude + 0.001 };
  toggle(h);
  settle(t, h);
  assert.equal(sampled.length, 5);

  h.mapChanged();
  h.paint();
  settle(t, h);
  assert.equal(sampled.length, 9, 'a new map surface is sampled afresh');
});

test('a bearing wedge is plain ECEF at the apex and its two far corners', () => {
  const record = { latitude: 30.26, longitude: -97.74, directionDeg: 90 };
  const wedge = directionWedgePositions(record, 150, (lat) =>
    lat > 30.26 ? 160 : null,
  );
  assert.equal(wedge.length, 3);
  const apex = Cesium.Cartesian3.fromDegrees(-97.74, 30.26, 150);
  assert.deepEqual({ ...wedge[0] }, { x: apex.x, y: apex.y, z: apex.z });
  const heights = wedge.map(
    (p) =>
      Cesium.Cartographic.fromCartesian(new Cesium.Cartesian3(p.x, p.y, p.z))
        .height,
  );
  // The corner north of the apex takes the sampled height; the other falls back.
  assert.ok(heights.some((h) => Math.abs(h - 160) < 1e-6));
  assert.ok(heights.slice(1).some((h) => Math.abs(h - 150) < 1e-6));
});

test('anchors wait for the surface heights answer from: the globe’s terrain while shown, else the shown 3D tiles', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const h = harness(t, 1, { floor: 150 });
  const scene = h.state.viewer.scene;
  h.state.viewer.camera.directionWC = Cesium.Cartesian3.UNIT_X;
  scene.sampleHeightSupported = true;
  let samples = 0;
  scene.sampleHeight = () => (samples++, 172);
  // The renderer's own `surface` rule; a non-base tileset still streaming
  // over a hidden globe leaves it unsettled.
  let surface = false;
  const asked = new Set();
  rendererOf(h.state.viewer).globe = {
    isSettled: (kind) => (asked.add(kind), kind === 'surface' ? surface : true),
    isGlobeVisible: () => false,
  };
  h.overlay.sync(h.records);
  h.paint();
  settle(t, h, 8);
  assert.equal(samples, 0, 'no samples while the surface streams');
  assert.deepEqual([...asked], ['surface']);
  surface = true;
  settle(t, h);
  assert.ok(samples > 0, 'sampled once it has loaded');
});

test('without height sampling no sample is spent, and the terrain anchors only while the globe is drawn', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  for (const shown of [true, false]) {
    const h = harness(t, 1);
    let samples = 0;
    h.state.viewer.scene.sampleHeight = () => (samples++, 172);
    const renderer = rendererOf(h.state.viewer);
    renderer.capabilities = new Set();
    renderer.globe = { isSettled: () => true, isGlobeVisible: () => shown };
    h.overlay.sync(h.records);
    h.paint();
    settle(t, h);
    h.paint();
    assert.equal(samples, 0, 'nothing sampled without the capability');
    assert.equal(
      Boolean(alprMarkers.read(h.carrier('camera:0'))?.canvasPosition),
      shown,
      shown ? 'anchored on the terrain' : 'no terrain under hidden globe',
    );
  }
});

test('a cold floor under photoreal tiles seeds a provisional anchor: terrain, a neighbour, then the ellipsoid; the floor replaces it', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  // No floor, no loaded terrain, no neighbour: the ellipsoid plus the lift.
  let floors = () => null;
  const h = harness(t, 2, { floor: (lat, lon) => floors(lat, lon) });
  const sampled = photoreal(h);
  h.state.viewer.scene.globe.getHeight = () => undefined;
  h.overlay.sync(h.records);
  h.paint();
  for (const record of h.records) {
    const marker = alprMarkers.read(h.carrier(record.id));
    assertAnchor(h, record.id, 1.5);
    assert.equal(marker.provisional, true);
    assert.ok(marker.wedge, 'its direction wedge draws at once');
    assert.equal(h.icon(record.id).color[3], 0.01, 'the canvas owns it');
  }
  assert.ok(h.draw.length > 0);
  assert.equal(sampled.length, 0, 'seeded with no depth pass');
  // camera:0's floor cell resolves mid-move: it takes the floor, and eases.
  floors = (lat) => (lat === h.records[0].latitude ? 150 : null);
  h.paint();
  const first = alprMarkers.read(h.carrier('camera:0'));
  assertAnchor(h, 'camera:0', 151.5);
  assert.equal(first.provisional, false);
  assert.ok(first.refineFrom, 'eases from the provisional anchor');
  assert.equal(
    alprMarkers.read(h.carrier('camera:1')).provisional,
    true,
    'camera:1 still waits',
  );
  // Still and settled, the other is depth-checked like any anchor.
  settle(t, h);
  assertAnchor(h, 'camera:1', 173.5);
  assert.equal(alprMarkers.read(h.carrier('camera:1')).provisional, false);

  // A camera beside a resolved one starts on its neighbour's ground.
  const n = harness(t, 2, {
    floor: (lat) => (lat === 30 ? 150 : null),
  });
  photoreal(n);
  n.state.viewer.scene.globe.getHeight = () => undefined;
  n.overlay.sync(n.records);
  n.paint();
  assertAnchor(n, 'camera:1', 151.5);
  assert.equal(alprMarkers.read(n.carrier('camera:1')).provisional, true);
  // Loaded terrain, where there is some, comes first.
  const tr = harness(t, 1);
  photoreal(tr);
  tr.state.viewer.scene.globe.getHeight = () => 90;
  tr.overlay.sync(tr.records);
  tr.paint();
  assertAnchor(tr, 'camera:0', 91.5);
});

test('a moving camera takes no depth samples even without a floor; once still it samples and remembers', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const h = harness(t, 1);
  const sampled = photoreal(h);
  h.overlay.sync(h.records);
  h.paint();
  assert.equal(h.frame(), true);
  assert.equal(sampled.length, 0, 'no sample before camera proves still');
  // Camera moves between frames: still zero depth passes.
  h.state.viewer.camera.positionWC = Cesium.Cartesian3.fromDegrees(
    -97.0005,
    30,
    500,
  );
  t.mock.timers.tick(250);
  assert.equal(h.frame(), true);
  assert.equal(sampled.length, 0, 'no sample while camera is moving');
  // It draws meanwhile, wedge and all, on its provisional anchor.
  h.paint();
  const moving = alprMarkers.read(h.carrier('camera:0'));
  assert.equal(moving.provisional, true);
  assert.ok(moving.canvasPosition && moving.wedge, 'a wedge while moving');
  assert.equal(sampled.length, 0, 'still no sample');
  // Camera stops moving: now it samples once, anchors, and remembers.
  settle(t, h);
  assert.equal(sampled.length, 1, 'sampled once still');
  assertAnchor(h, 'camera:0', 173.5);
  toggle(h);
  settle(t, h);
  assert.equal(sampled.length, 1, 'restored from remembered surface answers');
  assertAnchor(h, 'camera:0', 173.5);
});

test('surface answers keep the cameras used last', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const h = harness(t, REMEMBERED_SURFACE_ANSWERS + 1, { floor: 150 });
  const sampled = photoreal(h);
  const answer = (from, to) => {
    // Reposition eye over each batch so cameras sit within the 2.5 km close-in range.
    h.state.viewer.camera.positionWC = Cesium.Cartesian3.fromDegrees(
      -97,
      h.records[from].latitude,
      500,
    );
    h.overlay.sync(h.records.slice(from, to));
    h.paint();
    settle(t, h, 2 * MAX_CANVAS_FRUSTUMS);
  };
  for (let i = 0; i < REMEMBERED_SURFACE_ANSWERS; i += MAX_CANVAS_FRUSTUMS)
    answer(i, i + MAX_CANVAS_FRUSTUMS);
  assert.equal(sampled.length, REMEMBERED_SURFACE_ANSWERS);
  h.rebuildMarkers();
  answer(0, 1);
  assert.equal(sampled.length, REMEMBERED_SURFACE_ANSWERS, 'camera:0 restored');
  // One answer more drops the camera used longest ago: camera:1, not camera:0.
  answer(REMEMBERED_SURFACE_ANSWERS, REMEMBERED_SURFACE_ANSWERS + 1);
  h.rebuildMarkers();
  answer(0, 2);
  assert.equal(sampled.length, REMEMBERED_SURFACE_ANSWERS + 2);
  const last = Cesium.Math.toDegrees(sampled.at(-1).latitude);
  assert.equal(Math.round((last - 30) * 10000), 1, 'camera:1 is asked again');
});

test('a map change heard while the layer is off drops the old surface answers', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const h = harness(t, 1, { floor: 150 });
  photoreal(h);
  const scene = h.state.viewer.scene;
  h.overlay.sync(h.records);
  h.paint();
  settle(t, h);
  assertAnchor(h, 'camera:0', 173.5, 'photoreal answer');
  let reads = 0;
  scene.globe.getHeight = () => (reads++, 152);
  toggle(h, () => {
    scene.globe.show = true;
    h.mapChanged();
  });
  settle(t, h);
  assert.ok(reads > 0, 'the new terrain is read');
  assertAnchor(h, 'camera:0', 153.5);
});

test('a drawn globe is read again on a rebuild, as finer terrain loads', (t) => {
  // A terrain globe can change under a camera with no map change: a finer
  // tile, or real terrain replacing a flat fallback.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const h = harness(t, 1, { floor: 150 });
  const sampled = photoreal(h);
  const scene = h.state.viewer.scene;
  scene.globe.show = true;
  let terrain = 150;
  scene.globe.getHeight = () => terrain;
  h.overlay.sync(h.records);
  h.paint();
  settle(t, h);
  assertAnchor(h, 'camera:0', 151.5);
  terrain = 165;
  toggle(h);
  settle(t, h);
  assertAnchor(h, 'camera:0', 166.5);
  assert.equal(sampled.length, 0, 'never depth-sampled');
});

test('a roof checked before its floor resolved follows the floor, and a rebuild samples nothing again', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const h = harness(t, 1);
  const sampled = photoreal(h, () => 400);
  h.overlay.sync(h.records);
  h.paint();
  settle(t, h);
  assertAnchor(h, 'camera:0', 401.5, 'no floor yet: the roof');
  const taken = sampled.length;
  h.setFloor(150);
  h.paint();
  assertAnchor(h, 'camera:0', 151.5, 'the floor, once it resolves');
  h.setFloor(null);
  toggle(h);
  assertAnchor(
    h,
    'camera:0',
    151.5,
    'a cold floor cell keeps the accepted height',
  );
  h.setFloor(167);
  toggle(h);
  assertAnchor(h, 'camera:0', 168.5, 'a revised floor');
  settle(t, h);
  assert.equal(sampled.length, taken, 'nothing sampled again');
});

test('a camera whose sample missed is asked again after the others, one sample per frame', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  // camera:0, nearest, and camera:1 have no floor; camera:2 has one.
  const index = (latitude) => Math.round((latitude - 30) * 10000);
  const h = harness(t, 3, {
    floor: (latitude) => (index(latitude) === 2 ? 150 : null),
  });
  let asked = 0;
  const order = [];
  const sampled = photoreal(h, (latitude) => {
    const camera = index(latitude);
    order.push(`camera:${camera}`);
    if (camera === 0 && asked++ === 0) return undefined;
    return camera === 2 ? 165 : 172;
  });
  h.overlay.sync(h.records);
  h.paint();
  let most = 0;
  for (let i = 0; i < 60; i++) {
    const before = sampled.length;
    if (!h.frame()) t.mock.timers.tick(250);
    most = Math.max(most, sampled.length - before);
  }
  assert.equal(most, 1, 'one sample per frame at most');
  assertAnchor(h, 'camera:1', 173.5, 'anchored and checked');
  assertAnchor(h, 'camera:2', 166.5, 'checked');
  assertAnchor(h, 'camera:0', 173.5, 'asked again after a miss');
  assert.deepEqual(
    order,
    ['camera:0', 'camera:1', 'camera:2', 'camera:0'],
    'the camera that missed goes after the others',
  );
});

test('a paint after the retry window still queues a sample', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const h = harness(t, 1, { floor: 150 });
  const sampled = photoreal(h);
  let settled = false;
  rendererOf(h.state.viewer).globe.isSettled = () => settled;
  h.overlay.sync(h.records);
  h.paint();
  settle(t, h, 200); // tiles stream for longer than the 15 s window
  assert.equal(sampled.length, 0);
  settled = true;
  h.paint();
  settle(t, h, 20);
  assert.equal(sampled.length, 1);
  assertAnchor(h, 'camera:0', 173.5);
});

test('one late paint recovers a miss after the retry window', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const h = harness(t, 1);
  let answer;
  photoreal(h, () => answer);
  h.overlay.sync(h.records);
  h.paint();
  settle(t, h, 200);
  assert.equal(h.frame(), false, 'idle after the window');
  answer = 172;
  h.paint();
  while (h.frame());
  assert.ok(
    alprMarkers.read(h.carrier('camera:0'))?.canvasPosition,
    'anchored after one late paint',
  );
});

test('a globe port that cannot say whether the globe is drawn depth-samples, as without one', (t) => {
  // A Cesium scene made with `globe: false`: photoreal tiles only.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const h = harness(t, 2, {
    floor: (latitude) => (latitude > 30.00005 ? 150 : null),
  });
  const scene = h.state.viewer.scene;
  h.state.viewer.camera.directionWC = Cesium.Cartesian3.UNIT_X;
  scene.globe = undefined;
  scene.sampleHeightSupported = true;
  scene.sampleHeight = () => 172;
  rendererOf(h.state.viewer).globe = { isSettled: () => true };
  h.overlay.sync(h.records);
  h.paint();
  settle(t, h);
  assertAnchor(h, 'camera:0', 173.5, 'the floorless camera');
  assertAnchor(h, 'camera:1', 173.5, 'the floor anchor');
});

test('a viewer no renderer is bound to reads its globe port too', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const h = harness(t, 1, { floor: 150, bound: false });
  const viewer = h.state.viewer;
  let settled = false;
  provideUnboundGlobe(
    only(viewer, { isGlobeVisible: () => true, isSettled: () => settled }),
  );
  t.after(() => provideUnboundGlobe(null));
  viewer.camera.directionWC = Cesium.Cartesian3.UNIT_X;
  viewer.scene.globe.getHeight = () => 145;
  viewer.scene.sampleHeightSupported = true;
  let samples = 0;
  viewer.scene.sampleHeight = () => (samples++, 172);
  h.overlay.sync(h.records);
  h.paint();
  settle(t, h, 8);
  assertAnchor(h, 'camera:0', 151.5, 'unsettled: the floor');
  settled = true;
  settle(t, h);
  assertAnchor(h, 'camera:0', 146.5, 'the drawn terrain');
  assert.equal(samples, 0, 'a drawn globe is never depth-sampled');
});

test('sampling advances on paints alone when the host stops animation frames', (t) => {
  // Embed mode: a host that reports the panel hidden stops animation frames,
  // and keepPanelRendering (src/app/panelRendering.js) draws from a 33 ms timer.
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  // camera:0 has no floor yet; camera:1 sits on a 150 m floor cell.
  const h = harness(t, 2, { floor: (lat) => (lat > 30.00005 ? 150 : null) });
  const sampled = photoreal(h, () => 172);
  h.overlay.sync(h.records);
  // Paints keep coming from the panel timer; h.frame() is never called,
  // as no animation frame is ever delivered.
  let most = 0;
  for (let i = 0; i < 100; i++) {
    const before = sampled.length;
    h.paint();
    t.mock.timers.tick(33);
    most = Math.max(most, sampled.length - before);
  }
  assertAnchor(h, 'camera:0', 173.5, 'the floorless camera gets its anchor');
  assertAnchor(h, 'camera:1', 173.5, 'the floor anchor is checked');
  assert.ok(most <= 1, 'still at most one depth sample per panel frame');
});

/** What presentation.renderRecords does to a kept marker whose record moved. */
function moveRecord(h, latitude) {
  const carrier = h.carrier('camera:0');
  const marker = alprMarkers.write(carrier);
  const next = { ...h.records[0], latitude };
  // presentation.js: same id, new coordinates, the carrier is kept.
  marker.canvasPosition = null;
  marker.displayPosition = null;
  marker.wedge = null;
  marker.record = next;
  h.records[0] = next;
  h.overlay.sync(h.records);
}

test('a camera whose coordinates change gets a fresh depth sample', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  // A at 30.0000 (no floor yet, roof-free sample 172), B at 30.0002
  // (floor 150, surface 160).
  const atB = (latitude) => latitude > 30.0001;
  const h = harness(t, 1, {
    floor: (latitude) => (atB(latitude) ? 150 : null),
  });
  const calls = [];
  photoreal(h, (latitude) => {
    calls.push(latitude);
    return atB(latitude) ? 160 : 172;
  });
  h.overlay.sync(h.records);
  h.paint();
  settle(t, h);
  assertAnchor(h, 'camera:0', 173.5, 'A, checked before its floor resolved');
  calls.length = 0;
  moveRecord(h, 30.0002);
  h.paint();
  assertAnchor(h, 'camera:0', 151.5, 'B, on its floor');
  h.paint();
  assertAnchor(
    h,
    'camera:0',
    151.5,
    "a second paint does not apply A's sample",
  );
  settle(t, h);
  assert.equal(calls.length, 1, 'B is sampled once');
  assertAnchor(h, 'camera:0', 161.5, "B's own surface");
  toggle(h);
  assertAnchor(h, 'camera:0', 161.5, "a rebuild restores B's answer");
  assert.equal(calls.length, 1, 'nothing sampled again');
});

test('the street overlay paints in the z4 surface lane, under camera thumbnails and callouts', (t) => {
  const previousImage = globalThis.Image;
  globalThis.Image = class {};
  t.after(() => {
    if (previousImage === undefined) delete globalThis.Image;
    else globalThis.Image = previousImage;
  });
  const registrations = [];
  const overlay = createAlprOverlay({
    state: { enabled: false, markers: createAlprMarkerSet() },
    services: {
      overlays: {
        registerPaintLane(laneId, _painter, options) {
          registrations.push({ laneId, options });
          return {
            setActive() {},
            requestPaint() {},
            unregister() {},
          };
        },
        subscribeMapStack: () => () => {},
      },
    },
  });
  overlay.init();
  assert.equal(registrations.length, 1);
  // The lowest lane, on the z4 surface canvas: ambient thumbnails (z4
  // entries, painted after it), detection brackets (z5) and every card and
  // the selected callout (z6, the shared canvas) paint above its badges.
  assert.equal(registrations[0].laneId, 'surface-marker');
  assert.equal(registrations[0].options.target, 'surface');
  overlay.destroy();
});

test('a canvas-owned marker keeps the sprite it wore while the street badge loads cold', (t) => {
  const h = harness(t, 3, {
    floor: 150,
    atlas: { accent: '#ff5f87', selectedAccent: '#ff6474' },
  });
  // Images that load when the test says so, as a cold SVG data URL does a
  // frame or two after it is first asked for.
  const loading = [];
  globalThis.Image = class {
    complete = false;
    naturalWidth = 0;
    set src(url) {
      this.url = url;
      loading.push(this);
    }
    get src() {
      return this.url;
    }
  };
  const load = () => {
    for (const image of loading.splice(0))
      Object.assign(image, { complete: true, naturalWidth: 96 });
  };
  const owned = () =>
    [...h.markers.values()].filter(
      (carrier) => alprMarkers.read(carrier)?.canvasOwned,
    ).length;
  const glyphs = () => h.draw.filter((value) => value !== 'wedge');
  h.overlay.sync(h.records);
  // The flat glow head, cold: the icons keep the markers until it loads.
  h.paint();
  assert.equal(owned(), 0, 'nothing to paint yet: the icons draw them');
  load();
  h.paint();
  assert.equal(owned(), 3, 'the canvas draws them once its sprite loaded');
  const glow = glyphs().at(-1);
  assert.equal(glyphs().length, 3);

  // The view reaches the street tier: the badge has never been drawn.
  h.draw.length = 0;
  h.markers.setAtlasView(0, true);
  h.paint();
  assert.equal(loading.length, 1, 'the badge is still loading');
  assert.equal(owned(), 3, 'no marker is handed back for the frames it takes');
  assert.deepEqual(
    glyphs(),
    [glow, glow, glow],
    'each keeps the sprite it wore',
  );
  for (const record of h.records)
    assert.equal(h.icon(record.id).show, true, 'and stays a pick target');

  h.draw.length = 0;
  load();
  h.paint();
  assert.equal(owned(), 3);
  assert.equal(glyphs().length, 3);
  assert.notEqual(glyphs()[0], glow, 'the badge once it has loaded');
});

test('a failed atlas badge decode releases canvas ownership and does not poison later selections', (t) => {
  const h = harness(t, 3, {
    floor: 150,
    atlas: { accent: '#c96f85', selectedAccent: '#e2a357' },
  });
  const prior = globalThis.Image;
  t.after(() => {
    globalThis.Image = prior;
  });
  const loading = [];
  globalThis.Image = class FakeImage {
    constructor() {
      this.complete = false;
      this.naturalWidth = 0;
    }
    set src(url) {
      this.url = url;
      loading.push(this);
    }
    get src() {
      return this.url;
    }
  };
  const succeed = () => {
    for (const image of loading.splice(0)) {
      Object.assign(image, { complete: true, naturalWidth: 96 });
      image.onload?.();
    }
  };
  const fail = () => {
    for (const image of loading.splice(0)) {
      Object.assign(image, { complete: true, naturalWidth: 0 });
      image.onerror?.();
    }
  };
  const isOwned = (id) =>
    Boolean(alprMarkers.read(h.markers.get(id))?.canvasOwned);

  // Load unselected street badge first so marker 0 becomes canvas-owned.
  h.markers.setAtlasView(0, true);
  h.overlay.sync(h.records);
  h.paint();
  succeed();
  h.paint();
  assert.equal(isOwned(h.records[0].id), true);

  // Select marker 0; force the selected badge image decode to fail.
  h.state.selectedId = h.records[0].id;
  alprMarkers.write(h.markers.get(h.records[0].id)).selected = true;
  h.paint();
  assert.equal(loading.length, 1, 'selected badge started loading');
  assert.equal(
    isOwned(h.records[0].id),
    true,
    'holds prior sprite while decode is in flight',
  );
  fail();
  // Next paint sees the failure: releases canvas ownership cleanly instead of
  // staying stuck on the unselected glyph forever.
  h.draw.length = 0;
  h.paint();
  assert.equal(
    isOwned(h.records[0].id),
    false,
    'failed badge hands ownership back to native icon',
  );
  assert.equal(h.icon(h.records[0].id).show, true);

  // A subsequent selection/paint retries cleanly (failed entry was evicted).
  h.paint();
  assert.equal(loading.length, 1, 'evicted failed sprite retries cleanly');
  succeed();
  h.paint();
  assert.equal(
    isOwned(h.records[0].id),
    true,
    'canvas reclaims ownership once selected badge decodes',
  );
});

test('a shared ALPR badge decode failure releases all cameras in one pass and stops error repaints', (t) => {
  const h = harness(t, 3, {
    floor: 150,
    atlas: { accent: '#c96f85', selectedAccent: '#e2a357' },
  });
  const prior = globalThis.Image;
  t.after(() => {
    globalThis.Image = prior;
  });
  const loading = [];
  globalThis.Image = class FakeImage {
    constructor() {
      this.complete = false;
      this.naturalWidth = 0;
    }
    set src(url) {
      this.url = url;
      loading.push(this);
    }
    get src() {
      return this.url;
    }
  };
  const succeed = () => {
    for (const image of loading.splice(0)) {
      Object.assign(image, { complete: true, naturalWidth: 96 });
      image.onload?.();
    }
  };
  const fail = () => {
    for (const image of loading.splice(0)) {
      Object.assign(image, { complete: true, naturalWidth: 0 });
      image.onerror?.();
    }
  };
  const ownedCount = () =>
    h.records.filter((r) => alprMarkers.read(h.markers.get(r.id))?.canvasOwned)
      .length;

  // All 3 cameras start canvas-owned on the flat glow head.
  h.overlay.sync(h.records);
  h.paint();
  succeed();
  h.paint();
  assert.equal(ownedCount(), 3);

  // Transition all 3 cameras onto the shared street badge; force decode failure.
  h.markers.setAtlasView(0, true);
  h.paint();
  assert.equal(loading.length, 1, 'one shared decode for all 3 cameras');
  assert.equal(ownedCount(), 3, 'all 3 hold prior sprite while loading');

  fail();
  // One paint pass must release ALL 3 cameras without starting another decode.
  h.paint();
  assert.equal(
    ownedCount(),
    0,
    'all 3 cameras release canvas ownership in the same pass',
  );
  assert.equal(
    loading.length,
    0,
    'no mid-pass eviction re-triggered a second decode',
  );

  // A subsequent paint retries once; if it fails while unowned, it does not loop.
  h.paint();
  assert.equal(loading.length, 1);
  fail();
  assert.equal(loading.length, 0);
  assert.equal(ownedCount(), 0);

  // Once a later retry succeeds, all 3 cameras reclaim canvas ownership.
  h.paint();
  assert.equal(loading.length, 1);
  succeed();
  h.paint();
  assert.equal(ownedCount(), 3);
});
