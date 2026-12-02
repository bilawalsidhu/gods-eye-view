import test from 'node:test';
import assert from 'node:assert/strict';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { clearSpotlight, setSpotlight } from '../../data/spotlight.js';
import { observation, setupVesselLayer } from './vesselLayerFixture.mjs';

test('live vessels thin dense coastal clusters at Globe scale while preserving selected, spotlighted, and category counts', async () => {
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
        name: isFishing ? `TRAWLER ${i}` : isMoored ? `BERTHED ${i}` : `TANKER ${i}`,
        type: isFishing ? '30' : '80',
        latitude: lat,
        longitude: lon,
        length: isFishing ? 24 : 240,
        speedMps: isMoored ? 0 : 7.2,
      }),
    );
  }

  let heightM = 20_000_000;
  const cameraListeners = new Set();
  const camera = {
    pose: () => ({
      position: fromDegrees(3, 51, heightM),
      height: heightM,
      heading: 0,
      pitch: -Math.PI / 2,
      roll: 0,
      fovy: 1,
    }),
    on(event, cb) {
      if (event === 'moveEnd') cameraListeners.add(cb);
      return () => cameraListeners.delete(cb);
    },
  };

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

  const { layer, drawFrame } = await setupVesselLayer(fleet, {
    camera,
    drawSet,
  });

  try {
    drawFrame();
    const visibleAtGlobe = [...shownItems.values()].filter(
      (item) => item.show !== false,
    );
    assert.ok(
      visibleAtGlobe.length > 0 && visibleAtGlobe.length <= 12,
      `dense 100-vessel cluster collapses cleanly at 20,000 km (got ${visibleAtGlobe.length})`,
    );
    // Fishing and moored vessels are dropped at Globe scale.
    for (const item of visibleAtGlobe) {
      const idx = Number(item.id.slice(2));
      assert.ok(idx < 60, `expected major underway tanker, got ${item.id}`);
    }

    // Category chips still count every loaded vessel truthfully.
    const chips = layer.getRowControls().chips;
    const totalChipCount = chips.reduce((sum, chip) => sum + (chip.count || 0), 0);
    assert.equal(totalChipCount, fleet.length);

    // Hiding an unrelated category (tankers) does NOT flood the globe with
    // moored/fishing craft while cargo/passenger remain enabled.
    layer.setParams({ tankers: false });
    layer.testing.parts.rendering.updateVisibility(true);
    const visibleWithoutTankers = [...shownItems.values()].filter(
      (item) => item.show !== false,
    );
    assert.equal(
      visibleWithoutTankers.length,
      0,
      'hiding tankers alone keeps fishing and moored craft suppressed at Globe scale',
    );
    // Narrowing out all primary shipping categories (solo fishing) lifts
    // class suppression so the operator's chosen category populates the globe.
    layer.setParams({ cargo: false, passenger: false, tankers: false });
    layer.testing.parts.rendering.updateVisibility(true);
    const visibleSoloFishing = [...shownItems.values()].filter(
      (item) => item.show !== false,
    );
    assert.ok(
      visibleSoloFishing.length > 0,
      'isolating fishing lifts class eligibility while keeping spatial capping',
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
      shownItems.get('v-95')?.show,
      true,
      'spotlight-matched vessel is hard-exempt from thinning',
    );
    clearSpotlight();

    // Descending below 120 km restores full local harbor detail.
    heightM = 20_000;
    layer.testing.parts.rendering.updateVisibility(true);
    const visibleAtHarbor = [...shownItems.values()].filter(
      (item) => item.show !== false,
    );
    assert.equal(visibleAtHarbor.length, fleet.length);
  } finally {
    clearSpotlight();
    layer.destroy();
  }
});
