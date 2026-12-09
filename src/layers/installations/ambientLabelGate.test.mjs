// src/layers/installations/ambientLabelGate.test.mjs — from a country-wide
// view out to the globe the Detection overlay names no ambient installation;
// descending names them a few at a time, largest first and apart on screen;
// a badge's label clears the badge as drawn.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from 'cesium';
import { createControls } from './controls.js';
import { createNamedMarkers } from './namedMarkers.js';
import {
  AMBIENT_LABEL_CAP_STOPS,
  AMBIENT_LABEL_HYSTERESIS_RATIO,
  AMBIENT_LABEL_MIN_SEPARATION_PX,
  ambientLabelCapFor,
  createAmbientLabelGate,
} from './policy.js';
import {
  createLocalInfrastructureOverlayEntry,
  createLocalInfrastructureOverlayPublisher,
  selectLocalInfrastructureOverlayCohort,
} from '../../data/localGeojsonCore.js';
import {
  SPATIAL_FACILITY_MARKER_SIZE_PX,
  SPATIAL_FACILITY_OBSTACLE_HALF_EXTENT_PX,
  SPATIAL_FACILITY_SELECTED_SCALE,
  SPATIAL_MARKER_LABEL_CLEARANCE_PX,
  markerLabelClearance,
} from '../../data/spatialHierarchy.js';
import {
  altitudeFade,
  placementVariants,
} from '../../overlays/worldOverlayDraw.js';
import { bindFakeCesiumCamera } from '../../testSupport/fakeCameraPort.mjs';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';
import {
  fakeSceneFrame,
  fakeSceneQuery,
} from '../../testSupport/fakeCesiumScene.mjs';

const WIDTH = 1280;
const PX_PER_DEGREE = 100;

/** Named sites along the equator, largest first, `lons[i]` degrees east. */
const sitesAt = (lons) =>
  lons.map((longitude, i) => ({
    id: `osm:military:w${i}`,
    name: `Site ${i}`,
    class: 'base',
    namedArea: true,
    areaM2: 1e9 / (i + 1),
    latitude: 0,
    longitude,
    pointOnly: true,
  }));

function setup(t, { presentation = null, lons }) {
  // A flat map: a site `lon` degrees east is drawn 100 px per degree right
  // of centre, whatever the eye's altitude.
  t.mock.method(C.SceneTransforms, 'worldToWindowCoordinates', (_s, p) => {
    const lon = C.Math.toDegrees(C.Cartographic.fromCartesian(p).longitude);
    return new C.Cartesian2(WIDTH / 2 + lon * PX_PER_DEGREE, 300);
  });
  let labels = [];
  let obstacles = null;
  const overlayHost = {
    setEntries: (_id, entries) => (labels = entries),
    clearSource() {},
    setVisible() {},
    setMarkerObstacles: (id, xy, count, halfExtentPx) =>
      (obstacles = {
        id,
        xy: Array.from(xy.subarray(0, count * 2)),
        halfExtentPx,
      }),
  };
  const camera = {
    changed: new C.Event(),
    moveEnd: new C.Event(),
    directionWC: new C.Cartesian3(-1, 0, 0),
  };
  const eyeAt = (altitudeM) => {
    camera.positionWC = C.Cartesian3.fromDegrees(0, 0, altitudeM);
    camera.positionCartographic = C.Cartographic.fromDegrees(0, 0, altitudeM);
  };
  eyeAt(12_000_000);
  const records = sitesAt(lons);
  const state = {
    viewer: {
      camera,
      scene: {
        canvas: { clientWidth: WIDTH, clientHeight: 800 },
        preRender: new C.Event(),
        primitives: { add: (p) => p, remove() {} },
      },
    },
    enabled: true,
    records,
    recordById: new Map(records.map((r) => [r.id, r])),
    selectedId: null,
  };
  bindFakeCesiumCamera(state.viewer, {
    draw: fakeDrawPort(),
    query: fakeSceneQuery(state.viewer),
    frame: fakeSceneFrame(state.viewer),
  });
  const parts = { rendering: { installationSurfaceHeightM: () => 0 } };
  const ctx = {
    state,
    services: { render: { governorRequestRender() {} } },
    parts,
    source: {},
    overlayHost,
    presentation,
  };
  parts.namedMarkers = createNamedMarkers(ctx);
  const controls = createControls(ctx).methods;
  parts.namedMarkers.sync(records);
  return {
    state,
    records,
    markers: parts.namedMarkers,
    labels: () => labels,
    obstacles: () => obstacles,
    /** The sites Detection is handed from `altitudeM`, by record index. */
    detectedFrom(altitudeM) {
      eyeAt(altitudeM);
      parts.namedMarkers.refresh();
      return controls
        .getDetectableObjects()
        .map((obj) => records.findIndex((r) => r.id === obj.sourceId));
    },
    detectables: () => controls.getDetectableObjects(),
  };
}

