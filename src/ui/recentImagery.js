/**
 * Recent Imagery's list in Context. It reports layer presence and renders
 * the box actions, notice, paged day list, selection bar, opacity, SWAP,
 * export, and the collapsed DETAILS card for every note and
 * hedge. The adapter computes the view from the layer's snapshot and renders
 * the RecentImageryReadout component; box actions, export and DETAILS are
 * rail-card blocks and cards. Source toggles live on the data-panel row.
 */
import { h, nextTick, render as renderVue, watch } from 'vue';

export { localizeNotice } from './recentImagery/notices.js';
import { formatNumber, msg, onLocaleChange, t, tn } from '../i18n/index.js';
import { createImagerySplit, globeSplitTarget } from './imagerySplit.js';
import RecentImageryReadout from './recentImagery/RecentImageryReadout.vue';
import { RI_BUTTON_LABELS } from './recentImagery/buttonLabels.js';
import { listCardMemory } from './kit/ContextListCard.vue';
import {
  PRODUCTS,
  boxKey,
  hasCloudFigure,
  hhmm,
  nonCrossingBoxes,
  parseCandidateKey,
  productKeys,
  siteCloudPct,
  wvsSnapshotUrl,
  exportName,
  timeOf,
} from '../layers/recentImagery/model.js';
import {
  daysShown,
  displayDay,
  displayMetres,
} from '../layers/recentImagery/display.js';
import { channelImage } from '../layers/recentImagery/channels.js';
import {
  canShow,
  displayForDay,
  defaultDisplay,
  displayFor,
  displaysFor,
  layerFor,
} from '../layers/recentImagery/displays.js';
import {
  ARCHIVE_SATELLITES,
  ARCHIVE_SATELLITE_IDS,
} from '../data/archiveSatellites.js';
import {
  ESRI_NOTE,
  runWording,
  clearDayNote,
  localizeNotice,
} from './recentImagery/notices.js';
import { canvasOf, findFrame, findGlobe } from '../render/rendererOf.js';
import { watchContextListBody } from './contextListBody.js';

/** Layer reads, which change nothing for the readout to show. */
const LAYER_READS = new Set([
  'getSnapshot',
  'takePanelChanges',
  'subscribe',
  'setToolHandler',
]);
/** Changes a readout shows without a full render. */
const LIGHT_CHANGES = new Set(['split', 'alpha', 'thumbnail']);

const OVERVIEW_MIN_BOX_KM = 25;
const MODE_LABELS = [
  ['image', msg('Image')],
  ['basemap', msg('Vs basemap')],
  ['ab', msg('A / B')],
];
const START_HERE_TITLES = {
  clear: msg('Newest low-cloud day for this box · scene cloud, not box cloud'),
  cloudy: msg('Newest day covering this box · cloudier than 20%'),
  partial: msg('Newest day with imagery for this box · partial coverage'),
  overview: msg('Newest daily overview for this box'),
};
/** An hour of a frames kind (weather satellites). */
const START_HERE_HOUR = msg('Newest hour with a picture for this box');
/** A 10 m clear day measured at the site: its cloud is the box's own. */
const START_HERE_CLEAR_HERE = msg('Newest low-cloud day for this box');

/**
 * START HERE's title for the recommended day's reason. Exported for tests.
 * @param {{ reason: string, site?: boolean }} recommended
 * @returns {string}
 */
export function startHereTitle(recommended) {
  if (parseCandidateKey(recommended.key)?.hour !== undefined)
    return t(START_HERE_HOUR);
  return t(
    recommended.reason === 'clear' && recommended.site
      ? START_HERE_CLEAR_HERE
      : START_HERE_TITLES[recommended.reason] ||
          msg('Newest day with imagery for this box'),
  );
}
const START_HERE_REASONS = {
  clear: msg('newest clear day'),
  cloudy: msg('newest day (cloudy)'),
  partial: msg('newest day (partial coverage)'),
  overview: msg('newest overview'),
};
const START_HERE_HOUR_REASON = msg('newest hour');
const START_HERE_PREFERRED_TITLE = msg(
  '10 m day preferred over a newer 30 m day for this box',
);
const START_HERE_PREFERRED_REASON = msg('10 m preferred over a newer 30 m day');

/** START HERE picked a 10 m day in place of a newer 30 m day. */
function tenMetrePreferred(snapshot) {
  return Boolean(snapshot.recommended?.finer);
}

export const PLACEHOLDERS = {
  empty: msg('No imagery'),
  error: msg('Unavailable'),
  present: msg('Loading'),
};
const KEY_STEPS = {
  ArrowUp: (index) => index - 1,
  ArrowDown: (index) => index + 1,
  ArrowLeft: (index) => index - 1,
  ArrowRight: (index) => index + 1,
  Home: () => 0,
  End: (index, total) => total - 1,
};

/** A satellite's full name, as the chips and the day cards say it. */
export const satelliteName = (id) => ARCHIVE_SATELLITES[id]?.name ?? id;
const satelliteShort = (id) =>
  ARCHIVE_SATELLITES[id]?.short ?? satelliteName(id);
// A product's short name on a day card, where it has one.
const PRODUCT_SHORT = { S2: 'S-2', S30: 'S-2', L30: 'L8/9' }; // i18n-ignore: satellite codes
/**
 * A day's satellites and detail ("Sentinel-2B · 10 m"); the product's name
 * when they are unknown, and for the daily overview. `short` gives the day
 * card's codes ("S-2B · 10 m", "L8/9 · 30 m").
 */
export const sensorLine = (candidate, { short = false } = {}) => {
  const spec = PRODUCTS[candidate?.product];
  if (!spec) return candidate?.product || '';
  const names =
    candidate.product === 'VIIRS'
      ? []
      : (candidate.satellites ?? []).map(
          short ? satelliteShort : satelliteName,
        );
  const product = (short && PRODUCT_SHORT[candidate.product]) || t(spec.name);
  return `${names.length ? names.join(' + ') : product} · ${displayMetres(spec.resolutionM)}`;
};
const utcTime = (iso) => (hhmm(iso) ? `${hhmm(iso)}Z` : '');
/** Scenes starting closer together than this are one pass (see passTimes). */
const PASS_GAP_MS = 5 * 60 * 1000;
const longerSideKm = (size) =>
  Math.max(Number(size?.width) || 0, Number(size?.height) || 0);
