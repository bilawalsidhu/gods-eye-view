import assert from 'node:assert/strict';
import test from 'node:test';
import { createRunArtifacts } from './artifacts.js';

function fakeMap({ refuse = () => false } = {}) {
  const drawn = new Map();
  let next = 0;
  return {
    drawn,
    applied: 0,
    apply(artifact) {
      this.applied += 1;
      if (refuse(artifact)) return null;
      const key = (next += 1);
      drawn.set(key, artifact);
      return () => drawn.delete(key);
    },
  };
}

const outline = { kind: 'outline', positions: [{ lat: 1, lon: 2 }] };
const marker = { kind: 'marker', position: { lat: 1, lon: 2 }, label: 'Cam 4' };

test("a run's overlays are drawn, hidden and drawn again from what was stored", () => {
  const map = fakeMap();
  const artifacts = createRunArtifacts({ apply: (a) => map.apply(a) });
  artifacts.set('r1', [outline, marker]);
  assert.equal(artifacts.shown('r1'), false, 'storing draws nothing');
  assert.equal(artifacts.show('r1'), 2);
  assert.equal(map.drawn.size, 2);
  assert.equal(artifacts.show('r1'), 2, 'showing twice draws once');
  assert.equal(map.applied, 2);
  artifacts.hide('r1');
  assert.equal(map.drawn.size, 0);
  assert.equal(artifacts.shown('r1'), false);
  artifacts.show('r1');
  assert.deepEqual([...map.drawn.values()], [outline, marker]);
});

test('stored overlays are copies: changing the source later changes nothing', () => {
  const map = fakeMap();
  const artifacts = createRunArtifacts({ apply: (a) => map.apply(a) });
  const live = { kind: 'marker', position: { lat: 1, lon: 2 } };
  artifacts.set('r1', [live]);
  live.position.lat = 50;
  artifacts.show('r1');
  assert.equal([...map.drawn.values()][0].position.lat, 1);
  assert.equal(Object.isFrozen([...map.drawn.values()][0].position), true);
});

test('clear removes the overlays and forgets them', () => {
  const map = fakeMap();
  const artifacts = createRunArtifacts({ apply: (a) => map.apply(a) });
  artifacts.set('r1', [outline]);
  artifacts.set('r2', [marker]);
  artifacts.show('r1');
  artifacts.show('r2');
  artifacts.clear('r1');
  assert.deepEqual([...map.drawn.values()], [marker]);
  assert.equal(artifacts.show('r1'), 0);
  assert.equal(artifacts.has('r1'), false);
  assert.equal(artifacts.has('r2'), true);
});

test('an overlay the map cannot draw is skipped, and one that throws does not stop the rest', () => {
  const map = fakeMap({ refuse: (a) => a.kind === 'outline' });
  const artifacts = createRunArtifacts({
    apply: (a) => {
      if (a.kind === 'broken') throw new Error('no');
      return map.apply(a);
    },
  });
  artifacts.set('r1', [outline, { kind: 'broken' }, marker]);
  assert.equal(artifacts.show('r1'), 1);
  assert.deepEqual([...map.drawn.values()], [marker]);
  artifacts.hide('r1');
  assert.equal(map.drawn.size, 0);
});

test("setting a run's overlays again replaces them, and the new ones are drawn if the old were", () => {
  const map = fakeMap();
  const artifacts = createRunArtifacts({ apply: (a) => map.apply(a) });
  artifacts.set('r1', [outline]);
  artifacts.show('r1');
  artifacts.set('r1', [marker]);
  assert.deepEqual([...map.drawn.values()], [marker]);
});