test('the cap is none from a country-wide view to the globe, every site near the ground, and never grows with altitude', () => {
  for (const altitudeM of [
    1_000_000, 1_200_000, 4_500_000, 12_000_000, 25_000_000,
  ])
    assert.equal(ambientLabelCapFor(altitudeM), 0, `${altitudeM} m names none`);
  for (const altitudeM of [500, 20_000, 75_000])
    assert.equal(ambientLabelCapFor(altitudeM), Number.POSITIVE_INFINITY);
  // An eye with no altitude names nothing rather than everything.
  assert.equal(ambientLabelCapFor(Number.NaN), 0);
  for (const [altitudeM, cap] of AMBIENT_LABEL_CAP_STOPS)
    assert.equal(ambientLabelCapFor(altitudeM), cap);
  let previous = Number.POSITIVE_INFINITY;
  for (let altitudeM = 60_000; altitudeM < 2_000_000; altitudeM *= 1.03) {
    const cap = ambientLabelCapFor(altitudeM);
    assert.ok(cap <= previous, `cap grew at ${Math.round(altitudeM)} m`);
    // A descent adds a few names at a time, never a screenful at once.
    if (Number.isFinite(previous))
      assert.ok(previous - cap <= 2, `cap fell by ${previous - cap}`);
    previous = cap;
  }
});

test('an eye resting on a cap step holds its cap; a real zoom moves it', () => {
  const gate = createAmbientLabelGate();
  // Where the bare cap steps from 5 to 4, halfway from 350 km to 600 km.
  const stepM = Math.sqrt(350_000 * 600_000);
  assert.notEqual(
    ambientLabelCapFor(stepM * 0.99),
    ambientLabelCapFor(stepM * 1.01),
    'the bare cap steps here',
  );
  const held = gate.capFor(stepM * 0.99);
  for (const jitter of [1.01, 0.98, 1.03, 0.97, 1.05, 0.99])
    assert.equal(gate.capFor(stepM * jitter), held, `held at ×${jitter}`);
  const out = stepM * AMBIENT_LABEL_HYSTERESIS_RATIO * 1.5;
  assert.equal(gate.capFor(out), ambientLabelCapFor(out));
  assert.ok(gate.capFor(out) < held);
  gate.reset();
  assert.equal(gate.capFor(stepM * 1.01), ambientLabelCapFor(stepM * 1.01));
});

test('from globe and continental altitudes Detection is handed no ambient installation, and the dots stay', (t) => {
  const h = setup(t, { lons: [0, 2, -2, 4, -4, 6] });
  for (const altitudeM of [12_000_000, 4_500_000, 2_500_000, 1_200_000]) {
    assert.deepEqual(h.detectedFrom(altitudeM), [], `${altitudeM} m`);
    assert.equal(h.markers.stats().ambientLabelCap, 0);
    assert.equal(h.markers.stats().pointsOnScreen, 6, 'every dot is drawn');
  }
  // The selected site is still handed over, for its bracket: the overlay's
  // selected card names it.
  h.state.selectedId = h.records[3].id;
  h.markers.sync(h.records);
  const detected = h.detectables();
  assert.deepEqual(
    detected.map((obj) => [obj.sourceId, obj.skipLabel]),
    [[h.records[3].id, true]],
  );
});

