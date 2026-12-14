// Ages counted to the world time ("3M AGO" at the scene's time) re-word as
// that time moves: playing, scrubbing or stepping. Each watched age keeps the
// span of world times it words the same over (`sameAgeSpan`); on each tick
// of the world clock a check per age says whether its time has left that
// span, and only those are re-worded. Nothing is followed with no age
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
  let off = null;

  const check = () => {
    let moved = null;
    for (const [id, age] of watched) {
      const at = age.read();
      if (at >= age.from && at < age.to) continue;
      (moved ??= []).push(id);
    }
    if (!moved) return;
    for (const id of moved) watched.delete(id);
    sync();
    onChange(moved);
  };

  function sync() {
    if (watched.size > 0 && off === null) off = clock.subscribe(check);
    else if (watched.size === 0 && off !== null) {
      off();
      off = null;
    }
  }

  return {
    /**
     * Watch the age a layer's row shows, from its stats at the world time
     * (`stats.atMs`).
     * @param {string} id
     * @param {object} stats Layer getStats() result.
     */
    watch(id, stats) {
      const dataAt = layerDataTime(stats);
      const ageMs = layerDataAgeMs(stats);
      if (dataAt === null || ageMs === null || !Number.isFinite(stats?.atMs)) {
        this.forget(id);
        return;
      }
      const span = sameAgeSpan(ageMs);
      watched.set(id, {
        read: clock.timeFor(id),
        from: dataAt + span.from,
        to: dataAt + span.to,
      });
      sync();
    },
    /** @param {string} id */
    forget(id) {
      if (watched.delete(id)) sync();
    },
    /** @param {string} id */
    has(id) {
      return watched.has(id);
    },
    /** Stop watching every age. */
    stop() {
      watched.clear();
      sync();
    },
  };
}
