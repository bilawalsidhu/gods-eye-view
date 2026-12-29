import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectScreenPoint } from './dispatcher.js';
import { fromDegrees } from '../geo/ellipsoid.js';
import {
  registerClickClaim,
  registerPickOwner,
  setClickCardHitTest,
  unregisterClickClaim,
  unregisterPickOwner,
} from '../data/pickRegistry.js';

function makeViewer({
  pick = () => null,
  drillPick = () => [],
  pickPosition = () => null,
  pickEllipsoid = () => null,
} = {}) {
  const viewer = {
    isDestroyed: () => false,
    scene: { canvas: { clientWidth: 1200, clientHeight: 800 } },
  };
  const query = {
    pick,
    drillPick,
    pickPosition,
    pickEllipsoid,
  };
  return { viewer, query };
}

test('inspectScreenPoint returns null for destroyed or invalid inputs', () => {
  assert.equal(inspectScreenPoint(null, { x: 10, y: 20 }), null);
  assert.equal(
    inspectScreenPoint({ isDestroyed: () => true }, { x: 10, y: 20 }),
    null,
  );
  const { viewer, query } = makeViewer();
  assert.equal(
    inspectScreenPoint(viewer, { x: Number.NaN, y: 20 }, { query }),
    null,
  );
});

test('inspectScreenPoint returns ground ECEF and surface true on empty globe, null ground over sky', () => {
  const sf = fromDegrees(-122.4194, 37.7749, 120);
  const { viewer, query } = makeViewer({
    pickPosition: () => sf,
  });
  const res = inspectScreenPoint(viewer, { x: 400, y: 300 }, { query });
  assert.equal(res.masked, false);
  assert.equal(res.surface, true);
  assert.equal(res.hit, null);
  assert.deepEqual(res.ground, sf);

  const sky = makeViewer();
  const skyRes = inspectScreenPoint(
    sky.viewer,
    { x: 10, y: 10 },
    { query: sky.query },
  );
  assert.equal(skyRes.ground, null);
  assert.equal(skyRes.surface, true);
});

test('inspectScreenPoint passes through trail hits to the aircraft underneath', (t) => {
  registerPickOwner('trails', (id) => id === 'trail:1');
  registerPickOwner('flights', (id) => id === 'a1b2c3');
  t.after(() => {
    unregisterPickOwner('trails');
    unregisterPickOwner('flights');
  });

  const { viewer, query } = makeViewer({
    pick: () => ({ set: 'trails:1', id: 'trail:1', surface: false }),
    drillPick: () => [
      { set: 'trails:1', id: 'trail:1', surface: false },
      { set: 'flights:1', id: 'a1b2c3', surface: false },
    ],
  });

  const res = inspectScreenPoint(viewer, { x: 300, y: 200 }, { query });
  assert.equal(res.id, 'a1b2c3');
  assert.equal(res.ownerId, 'flights');
  assert.equal(res.surface, false);
});

test('inspectScreenPoint passes a genuine ClickEvent to clickCard so installation claims yield to aircraft', (t) => {
  registerPickOwner('flights', (id) => id === 'f1');
  let sawTopHit = null;
  registerClickClaim('military-installations', (event) => {
    sawTopHit = event.topHit;
    if (event.topHit) return null;
    return { sourceId: 'military-installations', entryId: 'base-1' };
  });
  t.after(() => {
    unregisterPickOwner('flights');
    unregisterClickClaim('military-installations');
  });

  const { viewer, query } = makeViewer({
    pick: () => ({ set: 'flights:1', id: 'f1', surface: false }),
  });
  const res = inspectScreenPoint(viewer, { x: 100, y: 100 }, { query });
  assert.equal(sawTopHit?.id, 'f1');
  assert.equal(res.overlayCard, null);
  assert.equal(res.ownerId, 'flights');

  const empty = makeViewer();
  const baseRes = inspectScreenPoint(
    empty.viewer,
    { x: 100, y: 100 },
    { query: empty.query },
  );
  assert.deepEqual(baseRes.overlayCard, {
    sourceId: 'military-installations',
    entryId: 'base-1',
  });
  assert.equal(baseRes.surface, false);
});

test('inspectScreenPoint suppresses scene hits when an overlay card is on top', (t) => {
  setClickCardHitTest(() => ({ sourceId: 'cctv-count', entryId: 'cluster-7' }));
  t.after(() => setClickCardHitTest(null));
  const { viewer, query } = makeViewer({
    pick: () => ({ set: 'earthquakes:1', id: 'earthquake:ci1', surface: false }),
    pickPosition: () => fromDegrees(-122.4, 37.7, 0),
  });
  const res = inspectScreenPoint(viewer, { x: 50, y: 50 }, { query });
  assert.deepEqual(res.overlayCard, {
    sourceId: 'cctv-count',
    entryId: 'cluster-7',
  });
  assert.equal(res.hit, null);
  assert.equal(res.surface, false);
  assert.deepEqual(res.windowHit(9, 9), {
    id: null,
    drawHit: null,
    surface: false,
  });
});

test('inspectScreenPoint supports wider windowHit fallback for thin cable lines on empty surface', () => {
  const { viewer, query } = makeViewer({
    pick: (_x, _y, win) =>
      win?.width === 9
        ? {
            set: 'submarine-cables:1:lines',
            id: 'cable:4:line:0',
            surface: false,
          }
        : null,
  });
  const res = inspectScreenPoint(viewer, { x: 20, y: 20 }, { query });
  assert.equal(res.surface, true);
  const wide = res.windowHit(9, 9);
  assert.equal(wide.drawHit?.set, 'submarine-cables:1:lines');
  assert.equal(wide.drawHit?.id, 'cable:4:line:0');
});