test('a descent names sites a few at a time, largest first, and never drops one it named', (t) => {
  // Five sites 250 px apart, all on screen.
  const h = setup(t, { lons: [0, 2.5, -2.5, 5, -5] });
  let previous = [];
  const counts = [];
  for (let altitudeM = 1_500_000; altitudeM > 50_000; altitudeM /= 1.2) {
    const detected = h.detectedFrom(altitudeM);
    // Largest first: the sites named are the first of the area order.
    assert.deepEqual(
      detected,
      detected.map((_, i) => i),
      `${Math.round(altitudeM)} m`,
    );
    assert.ok(detected.length >= previous.length, 'a zoom in drops no name');
    assert.ok(detected.length - previous.length <= 2, 'no burst of names');
    counts.push(detected.length);
    previous = detected;
  }
  assert.equal(counts[0], 0);
  assert.equal(counts.at(-1), 5, 'near the ground every site in view');
  assert.ok(new Set(counts).size >= 4, `revealed in steps: ${counts}`);
});

test('capped names keep apart on screen and off-screen sites take no slot', (t) => {
  // Site 1 is 40 px from site 0; site 2 is off screen (9° = 900 px right).
  const h = setup(t, { lons: [0, 0.4, 9, -3, 3, -0.3, 5] });
  assert.equal(ambientLabelCapFor(500_000), 4);
  const detected = h.detectedFrom(500_000);
  assert.deepEqual(detected, [0, 3, 4, 6]);
  for (const a of detected)
    for (const b of detected)
      if (a !== b)
        assert.ok(
          Math.abs(h.records[a].longitude - h.records[b].longitude) *
            PX_PER_DEGREE >=
            AMBIENT_LABEL_MIN_SEPARATION_PX,
        );
  // Near the ground the cap and its spacing are lifted: every site on screen.
  assert.deepEqual(h.detectedFrom(40_000), [0, 1, 3, 4, 5, 6]);
});

/** A label box's distance from a marker centre on the side it was placed. */
function clearanceOf({ corner, rect }, anchor) {
  if (corner === 'above') return anchor.y - (rect.y + rect.h);
  if (corner === 'below') return rect.y - anchor.y;
  if (corner === 'left') return anchor.x - (rect.x + rect.w);
  return rect.x - anchor.x;
}

/** Where the shared host stands an entry's 120 x 18 label on each side. */
function sidesOf(entry) {
  // As worldOverlay.js's anchorRadiusPx branch sets the placement input.
  const gap =
    entry.anchorRadiusPx + Math.max(entry.minAnchorGapPx, entry.anchorRadiusPx);
  const anchor = { x: 640, y: 400 };
  return ['above', 'below', 'left', 'right'].map((preferred) => {
    const [placement] = placementVariants({
      anchorX: anchor.x,
      anchorY: anchor.y,
      width: 120,
      height: 18,
      viewportWidth: WIDTH,
      viewportHeight: 800,
      gap,
      preferred,
      leaderOffset: entry.anchorRadiusPx,
      continuous: false,
    });
    assert.equal(placement.corner, preferred);
    return clearanceOf(placement, anchor);
  });
}

