/**
 * The ridden satellite's Swath and Reach, drawn on the ground in the
 * orbital view along its ground track, from SWATH_WINDOW_MS behind it to as
 * far ahead: the Swath (what its sensor sees in its standard mode) a
 * translucent strip with solid edges, the Reach (where it can point) a
 * fainter band with dashed edges, in one hue. Where the sensor needs
 * daylight, the parts on the night side draw at a third of their opacity.
 * The bands come from `src/cockpitSwath.js`; this module builds them into
 * the renderer's draw sets. Bound to the Cockpit controller like the
 * orbital view itself.
 */
import {
  bandEdges,
  bandPolygons,
  sunAboveHorizon,
  swathBands,
  terminatorOffsetKm,
  trackBreaks,
} from '../cockpitSwath.js';
import { sunPositionFixed } from '../geo/celestial.js';
import { fromDegrees } from '../geo/ellipsoid.js';
import { standardSwathKm } from '../layers/satellites/sensors.js';
import { findDraw } from '../render/rendererOf.js';

/**
 * How far behind and ahead of the satellite the marks are drawn, ms. A low
 * orbit covers about 3,300 km of ground in 8 minutes, as far as a view
 * tilted 45° along the track sees toward the Earth's limb.
 */
export const SWATH_WINDOW_MS = 480_000;

/** Ground-track points along it, ms apart: about 40 km in a low orbit. */
export const SWATH_STEP_MS = 6_000;

/**
 * Rebuilt around the satellite every this much of its time, long before
 * either end comes into view. A clock jump of more than half the window is
 * always past it, so it rebuilds at once.
 */
export const SWATH_REDRAW_MS = 30_000;

/**
 * At most one rebuild in this much wall time while the marks drawn still
 * cover the satellite, however fast its clock runs.
 */
export const SWATH_MIN_REBUILD_MS = 500;

/**
 * The fastest the satellite's clock may run against wall time with the
 * marks drawn: at most half the window in SWATH_MIN_REBUILD_MS, so they
 * always reach well ahead of it and are rebuilt before it leaves them
 * (480× real time). Faster, they are hidden.
 */
export const SWATH_MAX_RATE = SWATH_WINDOW_MS / 2 / SWATH_MIN_REBUILD_MS;

/** The marks' colour, #00dcff, as renderer `[r, g, b]`. */
const RGB = Object.freeze([0, 220 / 255, 1]);
const color = (alpha) => [...RGB, alpha];
const EDGE_WIDTH_PX = 2;
/** Opacity on the night side, for a sensor that needs daylight. */
const NIGHT_FACTOR = 1 / 3;

/** A band part's key over steps where it has no width: not drawn. */
const NO_WIDTH = Symbol('no width');

/** Warned once a session at most: a failed build retries every interval. */
let buildFailureWarned = false;

/** Each mark's draw sets and look. */
const MARKS = Object.freeze({
  swath: Object.freeze({
    fillSet: 'cockpit-swath-fill',
    edgeSet: 'cockpit-swath-edge',
    fillAlpha: 0.16,
    edgeAlpha: 0.85,
    edgeStyle: (edge) => ({ kind: 'solid', color: edge }),
  }),
  reach: Object.freeze({
    fillSet: 'cockpit-reach-fill',
    edgeSet: 'cockpit-reach-edge',
    fillAlpha: 0.05,
    edgeAlpha: 0.5,
    edgeStyle: (edge) => ({ kind: 'dash', color: edge, length: 16 }),
  }),
});

/**
 * What the marks are drawn for, or null when none are: a satellite with a
 * sensor, a ground track and its own time.
 */
function swathKey(info) {
  if (!info?.sensor) return null;
  if (![info.atMs, info.altitudeM, info.groundTrackDeg].every(Number.isFinite))
    return null;
  return `${info.noradId}:${info.sensor.id ?? info.sensor.label ?? ''}`;
}