const kmText = (km) => {
  if (!Number.isFinite(km)) return '?';
  const digits = km >= 100 ? 0 : 1;
  return formatNumber(km, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
};

function coverageText(coverage) {
  if (coverage === 'full') return t('full', { context: 'coverage' });
  if (coverage === 'partial') return t('partial', { context: 'coverage' });
  return t('unknown');
}

/** A confirmed-empty side means partial coverage. An unanswered side leaves coverage unknown. */
function shownCoverage(candidate, box) {
  const { status, availableBoxes, emptyBoxes } = candidate.thumbnail ?? {};
  const halves = nonCrossingBoxes(box).length;
  if (emptyBoxes?.length && emptyBoxes.length < halves) return 'partial';
  if (
    status !== 'present' ||
    !Array.isArray(availableBoxes) ||
    availableBoxes.length >= halves
  )
    return candidate.coverage;
  return 'unknown';
}

/**
 * A card's cloud line: a 10 m day's cloud over the box once measured, else
 * its tile figure named as the tile's; an HLS day's scene figure. Exported
 * for tests.
 * @param {object} candidate
 * @returns {string}
 */
export function cloudText(candidate) {
  if (candidate.thumbnail?.status === 'empty') return t('no imagery');
  const here = siteCloudPct(candidate);
  if (here !== null)
    return t('{percent}% cloud here', { percent: Math.round(here) });
  if (!candidate.cloud) return t('cloud unknown');
  const min = Math.round(candidate.cloud.min);
  const max = Math.round(candidate.cloud.max);
  if (PRODUCTS[candidate.product]?.cog)
    return min === max
      ? t('{percent}% tile cloud', { percent: min })
      : t('{min}–{max}% tile cloud', { min, max });
  return min === max
    ? t('{percent}% cloud', { percent: min })
    : t('{min}–{max}% cloud', { min, max });
}

/**
 * The cloud figure a card's bar draws, 0–100: the one its text names, the
 * higher end of a range; null when the day has no imagery or no figure.
 * Exported for tests.
 * @param {object} candidate
 * @returns {number | null}
 */
export function cloudPercent(candidate) {
  if (candidate.thumbnail?.status === 'empty') return null;
  const here = siteCloudPct(candidate);
  const value = here ?? candidate.cloud?.max ?? null;
  return Number.isFinite(value)
    ? Math.min(100, Math.max(0, Math.round(value)))
    : null;
}

/**
 * A card's short cloud figure beside its bar: the measured figure, else the
 * tile or scene range as a range; "?" when unknown; null with no imagery.
 * The card's title carries the whole line (cloudText). Exported for tests.
 * @param {object} candidate
 * @returns {string | null}
 */
export function cloudFigure(candidate) {
  if (candidate.thumbnail?.status === 'empty') return null;
  const here = siteCloudPct(candidate);
  if (here !== null) return `${Math.round(here)}%`;
  if (!candidate.cloud) return '?';
  const min = Math.round(candidate.cloud.min);
  const max = Math.round(candidate.cloud.max);
  return min === max ? `${min}%` : `${min}–${max}%`;
}

/**
 * The times a day's passes began, `HH:MMZ` in order, for a product with no
 * cloud figure (radar sees through cloud): "06:00Z · 17:24Z". The scenes of
 * one pass start seconds apart and may cross a minute: a scene starting less
 * than PASS_GAP_MS after the one before is the same pass, which shows its
 * first time. Exported for tests.
 * @param {{ granules?: Array<{ timeStart?: string }> }} candidate
 * @returns {string}
 */
export function passTimes(candidate) {
  const starts = (candidate?.granules ?? [])
    .map((granule) => Date.parse(granule?.timeStart))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const times = new Set();
  let last = -Infinity;
  for (const start of starts) {
    if (start - last >= PASS_GAP_MS)
      times.add(utcTime(new Date(start).toISOString()));
    last = start;
  }
  return [...times].join(' · ');
}

/** The hours a frames kind lists (its products' longest window), or 0. */
function hoursOfKind(snapshot) {
  return Math.max(
    0,
    ...productKeys(snapshot.kind ?? 'optical').map(
      (key) => PRODUCTS[key]?.frames?.hours ?? 0,
    ),
  );
}

/**
 * A day card's cloud words, bar and figure, the same for a listed day and a
 * kept one: the cloud text, its percent and the short figure; a product with
 * no cloud figure (radar) names its pass times as the figure instead.
 * @param {object} candidate With `thumbnail` as the card shows it.
 * @returns {{cloud: string, cloudPct: ?number, cloudFigure: ?string,
 *   passes: ?string}} `passes` is what stands in for the cloud, else undefined.
 */
export function dayCardCloud(candidate) {
  const empty = candidate.thumbnail?.status === 'empty';
  // No cloud figure: the card names when the passes were instead.
  const passes =
    PRODUCTS[candidate.product]?.cloud === false
      ? empty
        ? null
        : passTimes(candidate) || '?'
      : undefined;
  return {
    passes,
    cloud: passes === undefined ? cloudText(candidate) : '',
    cloudPct: passes === undefined ? cloudPercent(candidate) : null,
    cloudFigure: passes === undefined ? cloudFigure(candidate) : passes,
  };
}

/** A day card's spoken label: the day, its sensor, its cloud words, its state. */
export function dayCardLabel(candidate, day, cloud, extra = []) {
  return [
    day,
    sensorLine(candidate),
    cloud.passes === undefined ? cloudText(candidate) : cloud.passes,
    ...extra.filter(Boolean),
  ].join(' · ');
}

/** The tab's count: the days found in the box, none before a search ends. */
function dayCount(snapshot) {
  return snapshot.box && !snapshot.searching
    ? snapshot.candidates.length
    : null;
}

/** The one-line hint under the strip: the next thing to do, per state. */
function hintText(snapshot) {
  if (snapshot.zoomToFit) return t('Zoom in or draw a smaller box');
  if (!snapshot.box) return t('Pick an area: Edit ▸ Runs on');
  const hours = hoursOfKind(snapshot);
  if (snapshot.searching)
    return hours
      ? tn(
          hours,
          'Searching the last {n} hour',
          'Searching the last {n} hours',
          {
            n: formatNumber(hours),
          },
        )
      : t('Searching the last 30 days');
  if (!snapshot.candidates.length)
    return snapshot.error
      ? t('Unavailable')
      : hours
        ? t('No hours to show for this box')
        : t('No days to show for this box');
  const { mode, pins, shown } = snapshot;
  if (shown.swipe !== 'none') return t('Drag the divider · SWAP trades sides');
  if (mode === 'ab') {
    if (!pins.a.key && !pins.b.key)
      return t('← → preview · A or B pins the focused day');
    return t('← → preview the other side · A or B pins it');
  }
  if (pins.a.key) return t('S on another day replaces it · × unpins');
  return t('← → preview · S shows the focused day');
}

/**
 * Bring a newly opened card into the scrolled body: one write to the body's
 * own scroll position, never on a refresh.
 */
function revealCard(scroller, card) {
  const height = scroller?.clientHeight;
  if (!(height > 0) || typeof card?.getBoundingClientRect !== 'function')
    return;
  const view = scroller.getBoundingClientRect();
  const box = card.getBoundingClientRect();
  const top = box.top - view.top - (scroller.clientTop || 0);
  const delta =
    top < 0 || box.height > height
      ? top
      : Math.max(0, top + box.height - height);
  if (delta) scroller.scrollTop = (scroller.scrollTop || 0) + delta;
}

/**
 * Mount the readout into the panel body.
 * @param {{ container: HTMLElement, layer: object, viewer?: object, tool?: object, createSplit?: Function, fetchImpl?: typeof fetch, createObjectUrl?: Function, revokeObjectUrl?: Function, recolour?: (blob: Blob, expr: object) => Promise<Blob>, requestRender?: Function, placeControls?: boolean, onPresence: (state: ?{count: ?number}) => void }} deps
 * @returns {{ root: HTMLElement, exportImage: (slot?: 'a' | 'b') => Promise<boolean>, update: () => void, destroy: () => void } | null}
 */
export function createRecentImageryPanel({
  container,
  layer,
  viewer = null,
  tool = null,
  createSplit = createImagerySplit,
  fetchImpl = globalThis.fetch?.bind(globalThis),
  createObjectUrl = (blob) => URL.createObjectURL(blob),
  revokeObjectUrl = (url) => URL.revokeObjectURL(url),
  recolour = channelImage,
  requestRender = () => findFrame(viewer)?.requestRender('recent-imagery'),
  placeControls = true,
  onPresence,
} = {}) {
  const document = container?.ownerDocument;
  if (!document?.createElement || !layer) return null;
  // The readout follows the layer through the layer panel, which calls
  // `update` on its next frame after the layer invalidates it. The readout's
  // own actions show at once: each layer call it makes applies what the call
  // changed before the handler goes on (a key moves the focus, then scrolls
  // to it).
  const source = layer;
  layer = new Proxy(source, {
    get(target, key) {
      const value = target[key];
      if (typeof value !== 'function' || LAYER_READS.has(key)) return value;
      return (...args) => {
        const result = value.apply(target, args);
        applyChanges();
        return result;
      };
    },
  });

  const listeners = [];
  const listen = (target, type, handler, options) => {
    target.addEventListener(type, handler, options);
    listeners.push([target, type, handler, options]);
  };

  // ---- state ------------------------------------------------------------
  let snapshot = layer.getSnapshot();
  // Only an explicit row, chip or keyboard pick advances the day guide.
  // Its preview can arrive later when the thumbnail probe settles.
  let dayPick = null;
  let dayPickNumber = 0;
  let split = null;
  let splitSignature = '';
  let exportError = null;
  // A day clicked while still being checked, `{key, a, box}`: shown once it
  // proves to have imagery, so the pass on the map stays until then; dropped
  // if A or the box changed meanwhile (`a`, `box`: A's key and the box then).
  let pendingShow = null;
  const exporting = new Set();
  /** Cancels the exports the worker is drawing, when the panel goes. */
  const exportAborts = new Set();
  let destroyed = false;
  let detailsOpen = false;
  let stripKeys = '';
  // Days whose thumbnail has been shown: their image stays, hidden when gone.
  const imaged = new Set();

  // Painted only while displayed (contextListBody.js); either way a full render.
  const body = watchContextListBody(container, 'recent-imagery', () =>
    render(),
  );

  // The readout patches synchronously, so it can be measured at once. Once
  // destroyed nothing paints: a late export would mount it again.
  const paint = ({ force = false } = {}) => {
    if (destroyed || body.defer(force)) return;
    renderVue(
      h(RecentImageryReadout, {
        view: buildView(),
        modes: MODE_LABELS,
        onOpenDetails,
        onDrawArea,
        onSetMode: (mode) => layer.setMode(mode),
        onSetKind: (kind) => layer.setKind(kind),
        onSetShow: (id) => layer.setShow(id),
        onSetFrame: (key, minute) => layer.setFrame(key, minute),
        onSetPlaying: (on) => layer.setPlaying(on),
        onSetSatellites: (ids) => layer.setSatellites(ids),
      }),
      container,
    );
  };
  paint({ force: true });
  const root = container.lastElementChild;
  // The list card's page and page size: the days on it get thumbnails.
  const page = listCardMemory('recent-imagery');
  /** The START HERE day the strip last turned to. */
  let pagedStartHere = null;
  const zoomIn = root.querySelector('#ri-zoom-in');
  const swap = root.querySelector('#ri-swap');
  const opacity = root.querySelector('#ri-opacity');

  /**
   * The body is the scroll container and no render may move it: a
   * re-render, a thumbnail arriving or a notification never sends the
   * operator back to the top.
   */
  function preserveScroll(fn) {
    const top = Number(container.scrollTop) || 0;
    try {
      return fn();
    } finally {
      if ((Number(container.scrollTop) || 0) !== top) container.scrollTop = top;
    }
  }

  // ---- box actions ------------------------------------------------------
  /** The list's draw action: start the box tool, as SELECT BOX does. */
  function onDrawArea() {
    if (destroyed || !tool || tool.isActive()) return;
    exportError = null;
    tool.start();
  }

  /**
   * Show clouds: Sentinel-2's cloud map hatched over the shown days. A day
   * with none keeps the button, unpressable, and says why in its tooltip.
   */
  function cloudsView() {
    // A kind without cloud figures (radar) has no clouds to show.
    if (!productKeys(snapshot.kind ?? 'optical').some(hasCloudFigure))
      return { hidden: true, available: false, shown: false, label: '' };
    const available = Boolean(snapshot.cloudsAvailable);
    // Left on, it waits for the next day with a cloud map.
    const shown = available && Boolean(snapshot.showClouds);
    return {
      available,
      shown,
      label: !available
        ? t('Clouds can be shown on Sentinel-2 days only')
        : shown
          ? t('Hide clouds')
          : t('Show clouds'),
    };
  }

  function actionsView() {
    // A workflow run sets the area; its readout has no place buttons.
    if (!placeControls) return [];
    return [
      {
        id: 'box',
        type: 'actions',
        actions: [
          {
            id: 'select-box',
            label: t('SELECT BOX'),
            title: t('Drag a box on the map (Esc cancels)'),
            pressed: Boolean(snapshot.toolActive),
            onClick: () => {
              exportError = null;
              if (tool?.isActive()) tool.cancel('toggle');
              else tool?.start();
            },
          },
          {
            id: 'use-view',
            label: t(RI_BUTTON_LABELS.useView),
            title: t('Use the current view as the box'),
            onClick: () => {
              exportError = null;
              layer.useCurrentView(viewer);
            },
          },
          {
            id: 'clear',
            label: t('CLEAR', { context: 'action' }),
            title: t('Forget the box and its images'),
            disabled: !snapshot.box && !snapshot.boxError,
            onClick: () => {
              exportError = null;
              layer.clear();
            },
          },
        ],
      },
    ];
  }

  // ---- notice -----------------------------------------------------------
  function noticeView() {
    const warning = snapshot.boxError || snapshot.error || exportError;
    const raw =
      warning || snapshot.notice || (snapshot.borrowedEsri ? ESRI_NOTE : '');
    const text = localizeNotice(placeControls ? raw : runWording(raw));
    return {
      text,
      warn: Boolean(warning),
      info: !warning && Boolean(text),
      // ZOOM IN only for the oversized box or view the notice is showing.
      fit: Boolean(snapshot.zoomToFit),
    };
  }

  // ---- days -------------------------------------------------------------
  function cardView(candidate, index, preferred) {
    // An hour of frames is named by its hour; the heading says which day.
    const hourly = Number.isInteger(candidate.hour);
    const hourText = hourly
      ? t('{time} UTC', {
          time: `${String(candidate.hour).padStart(2, '0')}:00`,
        })
      : '';
    const day = hourly
      ? `${displayDay(candidate.day)} ${hourText}`
      : displayDay(candidate.day);
    const ab = snapshot.mode === 'ab';
    const focused = index === snapshot.focusIndex;
    const status = candidate.thumbnail?.status || 'unknown';
    const objectUrl = candidate.thumbnail?.objectUrl || null;
    const shown = status === 'present' && Boolean(objectUrl);
    if (shown) imaged.add(candidate.key);
    // A previewed day shows by its outline; START HERE is its only badge.
    const flag = candidate.pending && !candidate.preview ? t('LOADING') : '';
    const recommended = snapshot.recommended?.key === candidate.key;
    const empty = status === 'empty';
    // An hour card has no cloud or pass figure.
    const figures = hourly
      ? { passes: '', cloud: '', cloudPct: null, cloudFigure: '' }
      : dayCardCloud(candidate);
    const chips = ['a', 'b'].map((slotId) => {
      const live = slotId === 'a' || ab;
      return {
        slot: slotId,
        label: slotId === 'a' ? (ab ? 'A' : t('SHOW')) : 'B',
        disabled: empty || !live,
        active: candidate.pinned === slotId && live,
        reserved: !live,
        ariaLabel: ab
          ? t('Pin {day} as {slot}', { day, slot: slotId.toUpperCase() })
          : t('Show {day}', { day }),
      };
    });
    const state = candidate.pinned
      ? ab
        ? t('pinned {slot}', { slot: candidate.pinned.toUpperCase() })
        : candidate.pinned === 'a'
          ? t('shown')
          : ''
      : candidate.preview
        ? t('preview')
        : '';
    // On the map: only the days the layer actually draws.
    const onMap =
      candidate.key === snapshot.shown.a || candidate.key === snapshot.shown.b;
    return {
      key: candidate.key,
      focused,
      pinned: Boolean(candidate.pinned),
      preview: Boolean(candidate.preview),
      onMap: Boolean(onMap),
      status,
      image: imaged.has(candidate.key)
        ? { src: shown ? objectUrl : '', hidden: !shown }
        : null,
      placeholder: PLACEHOLDERS[status]
        ? t(PLACEHOLDERS[status])
        : t('Checking'),
      flag,
      start: recommended
        ? preferred
          ? t(START_HERE_PREFERRED_TITLE)
          : startHereTitle(snapshot.recommended)
        : '',
      date: hourly ? hourText : day,
      // An hour card shows its time alone; the list view still names it.
      sensor: hourly ? '' : sensorLine(candidate, { short: true }),
      sensorFull: sensorLine(candidate),
      cloud: figures.cloud,
      cloudPct: figures.cloudPct,
      cloudFigure: figures.cloudFigure,
      chips,
      ariaLabel: dayCardLabel(candidate, day, figures, [
        recommended ? t('start here') : '',
        state,
      ]),
    };
  }

  function stripView() {
    const candidates = snapshot.candidates;
    const preferred = tenMetrePreferred(snapshot);
    // A day that leaves the list loses its image with its row.
    const keys = new Set(candidates.map((candidate) => candidate.key));
    for (const key of imaged) if (!keys.has(key)) imaged.delete(key);
    // With no box the list offers the box tool itself; while it draws, the
    // list says how.
    const draw = !candidates.length && !snapshot.box && !snapshot.toolActive;
    const failed = Boolean(snapshot.box && snapshot.error);
    // Core's sources are optical's; another kind searches its own products.
    const optical = (snapshot.kind ?? 'optical') === 'optical';
    // Over 200 km no Sentinel-2 day is searched: one greyed row says why.
    const narrow =
      optical &&
      snapshot.box &&
      snapshot.sources.s2 &&
      !snapshot.tenMetreAllowed
        ? t('Narrow the box to 200 km for 10 m')
        : '';
    return {
      narrow,
      cards: candidates.map((candidate, index) =>
        cardView(candidate, index, preferred),
      ),
      // Calendar days: two products on one day are one day. Hours count as
      // hours.
      days: candidates.some((candidate) => Number.isInteger(candidate.hour))
        ? candidates.length
        : new Set(candidates.map((candidate) => candidate.day)).size,
      ...hoursHeading(candidates),
      // Days Max cloud hides whole; the heading counts them beside the shown.
      cloudHiddenDays: snapshot.cloudHiddenDays ?? 0,
      maxCloud: snapshot.maxCloud ?? null,
      state: candidates.length
        ? 'ready'
        : snapshot.searching
          ? 'loading'
          : failed
            ? 'failed'
            : 'empty',
      tone: snapshot.searching ? 'loading' : failed ? 'unavailable' : 'nominal',
      draw: draw
        ? { label: t('Draw an area to see recent passes ›'), disabled: !tool }
        : null,
      empty: !snapshot.box
        ? t('Drag a box on the map (Esc cancels)')
        : // Max cloud first: its days are the chosen satellite's own.
          snapshot.cloudHiddenDays
          ? `${t('Max cloud')} · ${daysShown(0, snapshot.cloudHiddenDays)}`
          : snapshot.satelliteHiddenCount
            ? `${pickedSatellites()} · ${daysShown(0, snapshot.satelliteHiddenCount)}`
            : snapshot.hiddenCount
              ? t('Every day is empty here')
              : optical &&
                  !snapshot.sources.s2 &&
                  !snapshot.sources.hls &&
                  !snapshot.sources.viirs
                ? t('Sources off')
                : t('No imagery'),
    };
  }

  /** The ticked satellites by name ("Landsat 9", "Landsat 9 + Sentinel-2C"). */
  function pickedSatellites() {
    return (snapshot.satellitePicks ?? []).map(satelliteName).join(' + ');
  }

  /**
   * The satellite dropdown above the days: the satellites the days came from
   * and any ticked one, grouped by mission ("Sentinel-2 · 10 m", the finest
   * resolution of its days); none while no day names a satellite.
   */
  function satelliteView() {
    const picked = snapshot.satellitePicks ?? [];
    const ids = ARCHIVE_SATELLITE_IDS.filter(
      (id) => snapshot.satellites?.includes(id) || picked.includes(id),
    );
    if (!ids.length) return null;
    const groups = [];
    for (const id of ids) {
      const mission = ARCHIVE_SATELLITES[id]?.mission ?? '';
      let group = groups.find((g) => g.mission === mission);
      if (!group) groups.push((group = { mission, metres: [], values: [] }));
      group.values.push(id);
      const metres = snapshot.satelliteMetres?.[id];
      if (Number.isFinite(metres)) group.metres.push(metres);
    }
    // Satellites with no mission have no head: first, so they never read as
    // part of the group above them.
    groups.sort(
      (a, b) => Number(Boolean(a.mission)) - Number(Boolean(b.mission)),
    );
    return {
      options: ids.map((id) => ({ value: id, label: satelliteName(id) })),
      groups: groups.map(({ mission, metres, values }) => ({
        key: mission,
        label: mission,
        note:
          mission && metres.length ? displayMetres(Math.min(...metres)) : '',
        values,
      })),
      picked,
    };
  }

  /** Tell the layer which days the list's page shows. */
  function reportVisibleRange() {
    const total = snapshot.candidates.length;
    if (destroyed || !total) return;
    const pages = Math.ceil(total / page.size);
    const first = Math.min(page.page, pages - 1) * page.size;
    layer.setVisibleRange(first, Math.min(total, first + page.size) - 1);
  }
  const stopPaging = watch(
    () => [page.page, page.size],
    () => reportVisibleRange(),
  );

  /** Keyboard only: turn to the page with day `index` and focus its row. */
  async function focusRow(index) {
    page.page = Math.floor(index / page.size);
    const key = snapshot.candidates[index]?.key;
    await nextTick();
    const row = [...root.querySelectorAll('.ri-card')].find(
      (card) => card.dataset.key === key,
    );
    const button = row?.querySelector('.ri-card-open');
    button?.focus({ preventScroll: true });
    button?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  // ---- selection bar ----------------------------------------------------
  /** What slot `slotId` holds: its pin, else the preview filling it. */
  function slotImage(slotId) {
    const pin = snapshot.pins[slotId];
    if (pin.key) return { ...pin, preview: false };
    if (snapshot.preview.slot === slotId && snapshot.preview.key)
      return { ...snapshot.preview, preview: true };
    return null;
  }

  /** The SHOW preset as picked, or the kind's default. */
  // A declaration, so the first paint (above) can reach it through slotsView.
  function pickedDisplay() {
    return (
      displayFor(snapshot.show) ?? defaultDisplay(snapshot.kind ?? 'optical')
    );
  }

  /** The SHOW recipe a day of `product` draws with, or null for its own tile. */
  function drawnRecipe(product) {
    return displayForDay(pickedDisplay(), product)?.recipe ?? null;
  }

  /**
   * For a day that cannot make the picked preset, the name of what it draws
   * with instead (another preset, or its own true colour); else ''.
   */
  function drawnInstead(key) {
    const chosen = pickedDisplay();
    const product = key ? parseCandidateKey(key)?.product : null;
    if (!chosen || !product || canShow(chosen, product)) return '';
    const shown = displayForDay(chosen, product);
    return shown ? t(shown.label) : t('true colour');
  }

  function slotsView() {
    const { mode } = snapshot;
    const ab = mode === 'ab';
    return ['a', 'b'].map((slotId) => {
      const basemapRow = slotId === 'b' && !ab;
      const image = basemapRow ? null : slotImage(slotId);
      const pinned = Boolean(image && !image.preview);
      let text = t('Not set');
      if (basemapRow) text = t('Basemap');
      else if (image?.label)
        text = [
          image.sourceOff ? t('Source off') : '',
          image.label,
          drawnInstead(image.key),
          image.preview
            ? t('preview')
            : image.candidate && !image.drapable && !image.sourceOff
              ? t('loading')
              : '',
        ]
          .filter(Boolean)
          .join(' · ');
      return {
        id: slotId,
        tag: ab ? slotId.toUpperCase() : slotId === 'a' ? t('IMAGE') : t('VS'),
        text,
        lit: basemapRow
          ? mode === 'basemap'
          : Boolean(image) && !image.sourceOff,
        state: pinned ? 'pinned' : image ? 'preview' : 'empty',
        pinned,
        unpinLabel: ab
          ? t('Unpin {slot}', { slot: slotId.toUpperCase() })
          : t('Unpin the image'),
      };
    });
  }

  // ---- opacity and export -----------------------------------------------
  /** The image a slot's EXPORT downloads: its pin, else its preview; an hour of frames at the open step. */
  function exportTarget(slotId) {
    if (slotId === 'b' && snapshot.mode !== 'ab') return null;
    const image = slotImage(slotId);
    return image?.candidate && !image.sourceOff ? image.candidate : null;
  }

  // ---- time strip (an hour of frames) -------------------------------------
  /**
   * The heading of a frames kind's hours: 'Last 6 hours · today', the hours
   * its listed products search; none over day cards alone.
   */
  function hoursHeading(candidates) {
    const searched = hoursOfKind(snapshot);
    if (!searched) return {};
    const idle = tn(searched, 'Last {n} hour', 'Last {n} hours', {
      n: formatNumber(searched),
    });
    const hourly = candidates.filter((c) => Number.isInteger(c.hour));
    if (!hourly.length) return { headingIdle: idle };
    const hours = Math.max(
      ...hourly.map((c) => PRODUCTS[c.product]?.frames?.hours ?? 0),
    );
    const n = formatNumber(hours);
    const days = [...new Set(hourly.map((candidate) => candidate.day))].sort();
    return {
      headingIdle: idle,
      heading:
        days.length === 1 && days[0] === snapshot.today
          ? tn(hours, 'Last {n} hour · today', 'Last {n} hours · today', { n })
          : tn(hours, 'Last {n} hour · {days}', 'Last {n} hours · {days}', {
              n,
              days: days.map((day) => displayDay(day)).join(' – '),
            }),
    };
  }

  /** The layer's published steps, oldest left, for the time strip; null for day kinds. */
  function timeStripView() {
    if (!hoursOfKind(snapshot)) return null;
    const byKey = new Map(
      (snapshot.candidates ?? []).map((candidate) => [
        candidate.key,
        candidate,
      ]),
    );
    const clock = (hour, minute) =>
      `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    const frame = snapshot.frame;
    const steps = (snapshot.frameSteps ?? []).flatMap(({ key, minute }) => {
      const candidate = byKey.get(key);
      if (!candidate) return [];
      return [
        {
          key,
          minute,
          label: t('{time} UTC', { time: clock(candidate.hour, minute) }),
          tick: minute ? null : candidate.hour === 0 ? 'day' : 'hour',
          current: frame?.key === key && frame.minute === minute,
        },
      ];
    });
    if (!steps.length) return null;
    const first = byKey.get(steps[0].key);
    const last = steps.at(-1);
    return {
      label: t('Every {n} min · {from} → {to}', {
        n: formatNumber(first.stepMinutes),
        from: clock(first.hour, 0),
        to: clock(byKey.get(last.key).hour, last.minute),
      }),
      playing: Boolean(snapshot.playing),
      steps,
    };
  }

  function exportsView() {
    const ab = snapshot.mode === 'ab';
    const crossing = Boolean(
      snapshot.box && snapshot.box.west > snapshot.box.east,
    );
    return [
      {
        id: 'export',
        type: 'actions',
        actions: ['a', 'b'].map((slotId) => ({
          id: `export-${slotId}`,
          label: ab
            ? t('EXPORT {slot}', { slot: slotId.toUpperCase() })
            : t('EXPORT'),
          title: crossing
            ? t('Select one side of the dateline')
            : ab
              ? t('Download {slot} as a PNG', { slot: slotId.toUpperCase() })
              : t('Download the image as a PNG'),
          disabled: crossing || !exportTarget(slotId) || exporting.has(slotId),
          reserved: slotId === 'b' ? !ab : undefined,
          onClick: () => void exportImage(slotId),
        })),
      },
    ];
  }

  // ---- details ----------------------------------------------------------
  function detailLines() {
    const focus = snapshot.focus;
    const lines = [];
    if (snapshot.box)
      lines.push({
        id: 'box',
        text: t('Box {width} × {height} km', {
          width: kmText(snapshot.boxSizeKm?.width),
          height: kmText(snapshot.boxSizeKm?.height),
        }),
      });
    if (focus) {
      lines.push({ id: 'readout', text: snapshot.readout || '' });
      const times = [];
      if (focus.timeRange?.start) {
        const start = utcTime(focus.timeRange.start);
        const end = utcTime(focus.timeRange.end || focus.timeRange.start);
        times.push(
          t('Acquired {time}', {
            time: start === end ? start : `${start}–${end}`,
          }),
        );
      } else if (focus.thumbnail?.acquisitionTime)
        times.push(
          t('Acquired {time}', {
            time: utcTime(focus.thumbnail.acquisitionTime),
          }),
        );
      times.push(
        t('Coverage {coverage}', {
          coverage: coverageText(shownCoverage(focus, snapshot.box)),
        }),
      );
      lines.push({ id: 'acquired', text: times.join(' · ') });
      (focus.granules || []).forEach((granule, index) => {
        const cloud = Number.isFinite(granule.cloud)
          ? ` · ${t('{percent}% cloud', { percent: Math.round(granule.cloud) })}`
          : '';
        lines.push({
          id: `granule-${index}`,
          text: `${granule.id || granule.product} · ${utcTime(granule.timeStart)}${cloud}`,
          muted: true,
        });
      });
    }
    const note = clearDayNote(snapshot);
    const reason = tenMetrePreferred(snapshot)
      ? START_HERE_PREFERRED_REASON
      : parseCandidateKey(snapshot.recommended?.key)?.hour !== undefined
        ? START_HERE_HOUR_REASON
        : START_HERE_REASONS[snapshot.recommended?.reason];
    if (note || reason)
      lines.push({
        id: 'start',
        text: t('START HERE · {reason}', { reason: note || t(reason) }),
      });
    for (const [index, note] of snapshot.notes.entries())
      lines.push({ id: `note-${index}`, text: note, muted: true });
    if (
      snapshot.sources.viirs &&
      snapshot.box &&
      longerSideKm(snapshot.boxSizeKm) > 0 &&
      longerSideKm(snapshot.boxSizeKm) < OVERVIEW_MIN_BOX_KM
    )
      lines.push({
        id: 'overview-scale',
        text: t('Daily overview shows little detail in a box this small'),
        muted: true,
      });
    return lines;
  }

  /**
   * The SHOW field: the app's presets for the kind on screen, in their
   * groups. A preset the day on the map cannot make is offered disabled,
   * its reason as the title. Swatches tint the day's own picture. Null when
   * the app registered none.
   */
  function showView() {
    const kind = snapshot.kind ?? 'optical';
    const displays = displaysFor(kind);
    if (!displays.length) return null;
    const dayKey = snapshot.preview?.key || snapshot.shown?.a || null;
    const product = dayKey ? parseCandidateKey(dayKey)?.product : null;
    // What the day on the map draws with: the pick, or the first preset the
    // day can make (the pick itself is kept for the next day that can).
    const picked = displayFor(snapshot.show) ?? defaultDisplay(kind);
    const chosen = (product && displayForDay(picked, product)) || picked;
    const picture = dayKey
      ? snapshot.candidates.find((c) => c.key === dayKey)?.thumbnail
          ?.objectUrl || ''
      : '';
    const can = (display) => !product || canShow(display, product);
    const option = (display) => ({
      value: display.id,
      label: t(display.label),
      hint: display.hint ? t(display.hint) : '',
      swatch: display.swatch ?? '',
      disabled: !can(display),
      title: can(display) ? '' : t(display.unavailable ?? ''),
      reason:
        can(display) || !display.unavailableHint
          ? ''
          : t(display.unavailableHint),
    });
    const groups = [];
    for (const display of displays) {
      const name = display.group ? t(display.group) : '';
      const last = groups.at(-1);
      if (last && last.name === name) last.options.push(option(display));
      else groups.push({ name, options: [option(display)] });
    }
    return {
      day: product
        ? PRODUCTS[product]?.frames
          ? t('{name} hour', { name: t(PRODUCTS[product].name) })
          : t('{name} day', { name: t(PRODUCTS[product]?.name ?? product) })
        : '',
      picture,
      groups,
      value: chosen?.id,
      chosen: chosen ? option(chosen) : null,
      notes: chosen && {
        // The colour key, or the one text of a preset without one.
        key: chosen.key
          ? {
              rows: chosen.key.rows.map(({ swatch, sees, means }) => ({
                swatch: swatch ?? '',
                sees: t(sees),
                means: t(means),
              })),
              caveat: chosen.key.caveat ? t(chosen.key.caveat) : '',
            }
          : null,
        text: chosen.key ? '' : t(chosen.notes),
        // Picked, but the day on the map cannot make it.
        fallback: can(chosen) ? '' : t(chosen.unavailable ?? ''),
        ramp:
          chosen.recipe.ramp?.map(([value, colour]) => ({
            label: formatNumber(value),
            colour,
          })) ?? null,
      },
    };
  }

  function detailsView() {
    const hidden = snapshot.hiddenCount;
    const showing = snapshot.showUnavailable;
    return [
      {
        id: 'details',
        title: t('Details'),
        open: detailsOpen,
        compact: snapshot.focus
          ? snapshot.readout
          : t('Times, coverage, sources'),
        blocks: [
          { id: 'lines', type: 'lines', lines: detailLines() },
          {
            id: 'empty-days',
            type: 'actions',
            actions: [
              {
                id: 'toggle-empty',
                label: showing
                  ? t('HIDE EMPTY DAYS')
                  : t('SHOW EMPTY DAYS · {count}', { count: hidden }),
                title: t('Days the probe found empty in this box'),
                disabled: !showing && !hidden,
                onClick: () => layer.setShowUnavailable(!showing),
              },
            ],
          },
        ],
      },
    ];
  }

  function onOpenDetails(id) {
    detailsOpen = !detailsOpen;
    render();
    // After the render: preserveScroll() puts the old position back.
    if (detailsOpen)
      revealCard(
        container,
        root.querySelector('#ri-details > [data-card-id="details"]'),
      );
  }

  function buildView() {
    // A pinned day counts once its image is on the map (B only in A / B).
    const pickedKey = dayPick?.slot
      ? snapshot.shown[dayPick.slot]
      : snapshot.preview.key;
    return {
      hidden: !snapshot.enabled,
      // In a run (Context ▸ Runs) the readout labels its sections itself.
      inRun: !placeControls,
      mode: snapshot.mode,
      days: dayCount(snapshot),
      dayPick: dayPickNumber,
      dayPickShown: dayPick && pickedKey === dayPick.key,
      actions: actionsView(),
      notice: noticeView(),
      kinds: (snapshot.kinds ?? []).map((kind) => ({
        value: kind.id,
        label: t(kind.label),
        attrs: { 'data-kind': kind.id },
      })),
      kind: snapshot.kind ?? 'optical',
      show: showView(),
      satellite: satelliteView(),
      strip: stripView(),
      time: timeStripView(),
      hint: hintText(snapshot),
      slots: slotsView(),
      alpha: String(Math.round(snapshot.alpha * 100)),
      opacityEnabled: Boolean(snapshot.shown.a || snapshot.shown.b),
      swap: {
        live: Boolean(snapshot.comparison.active),
        pressed: Boolean(snapshot.comparison.active && snapshot.swapped),
      },
      clouds: cloudsView(),
      exports: exportsView(),
      details: detailsView(),
      // A preview or the box tool to undo: Esc is the readout's, not
      // Context's (which would clear its pick with the same key press).
      ownsEscape: Boolean(
        pendingShow ||
        snapshot.preview.key ||
        snapshot.preview.pending ||
        snapshot.toolActive ||
        tool?.isActive(),
      ),
    };
  }

  // ---- divider ----------------------------------------------------------
  function renderSplit() {
    const live = snapshot.comparison.active;
    const basemap = snapshot.shown.swipe === 'basemap';
    const swapped = Boolean(snapshot.swapped);
    const a = snapshot.candidates.find((c) => c.key === snapshot.shown.a);
    const b = snapshot.candidates.find((c) => c.key === snapshot.shown.b);
    const describe = (c) => (c ? `${sensorLine(c)} · ${c.day}` : '');
    // The two sides as [label, title, spoken name]; SWAP trades them.
    const sides = [
      basemap ? [t('IMAGE'), describe(a), t('image')] : ['A', describe(a), 'A'],
      basemap
        ? [t('BASEMAP'), t('The basemap'), t('basemap')]
        : ['B', describe(b), 'B'],
    ];
    const [before, after] = swapped ? [sides[1], sides[0]] : sides;
    const signature = live
      ? `${snapshot.shown.swipe}|${swapped}|${describe(a)}|${describe(b)}`
      : '';
    if (signature !== splitSignature) {
      split?.destroy();
      split = null;
      splitSignature = signature;
    }
    if (!live || split || destroyed) return;
    split = createSplit({
      scene: globeSplitTarget(findGlobe(viewer)),
      initialValue: snapshot.split,
      id: 'recent-imagery-split-line',
      handleClass: 'recent-imagery-split-handle',
      cssTarget: document.documentElement,
      cssProperty: '--recent-imagery-split',
      beforeLabel: before[0],
      afterLabel: after[0],
      beforeTitle: before[1],
      afterTitle: after[1],
      ariaLabel: basemap
        ? t('Recent imagery against the basemap divider')
        : t('Recent imagery A and B divider'),
      formatValueText: (leftPercent, rightPercent) =>
        t('{before} {left} percent, {after} {right} percent', {
          before: `${before[2][0].toUpperCase()}${before[2].slice(1)}`,
          left: leftPercent,
          after: after[2],
          right: rightPercent,
        }),
      getViewportWidth: () =>
        Number(canvasOf(viewer)?.clientWidth) ||
        Number(document.documentElement?.clientWidth) ||
        0,
      onChange: (value) => layer.setSplit(value),
      requestRender,
    });
    split?.setValue(snapshot.split);
  }

  // ---- presence ---------------------------------------------------------
  // With no box there is nothing to count, and the tab says why.
  function renderPanel() {
    onPresence(
      !snapshot.enabled
        ? null
        : snapshot.box
          ? !snapshot.searching && !snapshot.candidates.length && snapshot.error
            ? { count: null, reason: t('Unavailable') }
            : { count: dayCount(snapshot) }
          : { count: null, reason: t('no area') },
    );
  }

  function render() {
    if (destroyed) return;
    // The strip a full render showed: thumbnails for it take the short path.
    stripKeys = snapshot.candidates.map((candidate) => candidate.key).join('|');
    preserveScroll(() => {
      renderPanel();
      paint();
      renderSplit();
      reportVisibleRange();
    });
  }

  // ---- export -----------------------------------------------------------
  /**
   * The box's Worldview snapshot of a day Worldview serves, as a blob;
   * `gibsLayer` names another layer of the day.
   */
  async function worldviewSnapshot(candidate, gibsLayer) {
    // The snapshot is plate carrée: keep the box's degree aspect, with the
    // longer side at the size limit.
    const size = longerSideKm(snapshot.boxSizeKm) > 25 ? 2048 : 1024;
    const spanLon = Math.abs(snapshot.box.east - snapshot.box.west) || 1;
    const spanLat = Math.abs(snapshot.box.north - snapshot.box.south) || 1;
    const width = Math.max(
      1,
      Math.round(size * Math.min(1, spanLon / spanLat)),
    );
    const height = Math.max(
      1,
      Math.round(size * Math.min(1, spanLat / spanLon)),
    );
    const response = await fetchImpl(
      wvsSnapshotUrl({
        product: candidate.product,
        day: timeOf(candidate, candidate.minute),
        box: snapshot.box,
        width,
        height,
        layer: gibsLayer,
      }),
    );
    if (!response?.ok) throw new Error(`HTTP ${response?.status ?? 'error'}`);
    return response.blob();
  }

  async function exportImage(slotId = 'a') {
    const candidate = exportTarget(slotId);
    if (destroyed || !candidate || !snapshot.box || exporting.has(slotId))
      return false;
    exporting.add(slotId);
    exportError = null;
    preserveScroll(paint);
    const abort = new AbortController();
    exportAborts.add(abort);
    try {
      // A Sentinel-2 day is drawn by the layer's COG worker; the others come
      // from Worldview.
      let blob;
      const fileName = exportName(candidate);
      if (PRODUCTS[candidate.product]?.cog) {
        const bytes = await layer.exportImage(candidate, {
          signal: abort.signal,
        });
        if (!bytes) throw new Error(t('No imagery in the box'));
        blob = new Blob([bytes], { type: 'image/png' });
      } else {
        // The picture the map shows: the SHOW preset's layer, or the day's
        // own redrawn by its channel recipe, as the thumbnails are.
        const recipe = drawnRecipe(candidate.product);
        blob = await worldviewSnapshot(
          candidate,
          layerFor(recipe, candidate.product),
        );
        if (recipe?.type === 'channels')
          blob = await recolour(blob, recipe.expr);
      }
      if (destroyed) return false;
      const href = createObjectUrl(blob);
      const anchor = document.createElement('a');
      anchor.href = href;
      anchor.download = fileName;
      anchor.hidden = true;
      document.body.appendChild(anchor);
      try {
        anchor.click();
      } finally {
        anchor.remove();
        revokeObjectUrl(href);
      }
      return true;
    } catch (error) {
      if (!destroyed)
        exportError = t('Export failed · {error}', {
          error: error?.message || error,
        });
      return false;
    } finally {
      exportAborts.delete(abort);
      exporting.delete(slotId);
      if (!destroyed) preserveScroll(paint);
    }
  }

  // ---- input ------------------------------------------------------------
  /** Escape drops a pending show and clears the preview, then cancels the box tool. */
  function escape() {
    const pending = dropPendingShow();
    if (layer.clearPreview() || pending) return true;
    if (tool?.isActive()) {
      tool.cancel('escape');
      return true;
    }
    return false;
  }

  function recordDayPick(key, slot = null) {
    dayPick = { key, slot };
    dayPickNumber++;
  }

  /** Drop the day clicked while being checked; the readout paints again, so it no longer claims Escape. True when one was pending. */
  function dropPendingShow() {
    if (!pendingShow) return false;
    pendingShow = null;
    preserveScroll(paint);
    return true;
  }

  function pin(slotId, key) {
    if (!key) return;
    if (slotId === 'b' && snapshot.mode !== 'ab') return;
    exportError = null;
    dropPendingShow();
    recordDayPick(key, slotId);
    layer.toggleAssignment(slotId, key);
  }

  listen(root, 'click', (event) => {
    const target = event.target;
    const chip = target?.closest?.('.ri-chip');
    const card = target?.closest?.('.ri-card');
    if (chip && card) {
      if (!chip.disabled) pin(chip.dataset.slot, card.dataset.key);
      return;
    }
    // A day's tile shows it as A. In A / B it pins the first empty side, A
    // then B, so a satellite filter cannot take it away; with both pinned it
    // previews, and the A and B chips pick the side.
    if (card && target.closest('.ri-card-open')) {
      exportError = null;
      dropPendingShow();
      const key = card.dataset.key;
      const show = card.querySelector('.ri-chip[data-slot="a"]');
      const pins = snapshot.pins ?? {};
      const pinned = [pins.a?.key, pins.b?.key];
      if (snapshot.mode === 'ab' && show && !show.disabled) {
        if (pinned.includes(key)) return;
        const side = !pinned[0] ? 'a' : !pinned[1] ? 'b' : null;
        if (side) {
          recordDayPick(key, side);
          layer.setAssignment(side, key);
          return;
        }
      }
      if (snapshot.mode === 'ab' || !show || show.disabled) {
        recordDayPick(key);
        layer.preview(key);
        return;
      }
      const day = snapshot.candidates.find((c) => c.key === key);
      if (day?.drapable || !snapshot.shown.a) {
        recordDayPick(key, 'a');
        layer.setAssignment('a', key);
      } else {
        // Still being checked while a pass shows (pinned or previewed): it
        // stays until this day proves to have imagery (applyChanges), and a
        // day found empty drops it.
        pendingShow = {
          key,
          a: snapshot.pins.a.key,
          box: snapshot.box ? boxKey(snapshot.box) : '',
        };
        recordDayPick(key);
        layer.preview(key);
      }
      return;
    }
    if (target?.closest?.('.ri-swap') && !swap.disabled) {
      layer.swapSides?.();
      return;
    }
    const clouds = target?.closest?.('.ri-clouds');
    if (clouds) {
      if (clouds.getAttribute('aria-disabled') !== 'true')
        layer.setShowClouds?.(!snapshot.showClouds);
      return;
    }
    const unpin = target?.closest?.('.ri-unpin');
    if (unpin && !unpin.disabled) {
      dropPendingShow();
      layer.setAssignment(unpin.dataset.unpin, null);
    }
    // The layer owns the camera flight; the panel only asks.
    if (target?.closest?.('.ri-zoom-in') && !zoomIn.disabled)
      layer.zoomToFit?.();
  });

  listen(root, 'input', (event) => {
    if (event.target === opacity) layer.setAlpha(Number(opacity.value) / 100);
  });

  listen(root, 'keydown', (event) => {
    if (event.key === 'Escape') {
      // An outer handler (Context, on the way down) took this Esc already.
      if (
        !event.defaultPrevented &&
        (snapshot.preview.key ||
          snapshot.preview.pending ||
          pendingShow ||
          tool?.isActive())
      ) {
        event.preventDefault();
        escape();
      }
      return;
    }
    // On a day's row: letters pin it, arrows move to the next day. Focus can
    // rest on the row itself, where the list card puts it after a row is
    // replaced (a day found empty).
    const card =
      event.target?.closest?.('.ri-card') ??
      event.target?.closest?.('[data-list-key]')?.querySelector?.('.ri-card');
    if (!card || event.ctrlKey || event.metaKey || event.altKey) return;
    const total = snapshot.candidates.length;
    const index = snapshot.candidates.findIndex(
      (candidate) => candidate.key === card.dataset.key,
    );
    const day = snapshot.candidates[index];
    if (!day) return;
    const letter = String(event.key || '').toLowerCase();
    const slotId =
      letter === 'a' || (letter === 's' && snapshot.mode !== 'ab')
        ? 'a'
        : letter === 'b'
          ? 'b'
          : null;
    if (slotId) {
      event.preventDefault();
      if (!event.repeat && day.thumbnail?.status !== 'empty')
        pin(slotId, day.key);
      return;
    }
    const step = KEY_STEPS[event.key];
    if (!step) return;
    event.preventDefault();
    const next = Math.max(0, Math.min(total - 1, step(index, total)));
    if (next !== snapshot.focusIndex)
      recordDayPick(snapshot.candidates[next].key);
    layer.focus(next);
    void focusRow(next);
  });

  // ---- wiring -----------------------------------------------------------
  layer.setToolHandler?.(() => {
    if (tool?.isActive()) tool.cancel('layer');
  });
  /**
   * Show what the layer changed since the readout last looked: the divider's
   * place, the opacity or a thumbnail without a full render, anything else
   * with one.
   */
  function applyChanges() {
    if (destroyed) return;
    const changes =
      typeof source.takePanelChanges === 'function'
        ? source.takePanelChanges()
        : new Set(['state']);
    if (!changes?.size) return;
    const previousBox = snapshot.box;
    snapshot = source.getSnapshot();
    // Another box starts its list on the first page.
    const boxChanged =
      previousBox !== snapshot.box &&
      (previousBox ? boxKey(previousBox) : '') !==
        (snapshot.box ? boxKey(snapshot.box) : '');
    if (boxChanged) page.page = 0;
    if (boxChanged || snapshot.searching || !snapshot.enabled) dayPick = null;
    // A new START HERE that took focus (an older day joins at the end of the
    // list) turns the strip to its page, once.
    const startHere = snapshot.recommended?.key ?? null;
    if (startHere !== pagedStartHere) {
      pagedStartHere = startHere;
      const index = snapshot.focusIndex;
      if (startHere && snapshot.candidates[index]?.key === startHere)
        page.page = Math.floor(index / page.size);
    }
    if (changes.has('split')) split?.setValue(snapshot.split);
    const keys = snapshot.candidates
      .map((candidate) => candidate.key)
      .join('|');
    if (
      [...changes].some((change) => !LIGHT_CHANGES.has(change)) ||
      (changes.has('thumbnail') && keys !== stripKeys)
    )
      render();
    // A probe that emptied a day hides its card; only an unchanged strip
    // takes this in-place path, without the divider or visible range.
    else if (changes.has('alpha') || changes.has('thumbnail'))
      preserveScroll(paint);
    settlePendingShow();
  }

  /** Show the day clicked while being checked once it can drape, or drop it. */
  function settlePendingShow() {
    if (!pendingShow) return;
    const day = snapshot.candidates.find((c) => c.key === pendingShow.key);
    const status = day?.thumbnail?.status;
    if (
      !day ||
      // The arrows (or another pick) moved on to another day.
      snapshot.focus?.key !== pendingShow.key ||
      snapshot.mode === 'ab' ||
      status === 'empty' ||
      status === 'error' ||
      snapshot.pins.a.key !== pendingShow.a ||
      (snapshot.box ? boxKey(snapshot.box) : '') !== pendingShow.box
    )
      dropPendingShow();
    else if (day.drapable) {
      const { key } = pendingShow;
      // Cleared first: the assignment notifies and can come back here.
      pendingShow = null;
      // The click's pick is now A's, not the preview's it was recorded as.
      if (dayPick?.key === key && !dayPick.slot) dayPick.slot = 'a';
      layer.setAssignment('a', key);
    }
  }
  // The readout's text is translated here; show it again in a new locale.
  const offLocale = onLocaleChange(render);
  render();

  return {
    root,
    exportImage,
    update: applyChanges,
    // The box tool takes Escape first (src/app/tools.js): a pending show goes too.
    cancelPendingShow: dropPendingShow,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const abort of exportAborts) abort.abort();
      pendingShow = null;
      stopPaging();
      body.disconnect();
      offLocale();
      layer.setToolHandler?.(null);
      split?.destroy();
      split = null;
      for (const [target, type, handler, options] of listeners.splice(0))
        target.removeEventListener(type, handler, options);
      for (const image of root.querySelectorAll('.ri-thumb-img'))
        image.src = '';
      imaged.clear();
      renderVue(null, container);
      onPresence(null);
    },
  };
}
