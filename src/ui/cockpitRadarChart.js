/**
 * The bridge radar's chart and contact names, for the Cockpit controller:
 * what the chart canvas paints (repainted only when it would look
 * different), which contacts are named and which sources are credited.
 * The tile cache is made on the first bridge and emptied when it closes.
 */
import {
  chartProjector,
  clipCables,
  declutterLabels,
} from '../cockpitChart.js';
import { METRES_PER_NM } from '../cockpitRadar.js';
import { greatCircleMeters } from '../geoDistance.js';
import { createChartTiles } from './cockpitChartTiles.js';

/**
 * The scope's largest side in CSS pixels; the repaint rule counts these,
 * and names are placed for it while the scope cannot be measured.
 */
const SCOPE_PX = 240;
/**
 * A name label's measure in CSS pixels: 8px monospace capitals (0.6em
 * advance and 0.04em spacing, rounded up), 11px lines, set 5px off the
 * echo's centre (cockpitRadar.css). Each box has 2px to spare at both
 * ends, so two names never touch.
 */
const LABEL_CHAR_PX = 5.2;
const LABEL_PAD_PX = 2;
const LABEL_HEIGHT_PX = 11;
const LABEL_GAP_PX = 5 - LABEL_PAD_PX;
/** Labels keep this far inside the scope's round edge, in CSS pixels. */
const LABEL_EDGE_PX = 2;
/** At most this many contacts are named. */
const MAX_NAMES = 8;
/** Cables are clipped afresh once the ship has moved this share of the range. */
const CABLE_RECLIP = 0.25;

/** Whether the ship moved a scope pixel, turned a degree or changed range. */
function viewChanged(last, next) {
  if (last.rangeNm !== next.rangeNm) return true;
  const turned = Math.abs(
    ((((next.headingDeg - last.headingDeg) % 360) + 540) % 360) - 180,
  );
  if (turned >= 1) return true;
  const movedM = greatCircleMeters(
    { lat: last.latitude, lon: last.longitude },
    { lat: next.latitude, lon: next.longitude },
  );
  return (movedM / (2 * next.rangeNm * METRES_PER_NM)) * SCOPE_PX >= 1;
}

/** The cable stretches near the ship, clipped again only when needed. */
function nearbyCables(source, view) {
  if (!source) {
    this.radarChartCables = null;
    return [];
  }
  const last = this.radarChartCables;
  if (
    last?.source === source &&
    last.rangeNm === view.rangeNm &&
    greatCircleMeters(
      { lat: last.latitude, lon: last.longitude },
      { lat: view.latitude, lon: view.longitude },
    ) <
      CABLE_RECLIP * view.rangeNm * METRES_PER_NM
  )
    return last.parts;
  const parts = clipCables(source, view);
  this.radarChartCables = { source, ...view, parts };
  return parts;
}

/** The chart's tile cache, made once there are fetchers to fill it. */
function chartTileCache() {
  const sources = this.services.chartSources;
  if (!this.radarChartTiles && typeof sources?.fetchWater === 'function')
    this.radarChartTiles = createChartTiles({
      fetchWater: sources.fetchWater,
      loadSeamark: sources.loadSeamark,
      // Painted on the next bridge tick, not at once.
      onChange: () => {
        this.radarChartTilesVersion += 1;
      },
    });
  return this.radarChartTiles;
}

/**
 * Present the chart under the radar for this tick. The chart presentation
 * is the last one, unchanged, unless position, heading, range, a loaded
 * tile, a layer or a switch changed: the view repaints only on a new one.
 * @param {{latitude: number, longitude: number, headingDeg: number,
 *   rangeNm: number}} view Own ship and the radar's heading and range.
 * @returns {{chart: object, credit: string[]}} `chart` is what the view
 *   paints (see cockpitChartPainter.js); `credit` names the sources drawn.
 */
