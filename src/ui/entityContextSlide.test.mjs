// A click's centring slides the selected contact away from where it was
// clicked; a click there while it slides is a second click on it, which
// its layer follows, so Context keeps the card (src/data/selectionSlide.js).
import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPinia } from 'pinia';
import { installEntityContext } from './entityContextBridge.js';
import { useEntityCardStore } from './stores/entityCard.js';
import { fakeInput } from '../input/testDoubles.mjs';
import {
  _resetSelectionForTest,
  claimSelection,
  currentSelection,
} from '../data/clickSelect.js';
import {
  SLIDE_GRACE_MS,
  _setSlideClockForTest,
  noteSelectionSlide,
} from '../data/selectionSlide.js';

test('a click where the selected contact was when its centring began keeps the card; elsewhere, after it lands, or once another is selected, the map lets go', (t) => {
  const clock = { ms: 0 };
  _setSlideClockForTest(() => clock.ms);
  _resetSelectionForTest();
  const viewer = { scene: { pick: () => null, drillPick: () => [] } };
  const input = fakeInput(viewer);
  const pinia = createPinia();
  const disconnect = installEntityContext({
    viewer,
    getDataManager: () => ({
      isEnabled: () => true,
      layers: new Map(),
      getAll: () => [],
    }),
    pinia,
  });
  t.after(() => {
    disconnect();
    input.destroy();
    _setSlideClockForTest(null);
    _resetSelectionForTest();
  });
  const store = useEntityCardStore(pinia);
  let clears = 0;
  store.clear = () => clears++;
  const start = { x: 800, y: 300 };
  const slide = () => {
    claimSelection('flights', 'abc123');
    clock.ms = 0;
    noteSelectionSlide(currentSelection(), start, 1000);
  };

  slide();
  clock.ms = 300;
  input.tap({ x: 805, y: 296 });
  assert.equal(clears, 0, 'a second click on the sliding contact');
  clock.ms = 700;
  input.tap(start);
  assert.equal(clears, 0, 'later in the slide too');
  input.tap({ x: 700, y: 300 });
  assert.equal(clears, 1, 'open map away from it');

  slide();
  clock.ms = 1000 + SLIDE_GRACE_MS + 1;
  input.tap(start);
  assert.equal(clears, 2, 'after the slide landed');

  slide();
  claimSelection('flights', 'def456');
  clock.ms = 300;
  input.tap(start);
  assert.equal(clears, 3, 'another selection ended the slide');
});
