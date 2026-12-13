/**
 * The orbital view's map overlay on screen: hairline country outlines and
 * coastlines on a canvas, upright callouts for what is in view, and the land
 * ahead on the ground track (src/ui/cockpitOrbitalGeo.js works them out).
 * Bound to the Cockpit controller like the orbital view itself: started on
 * entry, ticked on the HUD's cadence, stopped on exit, which removes its
 * frame listener and everything it drew.
 *
 * It paints after each rendered frame (the frame port's `postRender`), so
 * the lines sit on the picture the camera just drew, from the renderer's own
 * projection. A station view, looking along the station rather than at the
 * ground, shows none of it.
 */
import { loadBundledJson } from '../data/bundledJson.js';
import { placePolygons, populatedPlaces } from '../data/placeBelow.js';
import { createRetryableLoader } from '../data/retryableLoad.js';
import { getLocale, t } from '../i18n/index.js';
import { overlayPixelRatio } from '../overlays/canvasPixelRatio.js';
import {
  canvasOf,
  findCamera,
  findFrame,
  findQuery,
} from '../render/rendererOf.js';
import {
  apertureCircle,
  createSensorOptics,
  readSensorOptics,
  TUBE_OVERLAY_CLIP_RADIUS,
} from '../styles/sensorWarp.js';
import { styleStagesOf } from '../styles/styleStages.js';
import {
  buildGeoPack,
  formatEta,
  geoViewOf,
  landfallAhead,
  landfallLabel,
  placeGeoLabel,
  selectGeoLabels,
  traceGeoPaths,
} from './cockpitOrbitalGeo.js';
import { hypot2 } from '../geo/vector.js';

/** The overlay's canvas and callout layer, as CockpitOrbital.vue names them. */
export const GEO_CANVAS_ID = 'cockpit-orbital-geo';
export const GEO_LABELS_ID = 'cockpit-orbital-geo-labels';

/** How often the callouts in view are chosen again, ms; placed every frame. */
export const GEO_LABEL_SELECT_MS = 300;

/** How often the land ahead is looked for, ms of wall time. */
export const LANDFALL_REFRESH_MS = 1_000;

/** A jump of the ground point this far (a timeline scrub) looks again at once, km. */
const LANDFALL_JUMP_KM = 150;

/** The outlines: a soft underglow and a gossamer core, in the HUD's cyan. */
const GLOW_STYLE = 'rgba(0, 220, 255, 0.035)';
const LINE_STYLE = 'rgba(150, 230, 255, 0.21)';

/** Clear of the nadir cross at the picture's centre, px. */
const CROSS_KEEP_OUT_PX = 28;

const REGIONS_URL = new URL(
  '../data/local_data/natural_earth/regions.json',
  import.meta.url,
);

/** Warned once a session at most. */
let failureWarned = false;

async function readGeoPack() {
  const [{ land, water }, places, regions] = await Promise.all([
    placePolygons(),
    // Cities and islands are callouts only: the outlines stand without them.
    populatedPlaces().catch(() => []),
    loadBundledJson(REGIONS_URL).then(
      (pack) => pack?.features ?? [],
      () => [],
    ),
  ]);
  return buildGeoPack({ land, water, places, regions });
}

/**
 * The overlay's pack, built once a session from the bundled Natural Earth
 * packs; a failed load is retried later (`createRetryableLoader`).
 * @returns {Promise<ReturnType<typeof buildGeoPack>>}
 */
export const loadOrbitalGeoPack = createRetryableLoader(readGeoPack);

/**
 * Start the overlay for a new orbital session: load the pack (the
 * controller's `services.orbitalGeoPack` in its place, a test seam; `false`
 * turns the overlay off) and paint after every rendered frame.
 */