/** Start an orbital session with nothing drawn. */
export function startOrbitalSwath() {
  if (this.orbital) this.orbital.swath = null;
}

/**
 * Keep the marks drawn for the ridden satellite; called every frame, it
 * builds only every SWATH_REDRAW_MS of the satellite's time (one build at a
 * time: a build is done within the call), and while the marks drawn still
 * cover the satellite no sooner than SWATH_MIN_REBUILD_MS of wall time
 * after the last. A paused clock builds nothing more. A new subject or
 * sensor is built for at once, what was drawn for the old one cleared
 * first; marks the satellite has left (the clock jumped) go at once,
 * whether or not the next build succeeds. While the clock runs faster than
 * SWATH_MAX_RATE times wall time (more than SWATH_REDRAW_MS a frame without
 * wall time), two frames in a row (one alone is a jump), the marks are
 * hidden and nothing is built; the first slower frame builds them again.
 * A build replaces each draw set's items in one `set`; the renderer keeps
 * drawing the old ones until the new ones are ready.
 * @param {object} info The orbital subject this frame.
 * @param {number} [nowMs] The frame's wall time, ms; without it, no floor.
 */
export function tickOrbitalSwath(info, nowMs) {
  const state = this.orbital;
  if (!state) return;
  const key = swathKey(info);
  let swath = state.swath;
  if (swath && swath.key !== key) {
    clearMarks(swath);
    Object.assign(swath, freshMarks(key));
  }
  if (key === null) return;
  swath ??= state.swath = { sets: null, ...freshMarks(key) };
  const { atMs } = info;
  const frameMs = swath.lastAtMs === null ? 0 : Math.abs(atMs - swath.lastAtMs);
  // With wall time, fast is faster than SWATH_MAX_RATE, whatever the frame
  // rate; without it, more than SWATH_REDRAW_MS a frame.
  const wallMs =
    Number.isFinite(nowMs) && Number.isFinite(swath.lastWallMs)
      ? nowMs - swath.lastWallMs
      : null;
  const fast =
    wallMs === null
      ? frameMs > SWATH_REDRAW_MS
      : frameMs > Math.max(wallMs, 0) * SWATH_MAX_RATE;
  swath.lastAtMs = atMs;
  swath.lastWallMs = Number.isFinite(nowMs) ? nowMs : null;
  swath.fastFrames = fast ? swath.fastFrames + 1 : 0;
  if (swath.fastFrames >= 2) {
    // Fast playback: marks rebuilt this rarely would only lag behind.
    clearMarks(swath);
    Object.assign(swath, { builtAtMs: null, triedAtMs: null });
    return;
  }
  if (
    swath.builtAtMs !== null &&
    Math.abs(atMs - swath.builtAtMs) >= SWATH_WINDOW_MS
  ) {
    clearMarks(swath);
    swath.builtAtMs = null;
  }
  // Tried once per redraw interval, whatever the outcome.
  if (
    swath.triedAtMs !== null &&
    Math.abs(atMs - swath.triedAtMs) < SWATH_REDRAW_MS
  )
    return;
  if (
    swath.builtAtMs !== null &&
    Number.isFinite(nowMs) &&
    Number.isFinite(swath.builtWallMs) &&
    nowMs - swath.builtWallMs < SWATH_MIN_REBUILD_MS
  )
    return;
  swath.triedAtMs = atMs;
  try {
    if (buildMarks.call(this, swath, info)) swath.builtWallMs = nowMs ?? null;
  } catch (error) {
    clearMarks(swath);
    swath.builtAtMs = null;
    if (!buildFailureWarned) {
      buildFailureWarned = true;
      console.warn('[Cockpit] the swath marks could not be built', error);
    }
  }
}

/** The build state of marks not yet drawn for `key`. */
const freshMarks = (key) => ({
  key,
  builtAtMs: null,
  builtWallMs: null,
  triedAtMs: null,
  lastAtMs: null,
  lastWallMs: null,
  fastFrames: 0,
});

