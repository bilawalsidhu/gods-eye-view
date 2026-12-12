import test from 'node:test';
import assert from 'node:assert/strict';
import { fromDegrees, toLonLatH } from '../../geo/ellipsoid.js';
import {
  applySpotlight,
  clearSpotlight,
  getSpotlightLiveCount,
  hasReconciledSpotlight,
  setSpotlight,
} from '../../data/spotlight.js';
import { observation, setupVesselLayer } from './vesselLayerFixture.mjs';

/**
 * Simple nadir perspective projector centred on `(centerLon, centerLat)` at
 * `getHeightM()` over a `1280×720` viewport with `fovy = 1 rad`.
 */
function makePerspectiveRig({
  centerLon,
  centerLat,
  initialHeightM,
  width = 1280,
  height = 720,
  fovy = 1,
}) {
  let heightM = initialHeightM;
  const cameraListeners = new Set();
  const camera = {
    pose: () => ({
      position: fromDegrees(centerLon, centerLat, heightM),
      height: heightM,
      heading: 0,
      pitch: -Math.PI / 2,
      roll: 0,
      fovy,
    }),
    on(event, cb) {
      if (event === 'moveEnd') cameraListeners.add(cb);
      return () => cameraListeners.delete(cb);
    },
  };
  const metersPerDegLat = 111_320;
  const metersPerDegLon =
    metersPerDegLat * Math.cos((centerLat * Math.PI) / 180);
  let projectCalls = 0;
  let projectManyCalls = 0;
  function projectCoords(x, y, z) {
    const geo = toLonLatH({ x, y, z });
    if (!geo) return null;
    const dxM = (geo.lon - centerLon) * metersPerDegLon;
    const dyM = (geo.lat - centerLat) * metersPerDegLat;
    const mpp = (2 * heightM * Math.tan(fovy / 2)) / height;
    if (!(mpp > 0)) return null;
    return {
      x: width / 2 + dxM / mpp,
      y: height / 2 - dyM / mpp,
    };
  }
  const query = {
    project(position) {
      projectCalls += 1;
      return projectCoords(position.x, position.y, position.z);
    },
    projectMany(source, out) {
      projectManyCalls += 1;
      const count = source.length / 3;
      for (let i = 0; i < count; i += 1) {
        const s = projectCoords(
          source[i * 3],
          source[i * 3 + 1],
          source[i * 3 + 2],
        );
        out[i * 2] = s ? s.x : Number.NaN;
        out[i * 2 + 1] = s ? s.y : Number.NaN;
      }
    },
  };
  const canvas = { clientWidth: width, clientHeight: height };
  const shownItems = new Map();
  const drawSet = {
    id: 'test-vessels',
    show: true,
    upsert(items) {
      for (const item of items) shownItems.set(item.id, item);
    },
    remove(ids) {
      for (const id of ids) shownItems.delete(id);
    },
    clear() {
      shownItems.clear();
    },
    dispose() {
      shownItems.clear();
    },
  };
  return {
    camera,
    query,
    canvas,
    drawSet,
    shownItems,
    get projectCalls() {
      return projectCalls;
    },
    get projectManyCalls() {
      return projectManyCalls;
    },
    setHeight(nextM) {
      heightM = nextM;
    },
  };
}

