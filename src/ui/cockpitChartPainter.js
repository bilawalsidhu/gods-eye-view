/**
 * Paint the bridge radar's chart onto the canvas under the scope: land and
 * water where their tiles have loaded, with the coastline, then sea marks
 * and cables while their layers are on, all inside the range circle. The
 * radar's rings, sweep and echoes are drawn over it by the view, so the
 * chart stays faint.
 *
 * The chart is drawn north up into a canvas of its own, a margin wider
 * than the scope, only when what it shows changes (a tile lands, the range,
 * a layer, the size) or the ship nears the margin; a turn or a move only
 * draws that canvas again, turned and shifted.
 */

import { hypot2 } from '../geo/vector.js';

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

/**
 * The north-up chart reaches this share of the scope beyond it on each
 * side, so the ship can move that far before it is drawn again.
 */
export const CHART_MARGIN = 0.25;

/**
 * A tile's placement in device pixels: tile fractions (u, v) land at
 * (e + u·a + v·c, f + u·b + v·d).
 */
function tileMatrix(place, size, offset) {
  return {
    a: place.ux * size,
    b: place.uy * size,
    c: place.vx * size,
    d: place.vy * size,
    e: place.x * size + offset,
    f: place.y * size + offset,
  };
}

/** Trace a tile's square, grown by `pad` tile fractions each way. */
function traceTile(ctx, m, pad) {
  const lo = -pad;
  const hi = 1 + pad;
  ctx.moveTo(m.e + lo * m.a + lo * m.c, m.f + lo * m.b + lo * m.d);
  ctx.lineTo(m.e + hi * m.a + lo * m.c, m.f + hi * m.b + lo * m.d);
  ctx.lineTo(m.e + hi * m.a + hi * m.c, m.f + hi * m.b + hi * m.d);
  ctx.lineTo(m.e + lo * m.a + hi * m.c, m.f + lo * m.b + hi * m.d);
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
 * not coastline: it is filled but never stroked. The fill is nonzero: the
 * rings keep the format's winding, so holes stay land and water polygons
 * that overlap (a dock inside a harbour basin) stay water.
 */
function paintWaterTile(ctx, rings, m, pad, pixelRatio) {
  ctx.save();
  ctx.beginPath();
  traceTile(ctx, m, pad);
  ctx.clip();
  ctx.beginPath();
  for (const ring of rings) {
    for (let i = 0; i + 1 < ring.length; i += 2) {
      const u = ring[i];
      const v = ring[i + 1];
      const x = m.e + u * m.a + v * m.c;
      const y = m.f + u * m.b + v * m.d;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }
  ctx.fillStyle = CHART_COLOURS.water;
  ctx.fill('nonzero');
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
      if (!open)
        ctx.moveTo(m.e + u0 * m.a + v0 * m.c, m.f + u0 * m.b + v0 * m.d);
      ctx.lineTo(m.e + u1 * m.a + v1 * m.c, m.f + u1 * m.b + v1 * m.d);
      open = true;
    }
  }
  ctx.lineWidth = pixelRatio;
  ctx.strokeStyle = CHART_COLOURS.coast;
  ctx.stroke();
  ctx.restore();
}

/**
 * Draw the chart's layers for a projection, with no circle: the scope's
 * square, `size` device pixels across, sits `offset` pixels in from the
 * canvas's top left. Land and water go only under tiles whose water has
 * loaded, and none while the water source is down (`show.water` false): a
 * tile still loading, or failed, leaves the scope's own background,
 * neither land nor water.
 * @param {CanvasRenderingContext2D} ctx
 * @param {{size: number, offset?: number, pixelRatio?: number,
 *   project: ReturnType<import('../cockpitChart.js').chartProjector>,
 *   tiles: {water: Function, seamark: Function}|null,
 *   tileList: {water: Array<{z: number, x: number, y: number}>,
 *   seaMarks: Array<{z: number, x: number, y: number}>}|null,
 *   cables: Array<Array<{lat: number, lon: number}>>|null,
 *   show: {water?: boolean, seaMarks: boolean, cables: boolean}}} chart
 */
