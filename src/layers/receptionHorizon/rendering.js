/**
 * @module layers/receptionHorizon/rendering
 * @description Draws the horizon through the renderer's draw port: per
 * altitude band a translucent wall from the band's floor to its ceiling with
 * a bright rim on top, a mast at the antenna and a drop line under the
 * farthest position heard. Nothing here is pickable: the shell surrounds the
 * aircraft it was measured from, and a click must reach them through it.
 */
import { FOOT_M } from '../../data/units.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { hexColor } from '../../render/color.js';
import { drawOf } from '../../render/rendererOf.js';
import { horizonOutline } from './model.js';
import { ANTENNA_COLOR, LAYER_ID } from './policy.js';

const WALL_ALPHA = 0.2;
const RIM_ALPHA = 0.95;
const MAST_ALPHA = 0.7;
const LINE_WIDTH_PX = 2;
/** The antenna mast rises through the whole shell. */
const MAST_HEIGHT_FT = 45_000;
/** Draw sets made, so each layer instance's sets have ids of their own. */
let instances = 0;

/**
 * Drawn heights for a barometric altitude. `verticalScale` stretches heights
 * for display only; ranges and positions are never scaled.
 * @param {number} feet
 * @param {number} [verticalScale]
 * @returns {number} Metres above the ellipsoid.
 */
export function horizonHeightM(feet, verticalScale = 1) {
  return Math.max(0, feet) * FOOT_M * verticalScale;
}

function lineItem(id, positions, color, alpha = RIM_ALPHA) {
  return {
    id,
    positions,
    widthPx: LINE_WIDTH_PX,
    mode: '3d',
    style: { kind: 'solid', color: hexColor(color, alpha) },
  };
}

/** A vertical line from the ellipsoid up to `heightM`. */
function upright({ lon, lat }, heightM) {
  return [fromDegrees(lon, lat, 0), fromDegrees(lon, lat, heightM)];
}

/**
 * The draw items for one horizon snapshot: a wall and a rim per band and
 * outline run, the mast, and the farthest position's drop line.
 * @param {object} snapshot `createHorizonModel().snapshot()`.
 * @param {{verticalScale?: number}} [options]
 * @returns {{walls: import('../../render/contract/draw').ShapeItem[],
 *   lines: import('../../render/contract/draw').LineItem[]}}
 */
export function horizonItems(snapshot, { verticalScale = 1 } = {}) {
  const walls = [];
  const lines = [];
  const { antenna, farthest, bands } = snapshot;
  if (!antenna) return { walls, lines };
  const height = (feet) => horizonHeightM(feet, verticalScale);
  for (const band of bands) {
    const floorM = height(band.drawFloorFt);
    const ceilingM = height(band.drawCeilingFt);
    band.arcs.forEach((arc, run) => {
      const id = `${band.id}:${run}`;
      const positions = horizonOutline(arc, antenna).map(({ lon, lat }) =>
        fromDegrees(lon, lat, ceilingM),
      );
      walls.push({
        id,
        geometry: {
          kind: 'wall',
          positions,
          minimumHeights: positions.map(() => floorM),
          maximumHeights: positions.map(() => ceilingM),
        },
        fill: hexColor(band.color, WALL_ALPHA),
      });
      lines.push(lineItem(`rim:${id}`, positions, band.color));
    });
  }
  lines.push(
    lineItem(
      'mast',
      upright(antenna, height(MAST_HEIGHT_FT)),
      ANTENNA_COLOR,
      MAST_ALPHA,
    ),
  );
  if (farthest) {
    const band = bands.find((entry) => entry.id === farthest.bandId);
    lines.push(
      lineItem(
        'farthest',
        upright(farthest, height(farthest.altitudeFt)),
        band?.color ?? ANTENNA_COLOR,
      ),
    );
  }
  return { walls, lines };
}

/**
 * Draws horizon snapshots into two draw sets it owns, hidden until shown.
 * @param {object} viewer The scene object a renderer is bound to.
 * @returns {{draw: Function, setVisible: Function, destroy: Function}}
 */
export function createHorizonRenderer(viewer) {
  const port = drawOf(viewer);
  const prefix = `${LAYER_ID}:${++instances}`;
  const hidden = { pickable: false, show: false };
  const walls = port.shapes({ id: `${prefix}:walls`, ...hidden });
  const lines = port.lines({ id: `${prefix}:lines`, ...hidden });
  let drawnKey = null;

  return {
    /**
     * Replace the drawn shell when the snapshot's shape, the antenna or the
     * display scale changed.
     * @param {object} snapshot
     * @param {{verticalScale?: number}} [options]
     * @returns {boolean} Whether anything was redrawn.
     */
    draw(snapshot, { verticalScale = 1 } = {}) {
      const { shapeVersion, antenna } = snapshot;
      const key = `${shapeVersion}|${antenna?.lat},${antenna?.lon}|${verticalScale}`;
      if (key === drawnKey) return false;
      drawnKey = key;
      const items = horizonItems(snapshot, { verticalScale });
      walls.set(items.walls);
      lines.set(items.lines);
      return true;
    },

    setVisible(visible) {
      walls.show = Boolean(visible);
      lines.show = Boolean(visible);
    },

    destroy() {
      walls.dispose();
      lines.dispose();
    },
  };
}
