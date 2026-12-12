/**
 * The map overlays a run owns: its outline, footprints, candidate markers.
 * A run stores them once, as plain data, when it finishes; showing them again
 * draws that stored data and never asks a live feed. The host draws each
 * overlay through `apply`, which returns how to remove it.
 */
import { frozenCopy } from './frozenCopy.js';

/**
 * @param {{apply: (artifact: object) => ?(() => void)}} options `apply`
 *   draws one overlay and returns its removal, or null for a kind it does not
 *   draw.
 */
export function createRunArtifacts({ apply }) {
  /** runId → {list, removers}; `removers` is null while hidden. */
  const runs = new Map();

  const hide = (runId) => {
    const entry = runs.get(runId);
    if (!entry?.removers) return;
    for (const remove of entry.removers.splice(0)) {
      try {
        remove();
      } catch {
        // The overlay is gone with its layer.
      }
    }
    entry.removers = null;
  };

  const show = (runId) => {
    const entry = runs.get(runId);
    if (!entry) return 0;
    if (entry.removers) return entry.removers.length;
    entry.removers = [];
    for (const artifact of entry.list) {
      let remove = null;
      try {
        remove = apply(artifact);
      } catch {
        remove = null;
      }
      if (typeof remove === 'function') entry.removers.push(remove);
    }
    return entry.removers.length;
  };

  return Object.freeze({
    /** Store a run's overlays, replacing any it had; redraws if shown. */
    set(runId, artifacts) {
      const wasShown = Boolean(runs.get(runId)?.removers);
      hide(runId);
      runs.set(runId, { list: frozenCopy(artifacts ?? []), removers: null });
      if (wasShown) show(runId);
    },
    /** Draw a run's overlays; returns how many are on the map. */
    show,
    hide,
    /** Remove a run's overlays from the map and forget them. */
    clear(runId) {
      hide(runId);
      runs.delete(runId);
    },
    has: (runId) => runs.has(runId),
    shown: (runId) => Boolean(runs.get(runId)?.removers),
  });
}