export function startOrbitalGeo() {
  const state = this.orbital;
  if (!state) return;
  const source = this.services?.orbitalGeoPack;
  if (source === false) {
    state.geo = null;
    return;
  }
  const geo = {
    pack: null,
    off: null,
    canvas: null,
    labels: null,
    nodes: new Map(),
    selected: [],
    selectedAtMs: -Infinity,
    offset: { x: 0, y: 0 },
    sensor: createSensorOptics(),
    scratch: { out: new Float32Array(0) },
    landfall: null,
    landfallAt: null,
    landfallAtMs: -Infinity,
    cleared: true,
    hudKeepOutEls: null,
    hudKeepOutDirty: true,
    hudKeepOutObserver: null,
    onResize: null,
    clipPath: null,
    canvasWidth: 0,
    canvasHeight: 0,
  };
  state.geo = geo;
  const doc = globalThis.document;
  if (typeof globalThis.MutationObserver === 'function' && doc?.body) {
    geo.hudKeepOutObserver = new globalThis.MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.target === geo.labels) continue;
        geo.hudKeepOutDirty = true;
        break;
      }
    });
    geo.hudKeepOutObserver.observe(doc.body, {
      childList: true,
      subtree: true,
    });
  }
  if (typeof globalThis.addEventListener === 'function') {
    geo.onResize = () => {
      geo.hudKeepOutDirty = true;
    };
    globalThis.addEventListener('resize', geo.onResize);
  }
  const load = typeof source === 'function' ? source : loadOrbitalGeoPack;
  Promise.resolve()
    .then(load)
    .then(
      (pack) => {
        if (state.geo !== geo || !pack) return;
        geo.pack = pack;
        findFrame(this.viewer)?.requestRender?.('orbital-geo');
      },
      (error) => {
        if (!failureWarned) {
          failureWarned = true;
          console.warn(
            '[Cockpit] the orbital map overlay could not load',
            error,
          );
        }
      },
    );
  const frame = findFrame(this.viewer);
  const off = frame?.on?.('postRender', () => paintOrbitalGeo.call(this, geo));
  geo.off = typeof off === 'function' ? off : null;
}

/** End the overlay: stop painting and remove what it drew. */
export function stopOrbitalGeo() {
  const state = this.orbital;
  const geo = state?.geo;
  if (!geo) return;
  geo.off?.();
  geo.off = null;
  geo.hudKeepOutObserver?.disconnect?.();
  geo.hudKeepOutObserver = null;
  if (geo.onResize && typeof globalThis.removeEventListener === 'function') {
    globalThis.removeEventListener('resize', geo.onResize);
    geo.onResize = null;
  }
  geo.hudKeepOutEls = null;
  clearCanvas(geo);
  removeLabels(geo);
  state.geo = null;
}

/**
 * On the HUD's cadence: look for the land ahead along the ground track, once
 * a LANDFALL_REFRESH_MS, or at once when the ground point has jumped.
 * @param {object} info The orbital subject.
 * @param {number} nowMs Wall time.
 */
export function tickOrbitalGeo(info, nowMs) {
  const geo = this.orbital?.geo;
  if (!geo?.pack || !info) return;
  const jumped =
    geo.landfallAt &&
    Number.isFinite(info.latitude) &&
    roughKm(geo.landfallAt, info) > LANDFALL_JUMP_KM;
  if (!jumped && nowMs - geo.landfallAtMs < LANDFALL_REFRESH_MS) return;
  geo.landfallAtMs = nowMs;
  geo.landfallAt = { latitude: info.latitude, longitude: info.longitude };
  geo.landfall =
    this.orbital.mount === null || this.orbital.mount === undefined
      ? landfallAhead(geo.pack, {
          latitude: info.latitude,
          longitude: info.longitude,
          bearingDeg: info.groundTrackDeg,
          altitudeM: info.altitudeM,
          velocityMps: info.velocityMps,
          groundSpeedMps: info.groundSpeedMps,
        })
      : null;
}

/**
 * The land ahead for the HUD, or null: the country (and island) the track
 * reaches next, how far and how soon.
 * @returns {{name: string, countryCode: string|null, island: string|null,
 *   distanceKm: number, etaS: number|null, eta: string}|null} `eta` the
 *   countdown as the HUD shows it (`T−2:17`), '' without a ground speed.
 */
export function orbitalLandfall() {
  const landfall = this.orbital?.geo?.landfall;
  if (!landfall) return null;
  const { name, countryCode, island, distanceKm, etaS } = landfall;
  return { name, countryCode, island, distanceKm, etaS, eta: formatEta(etaS) };
}

/** Distance between two ground points, km, good to a few percent. */
function roughKm(a, b) {
  const dLat = b.latitude - a.latitude;
  let dLon = b.longitude - a.longitude;
  dLon -= 360 * Math.round(dLon / 360);
  const cos = Math.cos(((a.latitude + b.latitude) / 2) * (Math.PI / 180));
  return hypot2(dLat, dLon * cos) * 111.2;
}

/** The overlay's elements, found again after the HUD re-renders. */
function elementsOf(geo) {
  if (!geo.canvas?.isConnected)
    geo.canvas = globalThis.document?.getElementById(GEO_CANVAS_ID) ?? null;
  if (!geo.labels?.isConnected) {
    geo.labels = globalThis.document?.getElementById(GEO_LABELS_ID) ?? null;
    // Nodes made for a layer that has gone go with it.
    geo.nodes.clear();
    geo.selectedAtMs = -Infinity;
    geo.clipPath = null;
  }
  return geo.canvas && geo.labels;
}

