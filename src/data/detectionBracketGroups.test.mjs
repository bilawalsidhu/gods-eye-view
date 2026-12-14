import assert from 'node:assert/strict';
import test from 'node:test';
import { DetectionBracketGroups } from './detectionBracketGroups.js';

test('an orbital badge survives threshold chatter and splits after a sustained loss', () => {
  const groups = new DetectionBracketGroups();
  const frame = {
    width: 800,
    height: 600,
    viewProjectionMatrix: [
      0, 0, 0, 0, 0.0001, 0, 0, 0, 0, 0.0001, 0, 0, 0, 0, 0, 1,
    ],
    uiRects: [],
  };
  const pos = { x: 6378137, y: 0, z: 0 };
  function paint(now, count) {
    frame.timestamp = now;
    groups.begin(frame, 10, { orbital: true, minCount: 3 });
    for (let i = 0; i < count; i++) {
      const cell = groups.sample(frame, pos, 400, 300, 30, 30, 'SEA');
      groups.add(cell, 'vessels', i, '#fff', 1, 400, 300, 30, 30, 0, false);
    }
    groups.finish(frame, new Map(), () => {}, new Map([['vessels', count]]));
    return groups.badges.length;
  }
  assert.equal(paint(0, 3), 1);
  for (let i = 1; i < 20; i++) assert.equal(paint(16 * i, i % 2 ? 2 : 3), 1);
  assert.equal(paint(395, 2), 1);
  assert.equal(paint(600, 2), 0);
  frame.uiRects = [{ x: 370, y: 280, w: 60, h: 40 }];
  assert.equal(paint(620, 3), 0, 'chrome immediately wins');
  for (let i = 0; i < 12; i++) {
    frame.uiRects[0].x = i % 2 ? 400 : 0;
    assert.equal(
      paint(640 + i * 20, 3),
      0,
      'no flashing as the badge crosses the panel edge',
    );
  }
  frame.uiRects = [];
  assert.equal(paint(1100, 3), 1, 'badge returns once clear');
});

test('numeric ALPR cluster count badges maintain >= 0.78 readability alpha even for dim fixtures', () => {
  const groups = new DetectionBracketGroups();
  const frame = {
    width: 800,
    height: 600,
    timestamp: 0,
    viewProjectionMatrix: [
      0, 0, 0, 0, 0.0001, 0, 0, 0, 0, 0.0001, 0, 0, 0, 0, 0, 1,
    ],
    uiRects: [],
  };
  const pos = { x: 6378137, y: 0, z: 0 };
  groups.begin(frame, 10, { minCount: 3 });
  for (let i = 0; i < 12; i++) {
    const cell = groups.sample(frame, pos, 400, 300, 18, 18, 'ALPR');
    groups.add(
      cell,
      'alpr-cameras',
      `alpr:${i}`,
      '#7fb6c4',
      0.42,
      400,
      300,
      18,
      18,
      1,
      false,
    );
  }
  const appended = [];
  groups.finish(
    frame,
    new Map(),
    (item) => appended.push({ color: item.color, alpha: item.alpha }),
    new Map([['alpr-cameras', 12]]),
  );
  assert.equal(groups.badges.length, 1);
  assert.equal(groups.badges[0].text, '12');
  assert.ok(
    groups.badges[0].alpha >= 0.78,
    `expected >= 0.78 alpha, got ${groups.badges[0].alpha}`,
  );
  assert.ok(appended[0].alpha >= 0.78);
});

test('an airport/air cluster badge steps off live aircraft fuselages when its centroid overlaps them', () => {
  const groups = new DetectionBracketGroups();
  const frame = {
    width: 800,
    height: 600,
    timestamp: 0,
    viewProjectionMatrix: [
      0, 0, 0, 0, 0.0001, 0, 0, 0, 0, 0.0001, 0, 0, 0, 0, 0, 1,
    ],
    uiRects: [],
  };
  const pos = { x: 6378137, y: 0, z: 0 };
  groups.begin(frame, 10, { minCount: 2 });
  for (let i = 0; i < 2; i++) {
    const cell = groups.sample(frame, pos, 400, 300, 14, 14, 'AIR');
    groups.add(cell, 'flights', `a${i}`, '#39d0ff', 1, 400, 300, 14, 14, 0, false);
  }
  // Aircraft sit right at the centroid (400, 300).
  const overlapsAir = (cx, cy, hw, hh) =>
    Math.abs(cx - 400) < hw + 10 && Math.abs(cy - 300) < hh + 10;
  groups.finish(
    frame,
    new Map(),
    () => {},
    new Map([['flights', 2]]),
    [],
    null,
    null,
    overlapsAir,
  );
  assert.equal(groups.badges.length, 1);
  const badge = groups.badges[0];
  assert.equal(
    overlapsAir(badge.x, badge.y, badge.hw, badge.hh),
    false,
    'air cluster badge steps cleanly off the live aircraft fuselages',
  );
  assert.ok(badge.y < 300, 'prefers stepping above the fuselages first');
});
