import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DETECTABLE_VIEW_MIN_MARGIN_PX,
  DetectableView,
} from './detectableView.js';

const WIDTH = 800;
const HEIGHT = 600;

/**
 * A view over an identity view-projection with w = 1 - z: a point's x and y
 * are its clip coordinates, so pixel (sx, sy) is at
 * x = sx / 400 - 1, y = 1 - sy / 300; z >= 1 is behind the eye. The horizon
 * hides every point whose x is below -5.
 */
function viewOf({
  boxes = new Map(),
  live = new Map(),
  viewport = true,
  occluder = {
    isPointVisibleAt: (xyz) => xyz[0] >= -5,
  },
} = {}) {
  const vp = new Float64Array(16);
  vp[0] = 1;
  vp[5] = 1;
  vp[11] = -1;
  vp[15] = 1;
  const view = new DetectableView();
  view.begin(
    { occluder, viewProjectionMatrix: vp, width: WIDTH, height: HEIGHT },
    boxes,
    live,
    viewport,
  );
  view.forLayer('flights');
  return view;
}

/** Ask about a candidate at pixel (sx, sy), or at a world x, y, z. */
function at(view, { sx, sy, x, y, z = 0, margin = 0 }) {
  view.at[0] = x ?? sx / 400 - 1;
  view.at[1] = y ?? 1 - sy / 300;
  view.at[2] = z;
  view.at[3] = margin;
}

test('a candidate on the screen is kept; past the horizon, behind the eye or off the screen it is left out and counted', () => {
  const view = viewOf();
  at(view, { sx: 400, sy: 300 });
  assert.equal(view.keeps('a', 'FIRE', false), true);
  at(view, { x: -6, y: 0 });
  assert.equal(view.keeps('b', 'FIRE', false), false, 'past the horizon');
  at(view, { sx: 400, sy: 300, z: 2 });
  assert.equal(view.keeps('c', 'FIRE', false), false, 'behind the eye');
  at(view, { sx: -DETECTABLE_VIEW_MIN_MARGIN_PX - 1, sy: 300 });
  assert.equal(view.keeps('d', 'FIRE', false), false, 'off the screen');
  assert.equal(view.culled, 3);
  assert.equal(view.culledMoving, false, 'fires do not move');
  at(view, { sx: WIDTH + 500, sy: 300 });
  assert.equal(view.keeps('e', 'AIR', false), false);
  assert.equal(view.culledMoving, true, 'an aircraft does');
});

test('off the screen, a candidate within its margin is kept, and the margin is never less than the least', () => {
  const view = viewOf();
  at(view, { sx: -DETECTABLE_VIEW_MIN_MARGIN_PX + 1, sy: 300, margin: 0 });
  assert.equal(view.keeps('a', 'AIR', false), true, 'the least margin');
  at(view, { sx: -90, sy: 300, margin: 100 });
  assert.equal(view.keeps('b', 'AIR', false), true, 'its own margin');
  at(view, { sx: 400, sy: HEIGHT + 101, margin: 100 });
  assert.equal(view.keeps('c', 'AIR', false), false);
  assert.equal(view.culled, 1);
});

test('a candidate detection holds a box or a callout for is kept wherever it is', () => {
  const view = viewOf({
    boxes: new Map([['flights', new Map([['boxed', {}]])]]),
    live: new Map([['flights', new Set(['labelled'])]]),
  });
  at(view, { x: -6, y: 0, z: 2 });
  assert.equal(view.keeps('boxed', 'AIR', false), true);
  assert.equal(view.keeps('labelled', 'AIR', false), true);
  assert.equal(view.keeps('other', 'AIR', false), false);
  // Held for another layer only: not held for this one.
  view.forLayer('vessels');
  assert.equal(view.keeps('boxed', 'SEA', false), false);
  assert.equal(view.culled, 2);
});

test('a candidate placed by its card is left out past the horizon only', () => {
  const view = viewOf();
  at(view, { sx: 400, sy: 300, z: 2 });
  assert.equal(view.keeps('a', 'SEA', true), true, 'behind the eye');
  at(view, { sx: -500, sy: 300 });
  assert.equal(view.keeps('b', 'SEA', true), true, 'off the screen');
  at(view, { x: -6, y: 0 });
  assert.equal(view.keeps('c', 'SEA', true), false, 'past the horizon');
});

test('through a lens the screen test is not made; with no occluder no horizon one', () => {
  const lens = viewOf({ viewport: false });
  at(lens, { sx: -500, sy: 300 });
  assert.equal(lens.keeps('a', 'AIR', false), true);
  at(lens, { sx: 400, sy: 300, z: 2 });
  assert.equal(lens.keeps('b', 'AIR', false), false, 'behind the eye still');
  const open = viewOf({ occluder: null, viewport: false });
  at(open, { x: -6, y: 0 });
  assert.equal(open.keeps('c', 'AIR', false), true);
});

test('an occluder with a point test only is asked with the point', () => {
  const seen = [];
  const view = viewOf({
    occluder: {
      isPointVisible: (point) => (seen.push({ ...point }), point.x >= -5),
    },
  });
  at(view, { x: -6, y: 0.5, z: 0.25 });
  assert.equal(view.keeps('a', 'AIR', false), false);
  assert.deepEqual(seen, [{ x: -6, y: 0.5, z: 0.25 }]);
});

test('keepsCandidate keeps a tracked candidate, reads positionXYZ before position, and counts a transit vehicle as moving', () => {
  const view = viewOf();
  const far = { x: -6, y: 0, z: 0 };
  assert.equal(
    view.keepsCandidate(
      { sourceId: 't', type: 'AIR', position: far, skipLabel: true },
      0,
    ),
    true,
    'tracked',
  );
  assert.equal(
    view.keepsCandidate(
      {
        sourceId: 'u',
        type: 'AIR',
        position: far,
        skipLabel: true,
        tracked: false,
      },
      0,
    ),
    false,
    'a label withheld is not tracking',
  );
  assert.equal(
    view.keepsCandidate(
      {
        sourceId: 'x',
        type: 'FIRE',
        position: far,
        positionXYZ: new Float64Array([0, 0, 0]),
      },
      0,
    ),
    true,
    'its numbers, on the screen',
  );
  assert.equal(
    view.keepsCandidate({ type: 'AIR', position: far }, 0),
    true,
    'no id: nothing to know it by',
  );
  assert.equal(
    view.keepsCandidate({ sourceId: 'y', type: 'AIR', position: null }, 0),
    true,
    'no point',
  );
  view.culledMoving = false;
  assert.equal(
    view.keepsCandidate(
      { sourceId: 'bus', type: 'STOP', tier: 'transit_bus', position: far },
      0,
    ),
    false,
  );
  assert.equal(view.culledMoving, true);
});

test('end lets go of what the paint lent', () => {
  const boxes = new Map([['flights', new Map()]]);
  const view = viewOf({ boxes });
  view.end();
  assert.equal(view._boxStatesByLayer, null);
  assert.equal(view._boxStates, null);
  assert.equal(view._occluder, null);
  assert.equal(view._vp, null);
});
