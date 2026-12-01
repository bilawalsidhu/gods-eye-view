// While a click's centring slides the selected contact away, a click where
// it stood when the slide began is a click on it; the slide's record ends
// when it lands (and a moment after) and when the selection changes
// (src/data/selectionSlide.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SLIDE_GRACE_MS,
  CLICK_REACH_PX,
  _setSlideClockForTest,
  isOnSlidingSelection,
  slidingSelectionAt,
} from './selectionSlide.js';
import {
  _resetSelectionForTest,
  claimSelection,
  flyKeepingView,
  releaseSelection,
} from './clickSelect.js';
import { fromDegrees } from '../geo/index.js';
import { bindClickCamera } from '../testSupport/clickCamera.mjs';

const START = Object.freeze({ x: 800, y: 300 });
const AT = fromDegrees(-97.7, 30.27, 10_000);

/** A camera whose slides the test's clock times. */
function setup(t) {
  _resetSelectionForTest();
  const clock = { ms: 0 };
  _setSlideClockForTest(() => clock.ms);
  const viewer = { isDestroyed: () => false, scene: {} };
  const camera = bindClickCamera(viewer);
  t.after(() => {
    camera.unbind();
    _setSlideClockForTest(null);
    _resetSelectionForTest();
  });
  const query = { project: () => ({ ...START }) };
  const fly = (layerId = 'flights', id = 'abc123') =>
    flyKeepingView(camera.port, AT, 1, {
      selection: { layerId, id },
      query,
    });
  return { clock, fly };
}

test('a click near where the selected contact was, while it slides and just after, is a click on it', (t) => {
  const { clock, fly } = setup(t);
  claimSelection('flights', 'abc123');
  assert.equal(fly(), true);
  clock.ms = 300;
  assert.equal(isOnSlidingSelection('flights', 'abc123', START), true);
  assert.equal(
    isOnSlidingSelection('flights', 'abc123', {
      x: START.x + CLICK_REACH_PX,
      y: START.y,
    }),
    true,
    'at the edge of its reach',
  );
  assert.equal(
    isOnSlidingSelection('flights', 'abc123', {
      x: START.x + CLICK_REACH_PX + 1,
      y: START.y,
    }),
    false,
    'past it',
  );
  assert.equal(isOnSlidingSelection('military', 'abc123', START), false);
  assert.equal(isOnSlidingSelection('flights', 'def456', START), false);
  clock.ms = 1000 + SLIDE_GRACE_MS;
  assert.equal(isOnSlidingSelection('flights', 'abc123', START), true);
  clock.ms = 1000 + SLIDE_GRACE_MS + 1;
  assert.equal(slidingSelectionAt(START), null, 'over');
});

test('a selection change or a deselection ends the slide', (t) => {
  const { clock, fly } = setup(t);
  claimSelection('flights', 'abc123');
  fly();
  claimSelection('ais-live-vessels', 'v1');
  clock.ms = 300;
  assert.equal(slidingSelectionAt(START), null, 'another selected');
  claimSelection('flights', 'abc123');
  fly();
  releaseSelection('flights', 'abc123');
  assert.equal(slidingSelectionAt(START), null, 'deselected');
});

test('a centring of something that is not the selection notes no slide', (t) => {
  const { fly } = setup(t);
  claimSelection('flights', 'abc123');
  fly('submarine-cables', 'c1');
  assert.equal(slidingSelectionAt(START), null);
  fly('flights', 'def456');
  assert.equal(slidingSelectionAt(START), null);
});
