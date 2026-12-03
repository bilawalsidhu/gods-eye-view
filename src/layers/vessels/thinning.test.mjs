import test from 'node:test';
import assert from 'node:assert/strict';
import { fromDegrees, toLonLatH } from '../../geo/ellipsoid.js';
import { clearSpotlight, setSpotlight } from '../../data/spotlight.js';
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
  const query = {
    project(position) {
      const geo = toLonLatH(position);
      if (!geo) return null;
      const dxM = (geo.lon - centerLon) * metersPerDegLon;
      const dyM = (geo.lat - centerLat) * metersPerDegLat;
      const mpp = (2 * heightM * Math.tan(fovy / 2)) / height;
      if (!(mpp > 0)) return null;
      return {
        x: width / 2 + dxM / mpp,
        y: height / 2 - dyM / mpp,
      };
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
    const isMoored = i >= 80;
    fleet.push(
      observation(`v-${i}`, {
        mmsi: String(200000000 + i),
        name: isFishing
          ? `TRAWLER ${i}`
          : isMoored
            ? `BERTHED ${i}`
            : `TANKER ${i}`,
        type: isFishing ? '30' : '80',
        latitude: lat,
        longitude: lon,
        length: isFishing ? 24 : 240,
        speedMps: isMoored ? 0 : 7.2,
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
