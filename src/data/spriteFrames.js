/**
 * @module spriteFrames
 * @description Which of its frames a view-sheet subject shows at a time. A
 * subject whose moving parts read at sprite size (a helicopter's rotor)
 * carries `frames: {count, fps, parts}` in its sheet's manifest: `count`
 * blocks of the sheet, one after another from its `first` cell, each with
 * the named spin parts turned a step further. The frames step at `fps` by
 * the wall clock; each id starts at its own phase, so subjects moving
 * together do not change frame in step. While its parts do not turn (for an
 * aircraft, `enginesTurn`) a subject holds its still frame, the middle one.
 * A subject without frames is one view, frame 0.
 *
 * Choosing a frame is a few arithmetic operations and one map lookup of the
 * id's phase, with nothing allocated once the id has been seen.
 */

import { fnv1a } from './fnv1a.js';

/** Phase by id: hashing each id once, as many as the subjects seen. */
const phases = new Map();
const PHASES_MAX = 4096;

/**
 * How many frames a subject turns through: its manifest's `frames.count`
 * when it has two or more at a positive rate, else 1.
 * @param {{frames?: {count?: number, fps?: number}}|null|undefined} subject
 * @returns {number}
 */
export function spriteFrameCount(subject) {
  const frames = subject?.frames;
  return frames && frames.count > 1 && frames.fps > 0 ? frames.count : 1;
}

/**
 * The frame a subject shows while its parts do not turn: the middle one.
 * @param {{frames?: {count?: number, fps?: number}}|null|undefined} subject
 * @returns {number}
 */
export function spriteStillFrame(subject) {
  return Math.floor(spriteFrameCount(subject) / 2);
}

/**
 * An id's phase, 0 (inclusive) to 1, the same for the same id every time
 * (FNV-1a over its characters, mixed).
 * @param {string} id
 * @returns {number}
 */
export function spritePhase(id) {
  const key = String(id ?? '');
  let phase = phases.get(key);
  if (phase !== undefined) return phase;
  let hash = fnv1a(key);
  // Mixed (MurmurHash3's finaliser), so ids differing in their last
  // characters, as ICAO addresses do, spread over the whole range.
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  phase = (hash >>> 0) / 0x100000000;
  if (phases.size >= PHASES_MAX) phases.clear();
  phases.set(key, phase);
  return phase;
}

/**
 * The frame `subject` shows for `id` at `nowMs`: 0 for a subject without
 * frames; its still frame while `moving` is false (or with no steady
 * clock); else stepping through its frames at its `fps` from the id's phase.
 * @param {{frames?: {count?: number, fps?: number}}|null|undefined} subject
 *   Its manifest entry.
 * @param {string} id
 * @param {number} nowMs Epoch ms (any steady clock).
 * @param {boolean} moving Whether its parts turn.
 * @returns {number} 0 to `spriteFrameCount(subject) - 1`.
 */
export function spriteFrame(subject, id, nowMs, moving) {
  const count = spriteFrameCount(subject);
  if (count === 1) return 0;
  if (!moving || !Number.isFinite(nowMs)) return count >> 1;
  const step = Math.floor(
    (nowMs / 1000) * subject.frames.fps + spritePhase(id) * count,
  );
  return ((step % count) + count) % count;
}