test('live vessels thin dense coastal clusters smoothly in screen space at Globe scale while preserving selected, spotlighted, and category counts', async () => {
  const fleet = [];
  // 100 dense vessels packed around the North Sea / English Channel.
  for (let i = 0; i < 100; i += 1) {
    const lat = 51.0 + (i % 10) * 0.12;
    const lon = 2.0 + Math.floor(i / 10) * 0.15;
    const isFishing = i >= 60 && i < 80;
    const isMooredHarbor = i >= 80;
    fleet.push(
      observation(`v-${i}`, {
        mmsi: String(200000000 + i),
        name: isFishing
          ? `TRAWLER ${i}`
          : isMooredHarbor
            ? `HARBOR LAUNCH ${i}`
            : `TANKER ${i}`,
        type: isFishing ? '30' : isMooredHarbor ? '99' : '80',
        latitude: lat,
        longitude: lon,
        length: isFishing || isMooredHarbor ? 24 : 240,
        speedMps: isMooredHarbor ? 0 : 7.2,
      }),
    );
  }

  const rig = makePerspectiveRig({
    centerLon: 2.7,
    centerLat: 51.5,
    initialHeightM: 20_000_000,
  });

  const { layer, drawFrame } = await setupVesselLayer(fleet, {
    camera: rig.camera,
    query: rig.query,
    canvas: rig.canvas,
    drawSet: rig.drawSet,
  });

  try {
    drawFrame();
    const visibleAtGlobe = [...rig.shownItems.values()].filter(
      (item) => item.show !== false,
    );
    assert.ok(
      visibleAtGlobe.length > 0 && visibleAtGlobe.length <= 12,
      `dense 100-vessel cluster collapses cleanly at 20,000 km (got ${visibleAtGlobe.length})`,
    );
    // Fishing and moored vessels yield above 1,200 km while primary shipping is shown.
    for (const item of visibleAtGlobe) {
      const idx = Number(item.id.slice(2));
      assert.ok(idx < 60, `expected major underway tanker, got ${item.id}`);
    }

    // Category chips still count every loaded vessel truthfully.
    const chips = layer.getRowControls().chips;
    const totalChipCount = chips.reduce(
      (sum, chip) => sum + (chip.count || 0),
      0,
    );
    assert.equal(totalChipCount, fleet.length);

    // Hiding an unrelated category (tankers) does NOT flood the globe with
    // moored/fishing craft while cargo/passenger remain enabled.
    layer.setParams({ tankers: false });
    layer.testing.parts.rendering.updateVisibility(true);
    const visibleWithoutTankers = [...rig.shownItems.values()].filter(
      (item) => item.show !== false,
    );
    assert.equal(
      visibleWithoutTankers.length,
      0,
      'hiding tankers alone keeps fishing and moored craft suppressed at Globe scale',
    );

    // Narrowing out all primary shipping categories (solo fishing) lifts
    // small-craft suppression so the operator's chosen category populates the globe.
    layer.setParams({ cargo: false, passenger: false, tankers: false });
    layer.testing.parts.rendering.updateVisibility(true);
    const visibleSoloFishing = [...rig.shownItems.values()].filter(
      (item) => item.show !== false,
    );
    assert.ok(
      visibleSoloFishing.length > 0,
      'isolating fishing lifts small-craft suppression while keeping overlap rejection',
    );
    layer.setParams({ cargo: true, passenger: true, tankers: true });
    layer.testing.parts.rendering.updateVisibility(true);

    // Semantic Spotlight hard-exempts a moored vessel even at 20,000 km.
    setSpotlight({
      label: 'Berthed 95',
      layerKey: 'ais-live-vessels',
      matchIdsByLayer: { 'ais-live-vessels': ['v-95'] },
    });
    layer.testing.parts.rendering.updateVisibility(true);
    assert.equal(
      rig.shownItems.get('v-95')?.show,
      true,
      'spotlight-matched vessel is hard-exempt from thinning',
    );
    clearSpotlight();

    // Descending below 10 km restores 100% of local harbor detail.
    rig.setHeight(8_000);
    layer.testing.parts.rendering.updateVisibility(true);
    const visibleAtHarbor = [...rig.shownItems.values()].filter(
      (item) => item.show !== false,
    );
    assert.equal(visibleAtHarbor.length, fleet.length);
  } finally {
    clearSpotlight();
    layer.destroy();
  }
});

