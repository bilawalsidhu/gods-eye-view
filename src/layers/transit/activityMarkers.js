import { fromDegrees } from '../../geo/ellipsoid.js';
import { liftedForHorizon } from '../../geo/horizon.js';
import { cameraOf } from '../../render/rendererOf.js';
import { groundAtViewCentre } from '../../render/viewCentre.js';
import { VIEW_BAND_BOUNDS_M } from '../../data/viewBands.js';
import { WORLD_OVERLAY_STYLE } from '../../overlays/worldOverlayTokens.js';
import {
  insideAperture,
  TUBE_ANCHOR_CULL_RADIUS,
  warpScenePixel,
} from '../../styles/sensorWarp.js';
import {
  ACTIVITY_EXIT_HEIGHT_M,
  activityLevel,
  groupTransitActivity,
} from '../../data/transitActivity.js';
import { TRANSIT_MODE_COLORS } from './policy.js';

let instance = 0;
const ink = '#071c1c';
const mint = TRANSIT_MODE_COLORS.bus;
// Only the leading count can move aside. Try a short leader first, then
// clear a row of labels. Wider diagonals fit between two crossing rows.
function countSlots(horizontal, vertical) {
  const slots = [
    [31, -31],
    [-31, -31],
    [31, 31],
    [-31, 31],
    [horizontal, 0],
    [-horizontal, 0],
    [0, -vertical],
    [0, vertical],
  ];
  if (horizontal >= 84 || vertical >= 84)
    slots.push([56, -56], [-56, -56], [56, 56], [-56, 56]);
  // Sort once, outside paint. When a moving contact takes a slot, prefer
  // another on the same side of the city to a jump across the map.
  const order = slots.map((_, i) => i);
  const alternatives = slots.map(([x, y], i) => {
    const distance = (j) => (slots[j][0] - x) ** 2 + (slots[j][1] - y) ** 2;
    return order
      .filter((j) => j !== i)
      .sort((a, b) => distance(a) - distance(b));
  });
  return { slots, order, alternatives };
}
// A portrait screen has room above and below a busy cluster. Landscape
// has that room to either side. Short edges keep the shorter leader.
const regularSlots = countSlots(84, 84);
const portraitSlots = countSlots(56, 84);
const landscapeSlots = countSlots(84, 56);
const compactSlots = countSlots(56, 56);

function countLayout({ cameraHeight, width, height }) {
  if (cameraHeight < ACTIVITY_EXIT_HEIGHT_M) return compactSlots;
  if (width < 600) return height < 600 ? compactSlots : portraitSlots;
  return height < 600 ? landscapeSlots : regularSlots;
}

/** Project into the host's CSS pixels, with the same lens and horizon as the globe. */
function project(
  cell,
  { viewProjectionMatrix: m, occluder, sensor, width, height },
  out,
) {
  const { x, y, z } = cell.pos;
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  if (!(w > 0) || (occluder && !occluder.isPointVisible(cell.horizon)))
    return false;
  out.x = (0.5 + (0.5 * (m[0] * x + m[4] * y + m[8] * z + m[12])) / w) * width;
  out.y = (0.5 - (0.5 * (m[1] * x + m[5] * y + m[9] * z + m[13])) / w) * height;
  if (out.x < 0 || out.y < 0 || out.x > width || out.y > height) return false;
  if (sensor?.warp) warpScenePixel(out, width, height, sensor.k1, sensor.k2);
  return (
    !sensor?.tube ||
    insideAperture(out.x, out.y, width, height, TUBE_ANCHOR_CULL_RADIUS)
  );
}

/** Small front-facing vehicle mark, with two separate lamps. */
function vehicle(ctx, x, y) {
  ctx.fillStyle = mint;
  ctx.beginPath();
  ctx.roundRect(x - 5, y - 6, 10, 11, 2);
  ctx.fill();
  ctx.fillRect(x - 4, y + 4, 2, 2);
  ctx.fillRect(x + 2, y + 4, 2, 2);
  ctx.fillStyle = ink;
  ctx.fillRect(x - 3.5, y - 4, 7, 4);
  ctx.fillRect(x - 3.5, y + 2, 1.5, 1.5);
  ctx.fillRect(x + 2, y + 2, 1.5, 1.5);
}

/**
 * A small number of counts on the shared surface. Smaller groups remain
 * points. Only geometry for the current ground grid is held. No texture per
 * count, no individual vehicle projection, and no separate animation loop.
 */