function clearCanvas(geo) {
  if (geo.cleared) return;
  const canvas = geo.canvas;
  const context = canvas?.getContext?.('2d');
  if (context) {
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
  }
  geo.cleared = true;
}

function removeLabels(geo) {
  for (const node of geo.nodes.values()) node.remove();
  geo.nodes.clear();
  geo.selected = [];
  geo.selectedAtMs = -Infinity;
}

/** Region names in the reader's language, one formatter a language. */
const regionNames = new Map();
function localCountryName(code) {
  const language = getLocale();
  try {
    if (!regionNames.has(language))
      regionNames.set(
        language,
        new Intl.DisplayNames([language], { type: 'region' }),
      );
    const name = regionNames.get(language).of(code);
    return name && name !== code ? name : null;
  } catch {
    return null;
  }
}

/** A callout's text: a country in the reader's language, the rest as named. */
function labelText(label) {
  if (label.kind === 'country')
    return (
      (label.countryCode && localCountryName(label.countryCode)) || label.name
    );
  return label.name;
}

const labelKey = (label) =>
  `${label.kind}:${label.name}:${label.lat}:${label.lon}`;

/** Paint the overlay over the frame just rendered. */
function paintOrbitalGeo(geo) {
  const state = this.orbital;
  if (state?.geo !== geo) return;
  if (!geo.pack || !elementsOf(geo)) return;
  // A station view looks along the station, not at the ground.
  if (state.mount !== null && state.mount !== undefined) {
    clearCanvas(geo);
    removeLabels(geo);
    return;
  }
  const query = findQuery(this.viewer);
  const pose = findCamera(this.viewer)?.pose?.();
  const scene = canvasOf(this.viewer);
  if (typeof query?.projectMany !== 'function' || !pose || !scene) return;
  // Batch all DOM layout reads before any style/attribute writes below.
  const sceneWidth = scene.clientWidth;
  const sceneHeight = scene.clientHeight;
  geo.canvasWidth = geo.canvas.clientWidth;
  geo.canvasHeight = geo.canvas.clientHeight;
  const view = geoViewOf(pose, sceneWidth, sceneHeight);
  if (!view) return;
  const nowMs = globalThis.performance?.now?.() ?? Date.now();
  const wasTube = geo.sensor.tube;
  readSensorOptics(styleStagesOf(this.viewer), geo.sensor);
  const reselect =
    nowMs - geo.selectedAtMs >= GEO_LABEL_SELECT_MS ||
    wasTube !== geo.sensor.tube ||
    view.widthPx !== geo.widthPx ||
    view.heightPx !== geo.heightPx;
  if (reselect) measureOverlay(geo, scene, view);
  drawLines(geo, view, query);
  placeLabels(geo, view, query, nowMs, reselect);
}

/** Orbital HUD panels & telemetry chrome that AR map labels must never slide behind. */
const HUD_KEEP_OUT_SELECTOR = [
  '.cockpit-orbital-card',
  '.cockpit-orbital-over',
  '.cockpit-orbital-optics',
  '.cockpit-orbital-zoom',
  '.cockpit-vision-controls',
  '.cockpit-context-window',
  '.cockpit-signal-window',
  '.cockpit-utility-controls',
  '.cockpit-utility-dock',
  '#view-switcher',
  '.cockpit-view-switcher',
  '.cockpit-help',
  '#intel-hud .hud-top-left',
  '#intel-hud .hud-top-right',
  '#intel-hud .hud-bottom-left',
  '#intel-hud .hud-bottom-right',
  '#left-panel-stack > *',
  '.ui-rail__item',
].join(', ');
const HUD_KEEP_OUT_PAD_PX = 8;

/** Measure visible Orbital HUD chrome rects in scene-canvas coordinates. */
function measureHudKeepOutRects(geo, base) {
  const doc = globalThis.document;
  if (!doc?.querySelectorAll || !base) return [];
  if (geo.hudKeepOutDirty || !geo.hudKeepOutEls) {
    geo.hudKeepOutEls = [...doc.querySelectorAll(HUD_KEEP_OUT_SELECTOR)];
    geo.hudKeepOutDirty = false;
  }
  const rects = [];
  for (const el of geo.hudKeepOutEls) {
    if (el.isConnected === false) continue;
    const r = el.getBoundingClientRect?.();
    if (!r || r.width < 4 || r.height < 4) continue;
    rects.push({
      left: r.left - base.left - HUD_KEEP_OUT_PAD_PX,
      right: r.right - base.left + HUD_KEEP_OUT_PAD_PX,
      top: r.top - base.top - HUD_KEEP_OUT_PAD_PX,
      bottom: r.bottom - base.top + HUD_KEEP_OUT_PAD_PX,
    });
  }
  return rects;
}