test('non-overlapping Taiwan Strait vessels have zero cliff across 86 km to 195 km, and overlapping pairs keep higher priority', async () => {
  const fleet = [];
  // 25 spread-out vessels on a 5x5 grid spaced ~0.12° (~12-13 km) apart across
  // Taiwan Strait — well separated on screen at both 86 km and 195 km altitude.
  for (let row = 0; row < 5; row += 1) {
    for (let col = 0; col < 5; col += 1) {
      const idx = row * 5 + col;
      const isFishing = idx % 4 === 2;
      const isMoored = idx % 4 === 3;
      fleet.push(
        observation(`strait-${idx}`, {
          mmsi: String(416000000 + idx),
          name: isFishing
            ? `FISHING ${idx}`
            : isMoored
              ? `MOORED ${idx}`
              : `CARGO ${idx}`,
          type: isFishing ? '30' : '70',
          latitude: 23.8 + row * 0.12,
          longitude: 119.3 + col * 0.12,
          length: isFishing ? 22 : 210,
          speedMps: isMoored ? 0 : 6.5,
        }),
      );
    }
  }
  // Add one directly overlapping pair halfway between grid points: a large
  // tanker and a small pleasure craft at identical coordinates so screen-space
  // overlap decides without colliding with any of the 25 grid vessels.
  fleet.push(
    observation('pair-tanker', {
      mmsi: '416999001',
      name: 'VLCC TITAN',
      type: '80',
      latitude: 24.1,
      longitude: 119.6,
      length: 330,
      speedMps: 7.5,
    }),
    observation('pair-pleasure', {
      mmsi: '416999002',
      name: 'YACHT TINY',
      type: '37',
      latitude: 24.1,
      longitude: 119.6,
      length: 14,
      speedMps: 3.0,
    }),
  );

  const rig = makePerspectiveRig({
    centerLon: 119.54,
    centerLat: 24.04,
    initialHeightM: 86_000,
  });

  const { layer, drawFrame } = await setupVesselLayer(fleet, {
    camera: rig.camera,
    query: rig.query,
    canvas: rig.canvas,
    drawSet: rig.drawSet,
  });

  try {
    drawFrame();
    const straitVisibleAt86km = fleet
      .filter((r) => r.id.startsWith('strait-'))
      .filter((r) => rig.shownItems.get(r.id)?.show !== false);
    assert.equal(
      straitVisibleAt86km.length,
      25,
      'all 25 non-overlapping vessels stay visible at 86 km',
    );
    assert.equal(
      rig.shownItems.get('pair-tanker')?.show,
      true,
      'higher-priority tanker wins overlapping pair at 86 km',
    );
    assert.equal(
      rig.shownItems.get('pair-pleasure')?.show,
      false,
      'lower-priority overlapping pleasure craft is hidden at 86 km',
    );

    // Pull out past the old 140 km cube-sphere cliff to 195 km: every
    // non-overlapping vessel (including fishing and moored) MUST remain visible.
    rig.setHeight(195_000);
    layer.testing.parts.rendering.updateVisibility(true);
    const straitVisibleAt195km = fleet
      .filter((r) => r.id.startsWith('strait-'))
      .filter((r) => rig.shownItems.get(r.id)?.show !== false);
    assert.equal(
      straitVisibleAt195km.length,
      25,
      'zero cliff at 195 km: all 25 non-overlapping vessels remain visible',
    );
    assert.equal(rig.shownItems.get('pair-tanker')?.show, true);
    assert.equal(rig.shownItems.get('pair-pleasure')?.show, false);

    // Climbing above 1,200 km engages small/moored hysteresis; descending to
    // 1,100 km holds it; dropping below 1,000 km releases it cleanly.
    rig.setHeight(1_300_000);
    layer.testing.parts.rendering.updateVisibility(true);
    assert.equal(
      rig.shownItems.get('strait-2')?.show,
      false,
      'fishing vessel yields above 1,200 km',
    );
    rig.setHeight(1_100_000);
    layer.testing.parts.rendering.updateVisibility(true);
    assert.equal(
      rig.shownItems.get('strait-2')?.show,
      false,
      'hysteresis holds small-craft suppression at 1,100 km',
    );
    rig.setHeight(900_000);
    layer.testing.parts.rendering.updateVisibility(true);
    assert.equal(
      rig.shownItems.get('strait-2')?.show,
      true,
      'small-craft suppression releases cleanly below 1,000 km',
    );
  } finally {
    clearSpotlight();
    layer.destroy();
  }
});

