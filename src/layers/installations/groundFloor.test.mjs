// Site dots stand on the ground floor at a height of their own, drawn over
// everything, and wait off the map until that floor is read.
//
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { installationsLayerHarness } from '../../testSupport/installationsLayerHarness.mjs';
import { floorAltitudeM } from '../../data/groundFloor.js';
import { fakeGroundFloor } from '../../testSupport/fakeGroundFloor.mjs';

const site = () => ({
  id: 'base',
  name: 'Base',
  class: 'base',
  latitude: 12,
  longitude: 30,
});

function harness(t, floor) {
  let warms = 0;
  const h = installationsLayerHarness(t, [site()], {
    ground: { floorAltitudeM, cachedGroundFloor: floor.cachedGroundFloor },
    anchors: {
      // The floor's second paint: the floors land, then the dots are drawn.
      warmFireAnchorFloors: async () => {
        warms++;
        floor.warm = true;
      },
    },
  });
  t.after(() => h.dispose());
  const dot = () => h.draw.set(h.state.sets.dots.id).items.get('base');
  return { h, dot, warms: () => warms };
}

test("a site's dot is given its floor, drawn over everything", (t) => {
  const floor = fakeGroundFloor();
  const { h, dot } = harness(t, floor);
  h.parts.rendering.renderRecords();
  const item = dot();
  // Clamped with its floor: the renderer stands it there while the eye is
  // far, and clamps it only up close.
  assert.equal(item.height, 'clampGround');
  assert.equal(item.floor, floorAltitudeM(null, floor.heightAt(12)));
  assert.equal(item.show, true);
  assert.equal(
    item.pos.height,
    floorAltitudeM(null, floor.heightAt(12)),
    'on the floor, lifted as the site is',
  );
  assert.equal(item.disableDepthTest, Number.POSITIVE_INFINITY);
  // Same look as before.
  assert.equal(item.pixelSize, 9);
  const dots = h.draw.set(h.state.sets.dots.id);
  const selected = h.draw.set(h.state.sets.selected.id);
  assert.equal(dots.spec.horizonCull, true, 'hidden past the horizon');
  assert.equal(selected.spec.horizonCull, true);
});

test("a site's dot waits for its floor, never at sea level, and stands on it once read", async (t) => {
  const floor = fakeGroundFloor({ warm: false });
  const { h, dot, warms } = harness(t, floor);
  h.parts.rendering.renderRecords();
  assert.equal(dot().height, 'absolute', 'hidden, never clamped');
  assert.equal(dot().floor, undefined);
  assert.equal(dot().show, false, 'hidden before its floor');
  h.parts.rendering.warmInstallationFloors(h.state.records);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(warms(), 1);
  const item = dot();
  assert.equal(item.show, true, 'shown once the floor is read');
  assert.equal(item.height, 'clampGround');
  assert.equal(item.floor, floorAltitudeM(null, floor.heightAt(12)));
});

test('a selected site whose floor is not read draws no selected dot at sea level', (t) => {
  const floor = fakeGroundFloor({ warm: false });
  const h = installationsLayerHarness(t, [site()], {
    selectedId: 'base',
    ground: { floorAltitudeM, cachedGroundFloor: floor.cachedGroundFloor },
  });
  t.after(() => h.dispose());
  h.parts.rendering.renderRecords({ claimSelection: true });
  const selected = h.draw.set(h.state.sets.selected.id).items.get('base');
  assert.ok(!selected || selected.show === false, 'not shown');
  floor.warm = true;
  h.parts.rendering.renderRecords({ claimSelection: true });
  const shown = h.draw.set(h.state.sets.selected.id).items.get('base');
  assert.equal(shown.show, true);
  assert.equal(shown.height, 'clampGround');
  assert.equal(shown.floor, floorAltitudeM(null, floor.heightAt(12)));
});