test('a badge label stands clear of the badge as drawn, on all four sides, resting and selected', (t) => {
  const h = setup(t, {
    lons: [0, 3],
    presentation: {
      markerStyle: 'badge',
      overlayOptions: { variant: 'label', gapPx: 20, leaderOffsetPx: 13 },
    },
  });
  h.state.selectedId = h.records[1].id;
  h.markers.sync(h.records);
  const [selected, resting] = h.labels();
  assert.equal(selected.id, h.records[1].id);
  const restingRadius = SPATIAL_FACILITY_MARKER_SIZE_PX / 2;
  const selectedRadius = restingRadius * SPATIAL_FACILITY_SELECTED_SCALE;
  assert.equal(resting.anchorRadiusPx, restingRadius);
  assert.equal(selected.anchorRadiusPx, selectedRadius);
  for (const [entry, radius] of [
    [resting, restingRadius],
    [selected, selectedRadius],
  ])
    for (const clearance of sidesOf(entry))
      assert.ok(
        clearance - radius >= SPATIAL_MARKER_LABEL_CLEARANCE_PX,
        `label ${clearance - radius} px from the rim`,
      );
  // Deselecting returns the label to the resting badge's clearance.
  h.state.selectedId = null;
  h.markers.sync(h.records);
  for (const entry of h.labels())
    assert.equal(entry.anchorRadiusPx, restingRadius);
});

test('a Data Centers or Dams badge label takes the same clearance; a pin keeps its own gap', () => {
  const base = {
    id: 'dc-1',
    layerId: 'local-datacenters',
    position: { x: 1, y: 2, z: 3 },
    properties: { name: 'Ashburn DC1' },
    priority: 1,
    accent: '#c9a36a',
    overlayOptions: { variant: 'label', gapPx: 20, leaderOffsetPx: 13 },
  };
  const badge = createLocalInfrastructureOverlayEntry({
    ...base,
    markerRadiusPx: SPATIAL_FACILITY_MARKER_SIZE_PX / 2,
  });
  assert.deepEqual(
    {
      anchorRadiusPx: badge.anchorRadiusPx,
      minAnchorGapPx: badge.minAnchorGapPx,
    },
    markerLabelClearance(),
  );
  for (const clearance of sidesOf(badge))
    assert.ok(
      clearance - SPATIAL_FACILITY_MARKER_SIZE_PX / 2 >=
        SPATIAL_MARKER_LABEL_CLEARANCE_PX,
    );
  const pin = createLocalInfrastructureOverlayEntry(base);
  assert.equal(pin.anchorRadiusPx, undefined);
  assert.equal(pin.gapPx, 20);
});

/** Hosted's badge labels: named by the overlay under one handoff altitude. */
const HANDOFF_M = 200_000;
const BADGE_LABELS = {
  markerStyle: 'badge',
  overlayOptions: {
    variant: 'label',
    paintLane: 'surface-marker',
    altitudeFadeStart: HANDOFF_M,
    altitudeFadeEnd: HANDOFF_M,
    minAnchorSeparationPx: 128,
  },
};

test('under the overlay handoff altitude Detection is handed no unselected site, whatever the overlay declutters away', (t) => {
  // Site 1 is 40 px from site 0: the overlay's 128 px anchor separation would
  // leave it unnamed. It stays an unnamed badge, with no Detection callout.
  const h = setup(t, { lons: [0, 0.4, 3, -3], presentation: BADGE_LABELS });
  for (const altitudeM of [
    199_000, 120_000, 68_100, 22_100, 22_000, 9_000, 800,
  ])
    assert.deepEqual(h.detectedFrom(altitudeM), [], `${altitudeM} m`);
  // Every site still has its overlay label entry and its badge.
  h.detectedFrom(120_000);
  assert.equal(h.labels().length, 4);
  assert.equal(h.markers.stats().pointsOnScreen, 4);
  // The selected site alone is handed over, its callout left to its card.
  h.state.selectedId = h.records[1].id;
  h.markers.sync(h.records);
  assert.deepEqual(
    h.detectables().map((obj) => [obj.sourceId, obj.skipLabel]),
    [[h.records[1].id, true]],
  );
});

