// Ages counted to the world time ("3M AGO" at the scene's time) re-word as
// that time moves: playing, scrubbing or stepping. Each watched age keeps the
// span of world times it words the same over (`sameAgeSpan`); on each tick
// of the world clock a check per age says whether its time has left that
// span, and only those are re-worded. An age shown again after the time
// moved (a finder filter cleared, a row redrawn from its last words) is
// re-worded at once. The clock is followed once, only while an age is
// watched.
import { layerDataAgeMs, layerDataTime } from '../time/ageUnit.js';
import { sameAgeSpan } from './ageTick.js';

/**
 * @param {{ subscribe: (listener: () => void) => () => void,
 *   timeFor: (id: string) => () => number }} clock The world clock.
 * @param {(ids: Array<string>) => void} onChange Re-words the ids whose
 *   shown age would now read differently.
 */
export function createWorldAgeWatch(clock, onChange) {
  /** @type {Map<string, {read: () => number, from: number, to: number}>} */
  const watched = new Map();
  // The shown words each id was last re-worded for at once: a source whose
  // own time lags the clock is re-worded once, never in a loop.
  /** @type {Map<string, string>} */
  const rewordedFor = new Map();
  let off = null;
  let owed = null;

  function follow() {
    if (watched.size > 0 && off === null) off = clock.subscribe(check);
  }
  function unfollow() {
    if (watched.size === 0 && off !== null) {
      off();
      off = null;
    }
  }

  function check() {
    // Nothing left to watch (all re-worded, none watched again): let go.
    if (watched.size === 0) return unfollow();
    let moved = null;
    for (const [id, age] of watched) {
      const at = age.read();
      if (at >= age.from && at < age.to) continue;
      (moved ??= []).push(id);
    }
    if (!moved) return;
    // Kept followed: the re-worded rows are watched again at once.
    for (const id of moved) watched.delete(id);
    onChange(moved);
  }

  function rewordSoon(id) {
    if (owed === null) {
      const batch = new Set();
      owed = batch;
      queueMicrotask(() => {
        // Stopped since, or every id in it forgotten: nothing to re-word.
        if (owed !== batch) return;
        owed = null;
        if (batch.size > 0) onChange([...batch]);
      });
    }
    owed.add(id);
  }

  return {
    /**
     * Watch the age a layer's row shows, worded from its stats at the
     * world time (`stats.atMs`).
     * @param {string} id
     * @param {object} stats Layer getStats() result.
     */
    watch(id, stats) {
      const dataAt = layerDataTime(stats);
      const shownAge = layerDataAgeMs(stats);
      if (
        dataAt === null ||
        shownAge === null ||
        !Number.isFinite(stats?.atMs)
      ) {
        this.forget(id);
        return;
      }
      const read = clock.timeFor(id);
      const at = read();
      const shown = sameAgeSpan(shownAge);
      const words = `${dataAt}|${shown.from}`;
      // Worded for another time than the clock's now: re-word it, once.
      if (
        (at < dataAt + shown.from || at >= dataAt + shown.to) &&
        rewordedFor.get(id) !== words
      ) {
        rewordedFor.set(id, words);
        watched.delete(id);
        rewordSoon(id);
        return;
      }
      rewordedFor.delete(id);
      const span = sameAgeSpan(at - dataAt);
      watched.set(id, { read, from: dataAt + span.from, to: dataAt + span.to });
      follow();
    },
    /** @param {string} id */
    forget(id) {
      rewordedFor.delete(id);
      owed?.delete(id);
      watched.delete(id);
      // Also when check() let it go already: nothing watched, no clock.
      unfollow();
    },
    /** @param {string} id */
    has(id) {
      return watched.has(id);
    },
    /** Stop watching every age. */
    stop() {
      watched.clear();
      rewordedFor.clear();
      owed = null;
      unfollow();
    },
  };
}