export function createActivityMarkers({
  state,
  services,
  viewer = state._viewer,
}) {
  const lane = services.overlays.registerWorldOverlayPaintLane(
    'surface-marker',
    paint,
    { id: `transit:activity:${++instance}`, target: 'surface', active: false },
  );
  let rows = [];
  let cells = [];
  let recorded = false;
  let localArea = null;
  let minimumHeight = 0;
  let compact = false;
  let level = -1;
  let opacity = 1;
  const point = {};
  const rect = {};
  const hits = [];
  let used = 0;
  let lastLayout = null;
  let lastCell = null;
  let lastSlot = -1;
  let anchorX = 0,
    anchorY = 0;

  function prepare(height, settled) {
    const next = activityLevel(height);
    const limit = compact ? 48 : 96;
    // A pan can end over another block at the same height. Reconsider
    // focus on that stop, never on each frame of the gesture.
    const crowded = localArea && next >= 17 && rows.length > limit;
    if (level === next && !(settled && crowded)) return;
    level = next;
    const focus = crowded ? (groundAtViewCentre(viewer) ?? localArea) : null;
    cells = groupTransitActivity(rows, next, limit, focus);
    for (const cell of cells) {
      cell.pos = fromDegrees(cell.lon, cell.lat, 0);
      cell.horizon = liftedForHorizon(cell.pos);
      // A group of 11 vehicles must read differently from route 11.
      cell.label = `×${cell.count}`;
    }
  }

  function fits(frame, x, y, w, h, badge = false) {
    if (x < 2 || y < 2 || x + w > frame.width - 2 || y + h > frame.height - 2)
      return false;
    for (let i = 0; i < used; i++) {
      const other = hits[i];
      if (
        x < other.x + other.w + 4 &&
        x + w + 4 > other.x &&
        y < other.y + other.h + 4 &&
        y + h + 4 > other.y
      )
        return false;
    }
    rect.x = x;
    rect.y = y;
    rect.w = w;
    rect.h = h;
    return (
      !(frame.overlapsUi ?? frame.overlapsHardUi)?.(rect) &&
      !frame.overlapsLiveContact?.(rect, badge) &&
      !(badge && frame.occupied?.collides(rect, 2))
    );
  }

  function slotFits(frame, x, y, w, slot) {
    // Even the badge's tap padding must clear the true anchor.
    if (slot[1] === 0 && w / 2 + 3 >= Math.abs(slot[0])) return false;
    const cx = x + slot[0];
    const cy = y + slot[1];
    // The farthest corner of the displaced badge must stay inside the lens.
    if (
      frame.sensor?.tube &&
      !insideAperture(
        cx + (cx < frame.width / 2 ? -w / 2 : w / 2),
        cy + (cy < frame.height / 2 ? -10 : 10),
        frame.width,
        frame.height,
        TUBE_ANCHOR_CULL_RADIUS,
      )
    )
      return false;
    return fits(frame, cx - w / 2, cy - 10, w, 20, true);
  }

  function placeLeadingCount(frame, cell, x, y, w, previous) {
    // A label hiding behind a panel must not peek out from its edge.
    rect.x = x - 3;
    rect.y = y - 3;
    rect.w = 6;
    rect.h = 6;
    if ((frame.overlapsUi ?? frame.overlapsHardUi)?.(rect)) return false;
    const layout = countLayout(frame);
    // Keep the same side on a fast pan. When the grid splits, transfer
    // only the slot preference and only within one badge height. Check
    // geometry and obstacles again on every frame.
    const { slots, order, alternatives } = layout;
    const hold =
      previous >= 0 &&
      layout === lastLayout &&
      !frame.cameraTeleported &&
      (cell === lastCell || (x - anchorX) ** 2 + (y - anchorY) ** 2 <= 20 ** 2);
    lastLayout = layout;
    lastCell = cell;
    anchorX = x;
    anchorY = y;
    // On settle go back to the anchor if it is clear. If it is still
    // occupied, keep the same tap target as long as it fits.
    const recenter = hold && frame.cameraMoveEnd;
    if (recenter && fits(frame, x - w / 2, y - 10, w, 20, true)) return true;
    if (hold && slotFits(frame, x, y, w, slots[previous])) {
      lastSlot = previous;
      return true;
    }
    if (!recenter && fits(frame, x - w / 2, y - 10, w, 20, true)) return true;
    const candidates = hold ? alternatives[previous] : order;
    for (let i = 0; i < candidates.length; i++) {
      const index = candidates[i];
      if (!slotFits(frame, x, y, w, slots[index])) continue;
      lastSlot = index;
      return true;
    }
    return false;
  }

  function paint(frame) {
    used = 0;
    const previous = lastSlot;
    lastSlot = -1;
    if (!rows.length || opacity <= 0 || !(frame.cameraHeight > 0)) return;
    const { ctx, cameraHeight } = frame;
    // A citywide centroid cannot stand in for street detail. A close
    // viewport can remain visible until a real vehicle takes its place.
    const alpha =
      opacity *
      (minimumHeight
        ? Math.min(1, (cameraHeight - minimumHeight) / minimumHeight)
        : 1);
    if (!(alpha > 0) || cameraHeight > 2_700_000) return;
    prepare(cameraHeight, frame.cameraMoveEnd);
    let labels = frame.width < 600 || compact ? 4 : 8;
    // Recorded city views retain counts in place of the live fleet. A
    // short leader there keeps the centre readable near a busy harbour.
    let leading =
      cameraHeight >= ACTIVITY_EXIT_HEIGHT_M ||
      (recorded && cameraHeight >= VIEW_BAND_BOUNDS_M[5]);
    ctx.save();
    try {
      ctx.font = WORLD_OVERLAY_STYLE.fontTitle;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      for (const cell of cells) {
        if (!project(cell, frame, point)) continue;
        const x = Math.round(point.x),
          y = Math.round(point.y);
        const w = 25 + 8 * cell.label.length;
        const labelled =
          labels > 0 &&
          cell.count >= 4 &&
          (leading
            ? placeLeadingCount(frame, cell, x, y, w, previous)
            : fits(frame, x - w / 2, y - 10, w, 20, true));
        leading = false;
        const r = cell.count > 1 ? 4 : 2.8;
        if (!labelled && !fits(frame, x - r, y - r, 2 * r, 2 * r)) continue;
        ctx.globalAlpha = alpha;
        if (labelled) {
          labels--;
          const cy = rect.y + 10;
          const cx = rect.x + w / 2;
          if (cy !== y || cx !== x) {
            // This surface paints below live contacts. The line and the
            // true anchor are deliberately absent from the pick list.
            ctx.globalAlpha = alpha * 0.6;
            ctx.beginPath();
            ctx.moveTo(x, y);
            // A vertical or 45° leader meets the badge's horizontal edge.
            const inset = cy === y ? w / 2 : 10;
            ctx.lineTo(
              cx - Math.sign(cx - x) * inset,
              cy - Math.sign(cy - y) * inset,
            );
            ctx.lineWidth = 1;
            ctx.strokeStyle = mint;
            ctx.stroke();
            ctx.globalAlpha = alpha;
            ctx.beginPath();
            ctx.arc(x, y, 2.5, 0, 2 * Math.PI);
            ctx.fillStyle = mint;
            ctx.fill();
          }
          ctx.beginPath();
          ctx.roundRect(rect.x, rect.y, w, 20, 7);
          ctx.fillStyle = 'rgba(5, 23, 25, 0.94)';
          ctx.fill();
          ctx.lineWidth = 1.25;
          ctx.strokeStyle = mint;
          if (recorded) ctx.setLineDash([3, 2]);
          ctx.stroke();
          if (recorded) ctx.setLineDash([]);
          vehicle(ctx, rect.x + 10, cy);
          ctx.fillStyle = '#f0fff8';
          ctx.fillText(cell.label, rect.x + 19, cy + 0.5);
        } else {
          ctx.beginPath();
          ctx.arc(x, y, r, 0, 2 * Math.PI);
          ctx.fillStyle = recorded ? ink : mint;
          ctx.fill();
          ctx.strokeStyle = recorded ? mint : 'rgba(4, 22, 20, 0.86)';
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
        const hit = (hits[used++] ??= {});
        Object.assign(hit, rect);
        hit.cell = cell;
      }
    } finally {
      ctx.restore();
    }
  }

  return {
    show(next, history, tier, area) {
      compact =
        (state._volumeCap?.compact ?? Boolean(state._volumeCap)) ||
        tier === 'low';
      if (recorded !== history || !next.length) lastSlot = -1;
      lastCell = null;
      recorded = history;
      const radiusNm = area?.radiusNm;
      localArea = !history && radiusNm <= 2 ? area : null;
      minimumHeight =
        history || radiusNm <= 6 ? 0 : radiusNm <= 15 ? 1_500 : 15_000;
      rows = next;
      used = 0;
      level = -1;
      if (!rows.length) {
        cells = [];
        hits.length = 0;
      }
      lane.setActive(rows.length > 0);
      lane.requestPaint();
    },
    opacity(value) {
      if (opacity === value) return;
      opacity = value;
      if (rows.length) lane.requestPaint();
    },
    click({ x, y }) {
      for (let i = 0; i < used; i++) {
        const hit = hits[i];
        if (
          x < hit.x - 3 ||
          x > hit.x + hit.w + 3 ||
          y < hit.y - 3 ||
          y > hit.y + hit.h + 3
        )
          continue;
        const camera = cameraOf(viewer);
        const height = Math.min(
          40_000,
          Math.max(1_500, camera.pose().height / 4),
        );
        const { lat, lon } = hit.cell;
        const fly = () =>
          camera.flyTo(
            { lat, lon, height },
            { orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 } },
          );
        if (state._runNavigation) state._runNavigation(fly);
        else fly();
        return true;
      }
      return false;
    },
    dispose() {
      lane.unregister();
    },
  };
}
