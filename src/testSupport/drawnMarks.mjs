// Shapes drawn the way the browser draws them, for tests: each click is a
// globe pick (an ECEF point turned back into degrees, as the resolver's
// pickWorldFromScreen does), the session's finished spec goes to a real
// annotation engine, and the board's mark is what Draw's rows and the Areas
// page read.
import { fromDegrees, toLonLatH } from '../geo/ellipsoid.js';
import { createAnnotationEngine } from '../annotations/annotationEngine.js';
import {
  addVertex,
  createDrawSession,
  finishSpec,
} from '../annotations/drawMode.js';

/** A click on the globe at `[lon, lat]` degrees, as the pick hands it over. */
export function pickAt([lon, lat]) {
  return toLonLatH(fromDegrees(lon, lat, 0));
}

/** A freehand stroke: `count` samples round a circle `radius` degrees wide. */
export function freehandStroke([lon, lat], radius = 0.05, count = 40) {
  return Array.from({ length: count }, (_, i) => {
    const angle = (2 * Math.PI * i) / count;
    return [lon + radius * Math.cos(angle), lat + radius * Math.sin(angle)];
  });
}

/**
 * The board's mark for one shape drawn through Draw: `shape` as the Draw
 * controls name it (`pin`, `line`, `rect`, `area`, `free`), `points` the
 * clicks (a rectangle's two corners, a freehand stroke's samples).
 */
export async function drawMark(shape, points, { label = '' } = {}) {
  const raf = globalThis.requestAnimationFrame;
  const caf = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  const renderer = {
    add() {},
    update() {},
    remove() {},
    sync() {},
    destroy() {},
  };
  const engine = createAnnotationEngine({ viewer: {}, renderer });
  try {
    const session = createDrawSession(shape);
    for (const point of points) addVertex(session, pickAt(point));
    const spec = finishSpec(session, { label });
    if (!spec) throw new Error(`the ${shape} cannot finish`);
    await engine.annotate([spec], { persist: true, flyTo: false });
    const [mark] = engine.list();
    if (!mark) throw new Error(`the board took no ${shape}`);
    return mark;
  } finally {
    engine.destroy?.();
    if (raf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = raf;
    if (caf === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = caf;
  }
}
