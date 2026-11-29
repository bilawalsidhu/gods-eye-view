/**
 * Paint the bridge radar's chart onto the canvas under the scope: land,
 * then water with its coastline, then sea marks and cables while their
 * layers are on, all inside the range circle. The radar's rings, sweep and
 * echoes are drawn over it by the view, so the chart stays faint.
 */

/** Chart colours; the canvas as a whole is drawn at the stylesheet's opacity. */
export const CHART_COLOURS = Object.freeze({
  land: '#1d2622',
  water: '#0f3442',
  coast: 'rgba(63, 182, 207, 0.75)',
  cable: '#ff9f43',
});

/**
 * Sea-mark tiles are drawn this opaque: OpenSeaMap fills traffic separation
 * zones in solid magenta, which would outshine the echoes.
 */
const SEA_MARK_ALPHA = 0.5;

/** The cables' dash, in CSS pixels. */
const CABLE_DASH = Object.freeze([5, 3]);

/** Trace a tile's square, grown by `pad` tile fractions each way. */
function traceTile(ctx, place, size, pad) {
  const corner = (u, v) => [
    (place.x + u * place.ux + v * place.vx) * size,
    (place.y + u * place.uy + v * place.vy) * size,
  ];
  ctx.beginPath();
  ctx.moveTo(...corner(-pad, -pad));
  ctx.lineTo(...corner(1 + pad, -pad));
  ctx.lineTo(...corner(1 + pad, 1 + pad));
  ctx.lineTo(...corner(-pad, 1 + pad));
  ctx.closePath();
}

/** Whether a ring edge lies wholly beyond one side of the tile: a cut. */
const offTile = (u0, v0, u1, v1) =>
  (u0 <= 0 && u1 <= 0) ||
  (u0 >= 1 && u1 >= 1) ||
  (v0 <= 0 && v1 <= 0) ||
  (v0 >= 1 && v1 >= 1);

/**
 * One tile's water. Its rings reach into the tile's buffer and are cut
 * there, so each tile is clipped to its own square (grown by a pixel so
 * seams do not show), and an edge that lies wholly off the tile is a cut,
 * not coastline: it is filled but never stroked.
 */
function paintWaterTile(ctx, rings, place, size, pixelRatio) {
  const tilePx = Math.hypot(place.ux, place.uy) * size;
  if (!(tilePx > 0)) return;
  const at = (u, v) => [
    (place.x + u * place.ux + v * place.vx) * size,
    (place.y + u * place.uy + v * place.vy) * size,
  ];
  ctx.save();
  traceTile(ctx, place, size, 1 / tilePx);
  ctx.clip();
  ctx.beginPath();
  for (const ring of rings) {
    for (let i = 0; i + 1 < ring.length; i += 2) {
      const [x, y] = at(ring[i], ring[i + 1]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }
  ctx.fillStyle = CHART_COLOURS.water;
  ctx.fill('evenodd');
  ctx.beginPath();
  for (const ring of rings) {
    const count = ring.length >> 1;
    let open = false;
    for (let i = 0; i < count; i++) {
      const j = (i + 1) % count;
      const u0 = ring[2 * i];
      const v0 = ring[2 * i + 1];
      const u1 = ring[2 * j];
      const v1 = ring[2 * j + 1];
      if (offTile(u0, v0, u1, v1)) {
        open = false;
        continue;
      }
      if (!open) ctx.moveTo(...at(u0, v0));
      ctx.lineTo(...at(u1, v1));
      open = true;
    }
  }
  ctx.lineWidth = pixelRatio;
  ctx.strokeStyle = CHART_COLOURS.coast;
  ctx.stroke();
  ctx.restore();
}

/**
 * Paint the chart, or clear it when `show.chart` is off.
 * @param {CanvasRenderingContext2D} ctx
 * @param {{size: number, pixelRatio?: number,
 *   project: ReturnType<import('../cockpitChart.js').chartProjector>|null,
 *   tiles: {water: Function, seamark: Function}|null,
 *   tileList: {water: Array<{z: number, x: number, y: number}>,
 *   seaMarks: Array<{z: number, x: number, y: number}>}|null,
 *   cables: Array<Array<{lat: number, lon: number}>>|null,
 *   show: {chart: boolean, seaMarks: boolean, cables: boolean}}} chart
 *   `size` is the canvas's side in device pixels.
 */
export function paintChart(
  ctx,
  { size, pixelRatio = 1, project, tiles, tileList, cables, show },
) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, size, size);
  if (!show?.chart || !project) return;
  const half = size / 2;
  ctx.save();
  ctx.beginPath();
  ctx.arc(half, half, half, 0, 2 * Math.PI);
  ctx.clip();
  ctx.setLineDash([]);
  // Land everywhere water has not loaded (or failed).
  ctx.fillStyle = CHART_COLOURS.land;
  ctx.fillRect(0, 0, size, size);
  for (const { z, x, y } of tileList?.water ?? []) {
    const rings = tiles?.water(z, x, y);
    if (rings?.length)
      paintWaterTile(ctx, rings, project.tile(z, x, y), size, pixelRatio);
  }
  if (show.seaMarks) {
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = SEA_MARK_ALPHA;
    for (const { z, x, y } of tileList?.seaMarks ?? []) {
      const image = tiles?.seamark(z, x, y);
      if (!image) continue;
      const place = project.tile(z, x, y);
      ctx.setTransform(
        place.ux * size,
        place.uy * size,
        place.vx * size,
        place.vy * size,
        place.x * size,
        place.y * size,
      );
      ctx.drawImage(image, 0, 0, 1, 1);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
  }
  if (show.cables && cables?.length) {
    ctx.beginPath();
    for (const part of cables) {
      part.forEach(({ lat, lon }, index) => {
        const point = project(lat, lon);
        if (index === 0) ctx.moveTo(point.x * size, point.y * size);
        else ctx.lineTo(point.x * size, point.y * size);
      });
    }
    ctx.setLineDash(CABLE_DASH.map((length) => length * pixelRatio));
    ctx.lineWidth = 1.25 * pixelRatio;
    ctx.strokeStyle = CHART_COLOURS.cable;
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
}