test('departing hidden vessel samples live placement via projectMany and reappears once clear; moored military and large hulls stay visible at orbital height', async () => {
  const fleet = [
    observation('stationary-tanker', {
      mmsi: '416100001',
      name: 'VLCC LEADER',
      type: '80',
      latitude: 24.0,
      longitude: 119.5,
      length: 320,
      speedMps: 7.5,
    }),
    observation('departing-cargo', {
      mmsi: '416100002',
      name: 'DEPARTING CARGO',
      type: '70',
      latitude: 24.0,
      longitude: 119.5,
      length: 180,
      speedMps: 7.0,
    }),
    observation('anchored-tanker', {
      mmsi: '416100005',
      name: 'VLCC ANCHOR',
      type: '80',
      latitude: 23.0,
      longitude: 121.0,
      length: 320,
      speedMps: 0,
    }),
    observation('moored-carrier', {
      mmsi: '416100003',
      name: 'CVN PIER',
      type: '35',
      latitude: 26.0,
      longitude: 122.0,
      length: 330,
      speedMps: 0,
    }),
    observation('moored-small', {
      mmsi: '416100004',
      name: 'SMALL LAUNCH',
      type: '99',
      latitude: 22.0,
      longitude: 117.0,
      length: 18,
      speedMps: 0,
    }),
  ];

  let departingLon = 119.5;
  const placement = {
    observe() {},
    forget() {},
    clear() {},
    place(id) {
      if (id === 'departing-cargo') return { lat: 24.0, lon: departingLon };
      return null;
    },
  };

  const rig = makePerspectiveRig({
    centerLon: 119.5,
    centerLat: 24.0,
    initialHeightM: 195_000,
  });

  const { layer, drawFrame } = await setupVesselLayer(fleet, {
    camera: rig.camera,
    query: rig.query,
    canvas: rig.canvas,
    drawSet: rig.drawSet,
    placement,
  });

  try {
    drawFrame();
    assert.ok(
      rig.projectManyCalls >= 1,
      'vessel thinning uses batch query.projectMany',
    );
    assert.equal(
      rig.projectCalls,
      0,
      'vessel thinning never falls back to scalar query.project when projectMany exists',
    );
    assert.equal(
      rig.shownItems.get('stationary-tanker')?.show,
      true,
      'higher-rank tanker wins initial overlap',
    );
    assert.equal(
      rig.shownItems.get('departing-cargo')?.show,
      false,
      'overlapping cargo vessel starts thinned',
    );

    // Move departing vessel clear via live placement (even while hidden so
    // followPlacements skips it) -> next visibility pass samples live placement
    // and reveals it immediately.
    departingLon = 120.2;
    layer.testing.parts.rendering.updateVisibility(true);
    assert.equal(
      rig.shownItems.get('departing-cargo')?.show,
      true,
      'departing hidden vessel reappears once clear of stationary winner',
    );

    // Climb to orbital height (2,000 km): moored naval carrier and large moored
    // VLCC tanker stay visible, while moored small launch (18 m) yields.
    rig.setHeight(2_000_000);
    layer.testing.parts.rendering.updateVisibility(true);
    assert.equal(
      rig.shownItems.get('moored-carrier')?.show,
      true,
      'moored military vessel is exempt from orbital small-craft hide',
    );
    assert.equal(
      rig.shownItems.get('anchored-tanker')?.show,
      true,
      'anchored large tanker is exempt from orbital small-craft hide',
    );
    assert.equal(
      rig.shownItems.get('moored-small')?.show,
      false,
      'moored small harbor launch yields at orbital height',
    );
  } finally {
    clearSpotlight();
    layer.destroy();
  }
});