/** Remove the marks and let go of their draw sets. */
export function stopOrbitalSwath() {
  const state = this.orbital;
  const sets = state?.swath?.sets;
  if (sets) for (const set of Object.values(sets)) set.dispose();
  if (state) state.swath = null;
}

/**
 * The marks' widths for the HUD: the standard mode's swath, the Reach's
 * furthest ground distance from the track and the side or sides it lies on
 * (as seen along the track), and whether the satellite images only where it
 * is tasked.
 * @param {object} [info] The subject; the last one shown by default.
 * @returns {{swathKm: number|null, reachKm: number|null,
 *   reachSide: 'both'|'right'|'left'|null, tasked: boolean}|null} Null
 *   without a sensor.
 */
export function currentOrbitalBands(info = this.lastSubjectInfo) {
  if (!info?.sensor) return null;
  const bands = swathBands(info.sensor, info.altitudeM);
  const reachKm = bands.reach.length
    ? Math.max(
        ...bands.reach.flatMap((band) => [
          Math.abs(band.fromKm),
          Math.abs(band.toKm),
        ]),
      )
    : null;
  const right = bands.reach.some((band) => band.toKm > 0);
  const left = bands.reach.some((band) => band.fromKm < 0);
  return {
    swathKm: standardSwathKm(info.sensor),
    reachKm,
    reachSide: right && left ? 'both' : right ? 'right' : left ? 'left' : null,
    tasked: bands.tasked,
  };
}

function clearMarks(swath) {
  if (swath?.sets) for (const set of Object.values(swath.sets)) set.clear();
}

/** The draw sets, made on the first build. */
function marksSets(swath, draw) {
  if (swath.sets) return swath.sets;
  const sets = {};
  for (const mark of Object.values(MARKS)) {
    sets[mark.fillSet] = draw.shapes({ id: mark.fillSet, pickable: false });
    sets[mark.edgeSet] = draw.lines({ id: mark.edgeSet, pickable: false });
  }
  swath.sets = sets;
  return sets;
}

/** The runs of a track `count` points long, `[start, end)`, split at `breaks`. */
function runsOf(count, breaks) {
  const starts = [0, ...breaks];
  return starts.map((start, i) => [start, starts[i + 1] ?? count]);
}

const toLonLat = (point) => ({ lon: point.longitude, lat: point.latitude });

/**
 * Build the marks around the satellite's time and replace those drawn.
 * @returns {boolean} Whether marks were built.
 */
