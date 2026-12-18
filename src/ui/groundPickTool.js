/**
 * One point picked on the globe, for a Setup field (Directions' From and
 * To): `pick()` takes the pointer, as Draw does, and resolves the ground
 * point the next click lands on. Escape, `cancel()`, a newer tool taking the
 * pointer or `destroy()` resolve it with null. A click over the sky picks
 * nothing and the pick waits on.
 */
import { claimPointer, releasePointer } from '../data/inputOwnership.js';
import { toLonLatH } from '../geo/ellipsoid.js';
import { inputFor as defaultInputFor } from '../input/dispatcher.js';

export const GROUND_PICK_OWNER = 'ground-pick';

/**
 * @param {{viewer: object, inputFor?: Function, documentRef?: ?object}} deps
 * @returns {{pick: () => Promise<?{lat: number, lon: number}>,
 *   cancel: () => void, picking: () => boolean, destroy: () => void}}
 */
export function initGroundPickTool({
  viewer,
  inputFor = defaultInputFor,
  documentRef = globalThis.document,
}) {
  let lease = null;
  let settle = null;
  let unbind = null;
  let releaseTimer = null;
  let destroyed = false;

  const onKey = (event) => {
    if (!settle || event.key !== 'Escape') return;
    event.preventDefault?.();
    event.stopImmediatePropagation?.();
    end(null);
  };

  function bind() {
    if (unbind) return;
    const input = inputFor(viewer);
    const offs = [
      input.onPointer('click', onClick, { lease: () => lease }),
      input.suppressStockClicks(),
    ];
    documentRef?.addEventListener?.('keydown', onKey, true);
    unbind = () => {
      offs.forEach((off) => off());
      documentRef?.removeEventListener?.('keydown', onKey, true);
    };
  }

  function letGo() {
    unbind?.();
    unbind = null;
    releasePointer(lease);
    lease = null;
  }

  /** Resolve the pick in hand, if any, and stop listening. */
  function end(point, { afterDispatch = false } = {}) {
    const done = settle;
    settle = null;
    // The renderer's click and the browser's DOM click share one input
    // event: the pointer stays taken until this one has gone everywhere, so
    // no card under it opens too (the Directions layer does the same).
    if (afterDispatch) {
      unbind?.();
      unbind = null;
      releaseTimer = setTimeout(() => {
        releaseTimer = null;
        if (!settle) letGo();
      }, 0);
    } else letGo();
    done?.(point);
  }

  function onClick(event) {
    if (!settle) return;
    const ecef = event.ground?.();
    const carto = ecef ? toLonLatH(ecef) : null;
    if (!carto) return;
    end({ lat: carto.lat, lon: carto.lon }, { afterDispatch: true });
  }

  return {
    pick() {
      if (destroyed) return Promise.resolve(null);
      // A pick already waiting ends empty; this one keeps its pointer.
      if (settle) {
        const before = settle;
        settle = null;
        before(null);
      }
      if (releaseTimer) {
        clearTimeout(releaseTimer);
        releaseTimer = null;
      }
      if (!lease) {
        const claimed = claimPointer(GROUND_PICK_OWNER, {
          onLost: () => {
            if (lease !== claimed) return;
            lease = null;
            end(null);
          },
        });
        lease = claimed;
      }
      bind();
      return new Promise((resolve) => {
        settle = resolve;
      });
    },
    cancel: () => {
      if (settle) end(null);
    },
    picking: () => Boolean(settle),
    destroy() {
      destroyed = true;
      if (releaseTimer) clearTimeout(releaseTimer);
      releaseTimer = null;
      end(null);
    },
  };
}
