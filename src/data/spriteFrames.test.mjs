import test from 'node:test';
import assert from 'node:assert/strict';
import { aircraftPartState, enginesTurn } from './modelPartDrivers.js';
import { partTableOf } from '../render/modelParts.js';
import {
  spriteFrame,
  spriteFrameCount,
  spritePhase,
  spriteStillFrame,
} from './spriteFrames.js';
import { HELICOPTER_VIEW } from './aircraftViews.js';
import { aircraftIcon, ROTOR_FRAMES } from './aircraftIcons.js';
import manifest from './aircraftViews.json' with { type: 'json' };

const svg = (uri) =>
  Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64').toString('utf8');

/** A subject with `count` frames at `fps`, as a manifest carries it. */
const subject = (count, fps) => ({
  first: 0,
  frames: { count, fps, parts: ['rotor'] },
});
const START = 1_700_000_000_000;

test('a subject with frames cycles at its fps by wall clock', () => {
  for (const [count, fps] of [
    [3, 10],
    [4, 6],
  ]) {
    const s = subject(count, fps);
    const stepMs = 1000 / fps;
    const seen = [];
    for (let i = 0; i < 3 * count; i++)
      seen.push(spriteFrame(s, 'abc123', START + i * stepMs + 1, true));
    for (let i = 1; i < seen.length; i++)
      assert.equal(seen[i], (seen[i - 1] + 1) % count, seen.join(','));
    assert.equal(new Set(seen).size, count, 'every frame shows');
    // Within one step it holds or steps once.
    const at = START + 5 * stepMs + 1;
    const held = spriteFrame(s, 'abc123', at, true);
    for (let ms = 0; ms < stepMs; ms += 10) {
      const frame = spriteFrame(s, 'abc123', at + ms, true);
      assert.ok(frame === held || frame === (held + 1) % count);
    }
  }
});

test('ids are out of step', () => {
  assert.equal(spritePhase('abc123'), spritePhase('abc123'));
  const ids = Array.from(
    { length: 24 },
    (_, i) => `a${i.toString(16).padStart(5, '0')}`,
  );
  const phases = ids.map(spritePhase);
  for (const phase of phases) assert.ok(phase >= 0 && phase < 1);
  assert.ok(new Set(phases).size > 20, 'phases differ by id');
  // At one instant a group shows every frame, not one.
  const s = subject(3, 10);
  const frames = new Set(ids.map((id) => spriteFrame(s, id, START, true)));
  assert.equal(frames.size, 3);
});

test('stopped holds the still frame', () => {
  const s = subject(3, 10);
  assert.equal(spriteStillFrame(s), 1, 'the middle frame');
  for (let i = 0; i < 6; i++)
    assert.equal(spriteFrame(s, 'abc123', START + i * 100, false), 1);
  // No steady clock: the still frame.
  assert.equal(spriteFrame(s, 'abc123', Number.NaN, true), 1);
  // The sprite turns exactly when the model's rotor does.
  const table = partTableOf({
    parts: [
      { name: 'body', kind: 'body' },
      { name: 'rotor_main', kind: 'spin', axis: [0, 1, 0] },
    ],
  });
  for (const state of [
    { onGround: false },
    { onGround: true, speedMps: 0 },
    { onGround: true, speedMps: 1 },
    { onGround: true, speedMps: 3 },
    { onGround: true, speedMps: null },
  ]) {
    const spins = aircraftPartState(table, state)?.spin?.rotor_main > 0;
    const frames = new Set(
      [0, 1, 2, 3].map((i) =>
        spriteFrame(s, 'abc123', START + i * 100 + 1, enginesTurn(state)),
      ),
    );
    assert.equal(frames.size, spins ? 3 : 1, JSON.stringify(state));
  }
});

test('a subject without frames is one view', () => {
  for (const s of [
    { first: 0 },
    null,
    undefined,
    { first: 0, frames: { count: 1, fps: 10 } },
    { first: 0, frames: { count: 3, fps: 0 } },
  ]) {
    assert.equal(spriteFrameCount(s), 1, JSON.stringify(s));
    assert.equal(spriteStillFrame(s), 0);
    for (let i = 0; i < 4; i++)
      assert.equal(spriteFrame(s, 'abc123', START + i * 100, true), 0);
  }
  assert.equal(
    spriteFrame(manifest.subjects.airliner, 'abc123', START, true),
    0,
  );
});

test('the helicopter is one subject of three rotor frames at 10 a second', () => {
  assert.equal(HELICOPTER_VIEW, manifest.subjects.helicopter);
  assert.deepEqual(manifest.subjects.helicopter.frames, {
    count: 3,
    fps: 10,
    parts: ['rotor'],
  });
  for (const name of ['helicopter0', 'helicopter1', 'helicopter2'])
    assert.equal(manifest.subjects[name], undefined, name);
  // The flat glyph turns through as many frames, the same still one.
  assert.equal(ROTOR_FRAMES, spriteFrameCount(HELICOPTER_VIEW));
  const frames = [0, 1, 2].map((frame) =>
    aircraftIcon('helicopter', 64, frame),
  );
  assert.equal(new Set(frames).size, 3);
  // Four blades repeat every 90°, so frames 30° apart loop seamlessly.
  assert.match(svg(frames[0]), /rotate\(15 0 -11\.2\)/);
  assert.match(svg(frames[1]), /rotate\(45 0 -11\.2\)/);
  assert.match(svg(frames[2]), /rotate\(75 0 -11\.2\)/);
  assert.equal(
    aircraftIcon('helicopter', 64),
    frames[spriteStillFrame(HELICOPTER_VIEW)],
  );
});