export function presentRadarChart(view) {
  const chartOn = this.radarChartOn;
  const placed =
    Number.isFinite(view.latitude) && Number.isFinite(view.longitude);
  const layers = (chartOn && this.services.chartLayers?.()) || {};
  const seaMarks = layers.seaMarks === true;
  const cableSource = layers.cables ?? null;
  const credit = chartOn
    ? ['OpenStreetMap', 'OpenFreeMap', ...(seaMarks ? ['OpenSeaMap'] : [])]
    : [];
  const tiles = chartOn && placed ? chartTileCache.call(this) : null;
  // Asked on every tick: the ship moves into new tiles.
  const tileList = tiles?.want({ ...view, seaMarks }) ?? null;
  const waterDown = tileList?.waterDown === true;
  if (tiles) this.radarChartInUse = true;
  const last = this.radarChartMemo;
  if (
    last &&
    last.chartOn === chartOn &&
    (!chartOn ||
      (last.placed === placed &&
        last.seaMarks === seaMarks &&
        last.waterDown === waterDown &&
        last.cableSource === cableSource &&
        last.tilesVersion === this.radarChartTilesVersion &&
        !(placed && viewChanged(last.view, view))))
  )
    return { chart: last.chart, credit };
  const cables =
    chartOn && placed ? nearbyCables.call(this, cableSource, view) : [];
  const chart = {
    view: { ...view },
    // North-up scope fractions of a point, round the ship; the painter
    // turns the chart to the heading. Null while nothing is drawn.
    project:
      chartOn && placed ? chartProjector({ ...view, headingDeg: 0 }) : null,
    tiles,
    tileList,
    tilesVersion: this.radarChartTilesVersion,
    cables,
    show: {
      chart: chartOn && placed,
      // No land or water while the water source is down: the plain radar.
      water: !waterDown,
      seaMarks,
      cables: cableSource !== null,
    },
  };
  this.radarChartMemo = {
    chart,
    chartOn,
    placed,
    seaMarks,
    waterDown,
    cableSource,
    tilesVersion: this.radarChartTilesVersion,
    view: chart.view,
  };
  return { chart, credit };
}

/** The scope's side in CSS pixels as laid out, or SCOPE_PX unmeasured. */
function scopePx() {
  const width =
    typeof document === 'undefined'
      ? 0
      : document.querySelector?.('#cockpit-radar .cockpit-radar-scope')
          ?.clientWidth;
  return width > 0 ? width : SCOPE_PX;
}

/**
 * The contacts to name: off unless NAMES is on; then the nearest that fit,
 * at most eight, no label over another and none past the scope's round
 * edge, each to the right of its echo or else to the left.
 * @param {Array<{id: string, name: string, x: number, y: number,
 *   distanceNm: number}>} contacts The radar's contacts, nearest first.
 * @returns {Array<{id: string, side: 'right'|'left'}>}
 */
export function radarNames(contacts) {
  if (!this.radarNamesOn || !Array.isArray(contacts)) return [];
  const radiusPx = scopePx() / 2;
  const inPixels = contacts.map((contact) => ({
    ...contact,
    x: contact.x * radiusPx,
    y: -contact.y * radiusPx,
  }));
  return declutterLabels(inPixels, {
    max: MAX_NAMES,
    width: (contact) =>
      String(contact.name).length * LABEL_CHAR_PX + 2 * LABEL_PAD_PX,
    height: LABEL_HEIGHT_PX,
    gap: LABEL_GAP_PX,
    radius: radiusPx - LABEL_EDGE_PX,
  }).map((contact) => ({ id: contact.id, side: contact.side }));
}

/** Empty the chart's tiles once the radar is gone: the bridge closed. */
export function endRadarChart() {
  this.radarChartMemo = null;
  this.radarChartCables = null;
  if (!this.radarChartInUse) return;
  this.radarChartInUse = false;
  this.radarChartTiles?.clear();
  this.services.chartSources?.clear?.();
}