/** Where the picture sits in the overlay, read only as often as callouts are chosen. */
function measureOverlay(geo, scene, view) {
  const from = scene.getBoundingClientRect?.();
  const to = geo.canvas.getBoundingClientRect?.();
  geo.offset =
    from && to
      ? { x: from.left - to.left, y: from.top - to.top }
      : { x: 0, y: 0 };
  geo.hudKeepOutRects = measureHudKeepOutRects(geo, from);
  geo.widthPx = view.widthPx;
  geo.heightPx = view.heightPx;
  geo.compact = globalThis.matchMedia?.('(max-width: 560px)').matches ?? false;
  geo.aperture = geo.sensor.tube
    ? apertureCircle(view.widthPx, view.heightPx, TUBE_OVERLAY_CLIP_RADIUS)
    : null;
  let nextClipPath = '';
  if (geo.aperture) {
    const circle = geo.aperture;
    circle.x += geo.offset.x;
    circle.y += geo.offset.y;
    // Also contain text shadows and fallback glyphs wider than the estimate.
    nextClipPath = `circle(${circle.r}px at ${circle.x}px ${circle.y}px)`;
  }
  if (geo.clipPath !== nextClipPath) {
    geo.clipPath = nextClipPath;
    geo.labels.style.clipPath = nextClipPath;
  }
}

function drawLines(geo, view, query) {
  const canvas = geo.canvas;
  const context = canvas.getContext?.('2d');
  if (!context) return;
  const ratio = overlayPixelRatio(globalThis);
  const width = Math.round(geo.canvasWidth * ratio);
  const height = Math.round(geo.canvasHeight * ratio);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, width, height);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  if (geo.aperture) {
    const { x, y, r } = geo.aperture;
    context.save();
    context.beginPath();
    context.arc(x, y, r, 0, 2 * Math.PI);
    context.clip();
  }
  context.beginPath();
  traceGeoPaths(
    geo.pack,
    view,
    (source, out) => query.projectMany(source, out),
    context,
    {
      offsetX: geo.offset.x,
      offsetY: geo.offset.y,
      scratch: geo.scratch,
      sensor: geo.sensor,
    },
  );
  context.lineJoin = 'round';
  context.lineCap = 'round';
  context.strokeStyle = GLOW_STYLE;
  context.lineWidth = 3;
  context.stroke();
  context.strokeStyle = LINE_STYLE;
  // One device pixel at most densities: a hairline, not a stroke.
  context.lineWidth = ratio >= 2 ? 0.75 : 1;
  context.stroke();
  if (geo.aperture) context.restore();
  geo.cleared = false;
}

function placeLabels(geo, view, query, nowMs, reselect) {
  const project = (point) => query.project(point);
  const options = {
    sensor: geo.sensor,
    keepOut: {
      x: view.widthPx / 2,
      y: view.heightPx / 2,
      r: CROSS_KEEP_OUT_PX,
    },
    excludeRects: geo.hudKeepOutRects,
    textOf: labelText,
    compact: geo.compact,
  };
  if (reselect) {
    geo.selectedAtMs = nowMs;
    const landfall = landfallLabel(geo.landfall, t('LAND AHEAD'));
    geo.selected = selectGeoLabels(geo.pack, view, project, {
      extra: landfall ? [landfall] : [],
      ...options,
    });
    const keep = new Set();
    for (const entry of geo.selected) {
      const { label } = entry;
      const key = labelKey(label);
      keep.add(key);
      let node = geo.nodes.get(key);
      if (!node) {
        node = globalThis.document.createElement('span');
        node.className = 'cockpit-orbital-geo-label';
        node.dataset.kind = label.kind;
        geo.labels.append(node);
        geo.nodes.set(key, node);
      }
      const text = labelText(label);
      if (node.textContent !== text) node.textContent = text;
      entry.node = node;
    }
    for (const [key, node] of geo.nodes)
      if (!keep.has(key)) {
        node.remove();
        geo.nodes.delete(key);
      }
  }
  const placed = [];
  for (const entry of geo.selected) {
    const { node } = entry;
    const screen = reselect
      ? entry
      : placeGeoLabel(entry.label, view, project, options, placed);
    if (!screen) {
      node.style.visibility = 'hidden';
      continue;
    }
    if (!reselect) placed.push(screen);
    node.style.visibility = '';
    node.style.transform = `translate3d(${(screen.x + geo.offset.x).toFixed(1)}px, ${(screen.y + geo.offset.y).toFixed(1)}px, 0)`;
  }
}