test('across the handoff exactly one of Detection and the overlay names the sites, the overlay at full strength: no half-faded band', (t) => {
  const h = setup(t, { lons: [0, 3, -3, 5], presentation: BADGE_LABELS });
  const [label] = h.labels();
  for (let altitudeM = 260_000; altitudeM > 150_000; altitudeM -= 500) {
    const detected = h.detectedFrom(altitudeM).length;
    const overlayAlpha = altitudeFade(altitudeM, {
      fadeStart: label.altitudeFadeStart,
      fadeEnd: label.altitudeFadeEnd,
    });
    // 212 km, 203 km, 200 km: never a callout over a faded label, never a
    // faded label with no callout.
    assert.ok(
      overlayAlpha === 0 || overlayAlpha === 1,
      `label at ${overlayAlpha} from ${altitudeM} m`,
    );
    assert.equal(detected > 0, overlayAlpha === 0, `${altitudeM} m`);
  }
  // Above the handoff the altitude cap still holds.
  assert.equal(h.detectedFrom(HANDOFF_M + 1).length, 4);
  assert.deepEqual(h.detectedFrom(1_200_000), []);
});

test('a presentation whose labels have no altitude band keeps Detection naming sites near the ground', (t) => {
  const h = setup(t, { lons: [0, 3, -3] });
  assert.deepEqual(h.detectedFrom(40_000), [0, 1, 2]);
});

test('every drawn badge is given to the overlay as an obstacle, and none while the layer is hidden', (t) => {
  const h = setup(t, { lons: [0, 3, -3], presentation: BADGE_LABELS });
  h.detectedFrom(100_000);
  const drawn = h.obstacles();
  assert.equal(drawn.id, 'military-installations');
  assert.equal(drawn.halfExtentPx, SPATIAL_FACILITY_OBSTACLE_HALF_EXTENT_PX);
  assert.deepEqual(
    drawn.xy.filter((_, i) => i % 2 === 0),
    [640, 940, 340],
  );
  // Inside a label's own clearance, so a badge never blocks its own label.
  const own = markerLabelClearance();
  assert.ok(
    drawn.halfExtentPx <
      own.anchorRadiusPx + Math.max(own.minAnchorGapPx, own.anchorRadiusPx),
  );
  h.markers.hide();
  assert.deepEqual(h.obstacles().xy, []);
});

test('Data Centers and Dams give the overlay every drawn badge, labelled or not, and take them back when hidden', () => {
  // Three badges in one label grid cell: one label, three obstacles; a fourth
  // behind the eye projects nowhere.
  const records = [[100, 100], [110, 104], [120, 96], null].map(
    (screen, i) => ({
      id: `dc-${i}`,
      screen,
      priority: 10 - i,
      entry: { id: `dc-${i}`, position: { x: i, y: 0, z: 0 } },
    }),
  );
  const markers = { xy: new Float32Array(0), count: 0 };
  const cohort = selectLocalInfrastructureOverlayCohort(records, {
    maxEntries: 1,
    gridPx: 138,
    width: 800,
    height: 600,
    project: (record) =>
      record.screen && { x: record.screen[0], y: record.screen[1] },
    markers,
  });
  assert.equal(cohort.length, 1);
  assert.equal(markers.count, 3);
  assert.deepEqual(
    Array.from(markers.xy.subarray(0, 6)),
    [100, 100, 110, 104, 120, 96],
  );

  const calls = [];
  const publisher = createLocalInfrastructureOverlayPublisher({
    sourceId: 'local-datacenters',
    host: {
      setVisible() {},
      setEntries() {},
      clearSource() {},
      setMarkerObstacles: (id, _xy, count, half) =>
        calls.push([id, count, half]),
    },
  });
  publisher.markers(markers.xy, markers.count, 16);
  assert.deepEqual(calls, [], 'nothing while the layer is hidden');
  publisher.show();
  publisher.markers(markers.xy, markers.count, 16);
  publisher.hide();
  assert.deepEqual(calls, [
    ['local-datacenters', 3, 16],
    ['local-datacenters', 0, 0],
  ]);
});