export function paintChartLayers(
  ctx,
  { size, offset = 0, pixelRatio = 1, project, tiles, tileList, cables, show },
) {
  ctx.setLineDash([]);
  if (show.water !== false) {
    const loaded = [];
    for (const { z, x, y } of tileList?.water ?? []) {
      const rings = tiles?.water(z, x, y);
      if (!rings) continue;
      const m = tileMatrix(project.tile(z, x, y), size, offset);
      const tilePx = hypot2(m.a, m.b);
      if (tilePx > 0) loaded.push({ rings, m, pad: 1 / tilePx });
    }
    if (loaded.length) {
      ctx.beginPath();
      for (const { m, pad } of loaded) traceTile(ctx, m, pad);
      ctx.fillStyle = CHART_COLOURS.land;
      ctx.fill('nonzero');
    }
    for (const { rings, m, pad } of loaded)
      if (rings.length) paintWaterTile(ctx, rings, m, pad, pixelRatio);
  }
  if (show.seaMarks) {
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = SEA_MARK_ALPHA;
    for (const { z, x, y } of tileList?.seaMarks ?? []) {
      const image = tiles?.seamark(z, x, y);
      if (!image) continue;
      const m = tileMatrix(project.tile(z, x, y), size, offset);
      ctx.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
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
        const x = point.x * size + offset;
        const y = point.y * size + offset;
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
    }
    ctx.setLineDash(CABLE_DASH.map((length) => length * pixelRatio));
    ctx.lineWidth = 1.25 * pixelRatio;
    ctx.strokeStyle = CHART_COLOURS.cable;
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

/** A canvas for the north-up chart: offscreen where the browser has one. */
function defaultCanvas(width, height) {
  if (typeof OffscreenCanvas === 'function')
    return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/** What the north-up chart shows, apart from where the ship is. */
function contentKey(chart, size, pixelRatio) {
  const list = (tiles) =>
    (tiles ?? []).map(({ z, x, y }) => `${z}/${x}/${y}`).join(',');
  return [
    size,
    pixelRatio,
    chart.view?.rangeNm,
    chart.tilesVersion,
    chart.show.water !== false,
    chart.show.seaMarks,
    chart.show.cables,
    list(chart.tileList?.water),
    list(chart.tileList?.seaMarks),
  ].join('|');
}

/**
 * A chart painter for one canvas. Each call paints the chart for the ship's
 * position and heading; the north-up chart is drawn again only when its
 * content, the cables or the size changed, or the ship has moved more than
 * CHART_MARGIN of the scope from where it was drawn.
 * @param {{createCanvas?: (width: number, height: number) => object}} [options]
 * @returns {((ctx: CanvasRenderingContext2D, frame: {size: number,
 *   pixelRatio?: number, chart: object|null}) => void) & {clear: () => void}}
 *   `chart` is the controller's presentation (src/ui/cockpitRadarChart.js):
 *   `view` (latitude, longitude, headingDeg, rangeNm), `project` (north up,
 *   centred on the ship), `tiles`, `tileList`, `tilesVersion`, `cables` and
 *   `show`. `size` is the canvas's side in device pixels; at 0 (the radar
 *   on a briefing page not shown) nothing is done.
 */
export function createChartPainter({ createCanvas = defaultCanvas } = {}) {
  let base = null;

  function drawBase(chart, size, pixelRatio, key) {
    const side = Math.ceil(size * (1 + 2 * CHART_MARGIN));
    if (!base || base.side !== side) {
      const canvas = base?.canvas ?? createCanvas(side, side);
      canvas.width = side;
      canvas.height = side;
      base = { canvas, ctx: canvas.getContext('2d'), side };
    }
    const { ctx } = base;
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, side, side);
    paintChartLayers(ctx, {
      size,
      offset: (side - size) / 2,
      pixelRatio,
      project: chart.project,
      tiles: chart.tiles,
      tileList: chart.tileList,
      cables: chart.cables,
      show: chart.show,
    });
    base.key = key;
    base.cables = chart.cables;
    base.project = chart.project;
  }

  function paint(ctx, { size, pixelRatio = 1, chart }) {
    if (!(size > 0)) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, size, size);
    if (!chart?.show?.chart || !chart.project) {
      // Chart off or bridge closed: its north-up canvas is not kept.
      paint.clear();
      return;
    }
    const key = contentKey(chart, size, pixelRatio);
    // Where the ship is now on the chart as drawn (0.5 at its centre).
    let ship = base?.project?.(chart.view.latitude, chart.view.longitude);
    if (
      !base?.ctx ||
      base.key !== key ||
      base.cables !== chart.cables ||
      !ship ||
      Math.abs(ship.x - 0.5) > CHART_MARGIN ||
      Math.abs(ship.y - 0.5) > CHART_MARGIN
    ) {
      drawBase(chart, size, pixelRatio, key);
      ship = { x: 0.5, y: 0.5 };
    }
    if (!base?.ctx) return;
    const half = size / 2;
    const heading = ((Number(chart.view.headingDeg) || 0) * Math.PI) / 180;
    const cos = Math.cos(heading);
    const sin = Math.sin(heading);
    // The ship on the north-up canvas, in its pixels.
    const sx = (base.side - size) / 2 + ship.x * size;
    const sy = (base.side - size) / 2 + ship.y * size;
    ctx.save();
    ctx.beginPath();
    ctx.arc(half, half, half, 0, 2 * Math.PI);
    ctx.clip();
    // Heading up: turned by the heading about the ship, the ship at the centre.
    ctx.setTransform(
      cos,
      -sin,
      sin,
      cos,
      half - (cos * sx + sin * sy),
      half - (cos * sy - sin * sx),
    );
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(base.canvas, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.restore();
  }

  /** Drop the north-up canvas (the chart is off, or the radar's view gone). */
  paint.clear = () => {
    if (base?.canvas) {
      base.canvas.width = 0;
      base.canvas.height = 0;
    }
    base = null;
  };
  return paint;
}
