/**
 * A satellites rendering facade turned into one a host with no object per
 * dot may give: `_pointPosition` answers ONE view, re-aimed at the dot asked
 * for on every call, and `_pointPositionInto(noradId, out)` copies into the
 * caller's vector. The view is valid only until the next call of any of the
 * facade's methods: every other call leaves it NaN, so code that kept it
 * reads NaN or another dot, never the dot it asked for.
 */
import { vec } from '../geo/vector.js';

/**
 * Turn `rendering` (in place) into a facade that hands out one reused point.
 * @param {object} rendering The facade, with `_pointPosition`.
 * @param {{xyz?: boolean}} [options] `xyz`: offer `_pointPositionInto`
 *   (default); false leaves it out (a host with the view alone).
 * @returns {object} `rendering`.
 */
export function reuseOnePoint(rendering, { xyz = true } = {}) {
  const position = rendering._pointPosition;
  const view = vec(Number.NaN, Number.NaN, Number.NaN);
  const poison = () => {
    view.x = Number.NaN;
    view.y = Number.NaN;
    view.z = Number.NaN;
  };
  for (const key of Object.keys(rendering)) {
    const method = rendering[key];
    if (typeof method !== 'function' || key === '_pointPosition') continue;
    rendering[key] = function (...args) {
      poison();
      return method.apply(this, args);
    };
  }
  rendering._pointPosition = (noradId) => {
    const p = position(noradId);
    if (!p) {
      poison();
      return null;
    }
    view.x = p.x;
    view.y = p.y;
    view.z = p.z;
    return view;
  };
  if (xyz)
    rendering._pointPositionInto = (noradId, out) => {
      poison();
      const p = position(noradId);
      if (!p) return false;
      out.x = p.x;
      out.y = p.y;
      out.z = p.z;
      return true;
    };
  else delete rendering._pointPositionInto;
  return rendering;
}