test('spotlight isolate and exclude modes hide non-matching vessel icons on update and on initial ingest', async () => {
  const fleet = [
    observation('tanker-1', {
      mmsi: '636019001',
      name: 'GULF CRUDE',
      type: '80',
      latitude: 26.5,
      longitude: 56.2,
      length: 260,
      speedMps: 6.5,
    }),
    observation('cargo-1', {
      mmsi: '477019002',
      name: 'HORMUZ BOX',
      type: '70',
      latitude: 26.52,
      longitude: 56.3,
      length: 210,
      speedMps: 7.0,
    }),
    observation('fishing-1', {
      mmsi: '422019003',
      name: 'QESHM TRAWLER',
      type: '30',
      latitude: 26.48,
      longitude: 56.15,
      length: 28,
      speedMps: 3.1,
    }),
  ];

  const rig = makePerspectiveRig({
    centerLon: 56.25,
    centerLat: 26.5,
    initialHeightM: 25_000,
  });

  // Activate isolate BEFORE vessels are ingested to verify addRecordPrimitives
  // initializes spotlightHidden before creating the first icon item.
  applySpotlight({
    mode: 'isolate',
    label: 'Tankers only',
    layers: ['ais-live-vessels'],
    vesselCategory: 'tankers',
  });

  const { layer } = await setupVesselLayer(fleet, {
    camera: rig.camera,
    query: rig.query,
    canvas: rig.canvas,
    drawSet: rig.drawSet,
  });

  try {
    assert.equal(
      rig.shownItems.get('tanker-1')?.show,
      true,
      'matching tanker starts visible when ingested during isolate spotlight',
    );
    assert.equal(
      rig.shownItems.get('cargo-1')?.show,
      false,
      'non-matching cargo vessel starts hidden when ingested during isolate spotlight',
    );
    assert.equal(
      rig.shownItems.get('fishing-1')?.show,
      false,
      'non-matching fishing vessel starts hidden when ingested during isolate spotlight',
    );

    // Clearing restores all vessel icons.
    clearSpotlight();
    layer.testing.parts.rendering.updateVisibility(true);
    assert.equal(rig.shownItems.get('tanker-1')?.show, true);
    assert.equal(rig.shownItems.get('cargo-1')?.show, true);
    assert.equal(rig.shownItems.get('fishing-1')?.show, true);

    // Turning isolate on after load hides non-tankers while keeping tankers visible.
    applySpotlight({
      mode: 'isolate',
      label: 'Tankers only',
      layers: ['ais-live-vessels'],
      vesselCategory: 'tankers',
    });
    layer.testing.parts.rendering.updateVisibility(true);
    assert.equal(
      rig.shownItems.get('tanker-1')?.show,
      true,
      'matching tanker remains visible under isolate',
    );
    assert.equal(
      rig.shownItems.get('cargo-1')?.show,
      false,
      'cargo vessel icon flips to show=false under tanker isolate',
    );
    assert.equal(
      rig.shownItems.get('fishing-1')?.show,
      false,
      'fishing vessel icon flips to show=false under tanker isolate',
    );

    // Exclude mode hides matching tankers and restores non-tankers.
    applySpotlight({
      mode: 'exclude',
      label: 'Hide tankers',
      layers: ['ais-live-vessels'],
      vesselCategory: 'tankers',
    });
    layer.testing.parts.rendering.updateVisibility(true);
    assert.equal(
      rig.shownItems.get('tanker-1')?.show,
      false,
      'matching tanker flips to show=false under exclude',
    );
    assert.equal(
      rig.shownItems.get('cargo-1')?.show,
      true,
      'cargo vessel returns to show=true under tanker exclude',
    );
    assert.equal(
      rig.shownItems.get('fishing-1')?.show,
      true,
      'fishing vessel returns to show=true under tanker exclude',
    );

    // Final clear restores every icon.
    clearSpotlight();
    layer.testing.parts.rendering.updateVisibility(true);
    assert.equal(rig.shownItems.get('tanker-1')?.show, true);
    assert.equal(rig.shownItems.get('cargo-1')?.show, true);
    assert.equal(rig.shownItems.get('fishing-1')?.show, true);
  } finally {
    clearSpotlight();
    layer.destroy();
  }
});