function buildMarks(swath, info) {
  const bands = swathBands(info.sensor, info.altitudeM);
  if (bands.swath.length === 0 && bands.reach.length === 0) {
    clearMarks(swath);
    swath.builtAtMs = null;
    return false;
  }
  const track = this.services?.satellitesLayer?.getCockpitGroundTrack?.({
    fromMs: info.atMs - SWATH_WINDOW_MS,
    toMs: info.atMs + SWATH_WINDOW_MS,
    stepMs: SWATH_STEP_MS,
  });
  // Nothing to build along: what is drawn stays while it covers the satellite.
  if (!Array.isArray(track) || track.length < 2) return false;
  const draw = findDraw(this.viewer);
  if (!draw) return false;
  const sets = marksSets(swath, draw);
  const breaks = trackBreaks(track, SWATH_STEP_MS);
  const runs = runsOf(track.length, breaks);
  // Whether a point is lit at track step `i`'s time: the Sun once a step.
  const suns = [];
  const sunAt = (i) => (suns[i] ??= sunPositionFixed(track[i].atMs));
  const litAt = (i, point) =>
    !bands.needsDaylight || sunAboveHorizon(point, sunAt(i));
  // Where the day/night line crosses the band at each point, so a band it
  // cuts across its width is lit on one side and dimmed on the other.
  const splitKmAt = bands.needsDaylight
    ? (i, point, bearingDeg) => terminatorOffsetKm(point, bearingDeg, sunAt(i))
    : undefined;
  for (const [name, mark] of Object.entries(MARKS)) {
    const fills = [];
    const lines = [];
    const fillColor = color(mark.fillAlpha);
    const fillNight = color(mark.fillAlpha * NIGHT_FACTOR);
    // One style object per look, so the renderer batches lines alike.
    const edgeDay = mark.edgeStyle(color(mark.edgeAlpha));
    const edgeNight = mark.edgeStyle(color(mark.edgeAlpha * NIGHT_FACTOR));
    bands[name].forEach((band, b) => {
      const edges = bandEdges(track, band, { breaks, splitKmAt });
      if (!edges) return;
      // Split across its width at the day/night line: the part from the
      // `from` edge to it and the part from it to the `to` edge. Where the
      // line is outside the band one part has no width there and is skipped.
      const parts = edges.split
        ? [
            {
              from: edges.from,
              to: edges.split,
              flat: (i) => edges.splitKm[i] === band.fromKm,
            },
            {
              from: edges.split,
              to: edges.to,
              flat: (i) => edges.splitKm[i] === band.toKm,
            },
          ]
        : [{ from: edges.from, to: edges.to, flat: () => false }];
      // One polygon per run of steps lit alike, judged at each quad's centre.
      const polygons = parts.flatMap((part, p) =>
        bandPolygons(part, {
          breaks,
          keyOf: (i, quad) =>
            part.flat(i) && part.flat(i + 1)
              ? NO_WIDTH
              : litAt(i, centreOf(quad)),
        })
          .filter(({ key }) => key !== NO_WIDTH)
          .map((polygon) => ({ ...polygon, part: p })),
      );
      for (const { ring, start, key: day, part } of polygons)
        fills.push({
          id: `${b}:${part}:${start}`,
          geometry: { kind: 'polygon', rings: [ring.map(toLonLat)] },
          fill: day ? fillColor : fillNight,
          height: 'clampGround',
          clampTo: 'both',
          lit: false,
          pickable: false,
        });
      // Each edge as one line per run of segments lit alike, in its colour.
      for (const [side, points] of [
        ['from', edges.from],
        ['to', edges.to],
      ])
        for (const [start, end] of runs)
          for (const [first, last, day] of litRuns(start, end, (j) =>
            litAt(j, midpoint(points[j], points[j + 1])),
          ))
            lines.push({
              id: `${b}:${side}:${first}`,
              positions: points
                .slice(first, last + 1)
                .map((p) => fromDegrees(p.longitude, p.latitude, 0)),
              widthPx: EDGE_WIDTH_PX,
              mode: 'draped',
              clampTo: 'both',
              style: day ? edgeDay : edgeNight,
              pickable: false,
            });
    });
    sets[mark.fillSet].set(fills);
    sets[mark.edgeSet].set(lines);
  }
  swath.builtAtMs = info.atMs;
  return true;
}

/**
 * A track run's segments (points `[start, end)`) in runs lit alike, as
 * `[first, last, lit]` point indices; `litOf(j)` for segment `j`, from point
 * `j` to `j + 1`. Nothing for a run of fewer than two points.
 */
function* litRuns(start, end, litOf) {
  if (end - start < 2) return;
  let first = start;
  let lit = litOf(start);
  for (let j = start + 1; j < end - 1; j += 1) {
    const next = litOf(j);
    if (next === lit) continue;
    yield [first, j, lit];
    first = j;
    lit = next;
  }
  yield [first, end - 1, lit];
}

/** A small quad's centre, for a day-or-night test. */
function centreOf(quad) {
  return midpoint(midpoint(quad[0], quad[2]), midpoint(quad[1], quad[3]));
}

/** Halfway between two nearby points, for a day-or-night test. */
function midpoint(a, b) {
  let lon = b.longitude;
  if (lon - a.longitude > 180) lon -= 360;
  else if (lon - a.longitude < -180) lon += 360;
  return {
    latitude: (a.latitude + b.latitude) / 2,
    longitude: (a.longitude + lon) / 2,
  };
}