test('vessels rendering never commits premature zero reconcile while destination feed is loading', async (t) => {
  const rig = makePerspectiveRig({
    centerLon: 56.25,
    centerLat: 26.56,
    initialHeightM: 250_000,
  });
  const { layer, refresh } = await setupVesselLayer([], {
    camera: rig.camera,
    query: rig.query,
    canvas: rig.canvas,
    drawSet: rig.drawSet,
  });
  t.after(() => {
    clearSpotlight();
    layer.destroy();
  });
  const { feed } = layer.testing.vesselState.state;
  const sync = (patch) => {
    Object.assign(feed, patch);
    layer.testing.parts.rendering.updateVisibility(true);
  };
  const tanker = (id, mmsi, latitude, longitude) =>
    observation(id, { mmsi, name: id, latitude, longitude, type: '80' });

  // Loading empty snapshot must NOT commit reconciled 0; idle empty snapshot does.
  applySpotlight({
    mode: 'spotlight',
    label: 'Tankers in Hormuz',
    layers: ['ais-live-vessels'],
    vesselCategory: 'tankers',
  });
  sync({ appliedGeneration: 1, loading: true });
  assert.equal(hasReconciledSpotlight('ais-live-vessels'), false);
  sync({ loading: false });
  assert.equal(hasReconciledSpotlight('ais-live-vessels'), true);

  // Undersized idle 10 km snapshot waits for full 100 km regional coverage before committing 0.
  applySpotlight({
    mode: 'spotlight',
    label: 'Tankers in Hormuz',
    layers: ['ais-live-vessels'],
    vesselCategory: 'tankers',
    region: { center: { lat: 26.56, lon: 56.25 }, radiusKm: 100 },
  });
  sync({
    appliedGeneration: 2,
    loading: false,
    appliedArea: { lat: 26.56, lon: 56.25, radiusKm: 10 },
  });
  assert.equal(hasReconciledSpotlight('ais-live-vessels'), false);

  sync({ appliedArea: { lat: 26.56, lon: 56.25, radiusKm: 150 } });
  assert.equal(hasReconciledSpotlight('ais-live-vessels'), true);
  assert.equal(getSpotlightLiveCount(), 0);

  // Zooming in to a 10 km snapshot with 2 matching tankers updates count from 0 to 2.
  await refresh(
    [
      tanker('zoom-t1', '477100001', 26.56, 56.25),
      tanker('zoom-t2', '477100002', 26.57, 56.26),
    ],
    2000,
  );
  sync({ appliedArea: { lat: 26.56, lon: 56.25, radiusKm: 10 } });
  assert.equal(hasReconciledSpotlight('ais-live-vessels'), true);
  assert.equal(getSpotlightLiveCount(), 2);

  // Covered antimeridian polygon with unwrapped raw bbox reconciles to 0 when empty
  // and matches both east/west vessels when populated.
  await refresh([], 3000);
  applySpotlight({
    mode: 'spotlight',
    label: 'Dateline corridor',
    layers: ['ais-live-vessels'],
    region: {
      bbox: [-179.9, -0.1, 179.9, 0.1],
      polygons: [
        [
          [
            [179.9, -0.1],
            [-179.9, -0.1],
            [-179.9, 0.1],
            [179.9, 0.1],
            [179.9, -0.1],
          ],
        ],
      ],
    },
  });
  sync({
    appliedGeneration: 4,
    loading: false,
    appliedArea: { lat: 0, lon: 180, radiusKm: 110 },
  });
  assert.equal(hasReconciledSpotlight('ais-live-vessels'), true);
  assert.equal(getSpotlightLiveCount(), 0);

  await refresh(
    [
      tanker('dl-east', '477200001', 0, 179.95),
      tanker('dl-west', '477200002', 0, -179.95),
    ],
    4000,
  );
  sync({
    appliedGeneration: 5,
    loading: false,
    appliedArea: { lat: 0, lon: 180, radiusKm: 110 },
  });
  assert.equal(hasReconciledSpotlight('ais-live-vessels'), true);
  assert.equal(getSpotlightLiveCount(), 2);
});
