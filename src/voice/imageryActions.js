/**
 * `find_imagery`: search the Recent Imagery layer's own catalog for an area,
 * pick the best acquisition and show it through the layer's own selection
 * (the pinned day in IMAGE mode), so the panel, the map and the answer agree.
 *
 * The area is an area handle's bounding box, the current view, or a 10 km box
 * around a point. "This spot" arrives as that point: the runner resolves the
 * `'pointer'` sentinel through the turn's pointer snapshot (deixis.js), with
 * the same freshness and session rules as every other pointing tool. The
 * layer's box limits apply unchanged: a box it refuses is refused here with
 * the layer's own reason.
 *
 * Before and after: with `beforeDate`, the best day on or before that date and
 * earlier than the main pick is pinned in A (left of the swipe) and the main
 * pick in B (right), in the layer's A/B mode, so the two days compare side by
 * side. With no such day the main pick shows alone and the answer says so.
 *
 * `kind` and `show` name an imagery kind and a display preset by id or label.
 * On their own, with a box open in view, they switch what is open and keep the
 * box and the pins; with anything about the place, the dates or the filters they are
 * part of the search. A search with neither is optical. A preset picks its own
 * kind when no kind is named, and only a day that can make it is chosen.
 *
 * The panel is the operator's. Voice owns it only from its own box until its
 * pin shows; any hand change in between (box, pins, sources or mode) ends the
 * request without touching the panel again.
 *
 * @module voice/imageryActions
 */

import {
  PRODUCTS,
  boxCentre,
  boxFromPin,
  boxesOverlap,
  validateBox,
  tenMetreAllowed,
  boxSideKm,
  hasCloudFigure,
  parseCandidateKey,
  productKeys,
  rankLatest,
  siteCloudPct,
  withinMaxCloud,
} from '../layers/recentImagery/model.js';
import {
  canShow,
  dayOnMap,
  defaultDisplay,
  displayFor,
  displayForDay,
  displaysFor,
  imageryKinds,
  whyUnavailable,
} from '../layers/recentImagery/displays.js';
import { imageryExtensions } from '../data/imageryExtensions.js';
import { t } from '../i18n/index.js';
import {
  displacedLayerResult,
  watchExplicitLayerOff,
} from './layerActionOwnership.js';

const LAYER_ID = 'recent-imagery';
/** How long the catalog search may take before the answer says "still searching". */
const SEARCH_WAIT_MS = 20_000;
/** How long to wait for the chosen day's pixels before answering anyway. */
const DRAPE_WAIT_MS = 8_000;
/** A bound past the layer's own 3 s wait for cloud over the box. */
const SITE_CLOUD_WAIT_MS = 5_000;
const DAY_MS = 86_400_000;

const round = (value) => Math.round(value);
/** Source groups for each named voice selection. */
const SOURCE_CHIPS = Object.freeze({
  s2: { s2: true, hls: false, viirs: false },
  hls: { s2: false, hls: true, viirs: false },
  viirs: { s2: false, hls: false, viirs: true },
  any: { s2: true, hls: true, viirs: true },
});

const sourceName = (product, fallback) =>
  !product
    ? fallback
    : product.cog
      ? `${product.sensor} · ${product.resolutionM} m`
      : product.name;
/** Identity of a selection box, for telling ours from the operator's. */
const boxKey = (box) =>
  box
    ? ['west', 'south', 'east', 'north']
        .map((edge) => Number(box[edge]).toFixed(6))
        .join(',')
    : '';
/**
 * Identity of everything the operator can change on the panel: box, both
 * pins, sources and mode. Voice records it after each of its own changes;
 * any other difference means the operator took the panel back.
 */
export function panelOwnershipKey(snapshot) {
  return JSON.stringify([
    snapshot?.enabled ?? null,
    snapshot?.kind ?? null,
    boxKey(snapshot?.box),
    snapshot?.pins?.a?.key ?? null,
    snapshot?.pins?.b?.key ?? null,
    snapshot?.mode ?? null,
    snapshot?.sources ?? null,
    snapshot?.detail?.auto ?? null,
    snapshot?.show ?? null,
  ]);
}

/**
 * The snapshot with the pins the layer itself dropped put back, for the
 * ownership check: a pin kept from another box goes when the catalog answers
 * without its day, or its day is empty. A pin whose day is still listed was
 * taken off by hand.
 */
function withDroppedPins(snapshot, pins) {
  if (snapshot.searching && !snapshot.candidates?.length) return snapshot;
  const kept = { ...snapshot.pins };
  for (const slot of ['a', 'b']) {
    const key = pins?.[slot]?.key;
    const listed = snapshot.candidates?.some(
      (c) => c.key === key && c.availability !== 'empty',
    );
    if (key && !kept[slot]?.key && !listed) kept[slot] = { key };
  }
  return { ...snapshot, pins: kept };
}

const given = (value) => value !== undefined && value !== null && value !== '';
/** Whether the call says anything about the place, the dates or the filters. */
const asksForSearch = (args) =>
  [
    'areaId',
    'area',
    'center',
    'dateRange',
    'beforeDate',
    'maxCloudPct',
    'source',
  ].some((key) => given(args[key]));

const folded = (text) => String(text).trim().toLowerCase();
/** Whether `asked` is the entry's id, or its label in English or as shown. */
const isNamed = ({ id, label }, asked) =>
  [id, label, t(label)].some((name) => folded(name) === folded(asked));
const labelled = ({ id, label }) => ({ id, label });
const labelList = (entries) => entries.map(({ label }) => label).join(', ');

/**
 * The kind and the display preset a call asks for.
 * @param {{kind?: string, show?: string}} args
 * @param {string[]} preferred Kinds to look for the preset in first when the
 *   call names no kind; the first is also the kind when it names no preset.
 * @returns {{kind: {id: string, label: string}, display: object | null} |
 *   {field: 'kind' | 'show', allowed: string[], error: string}}
 */
function resolveLook(args, preferred) {
  const kinds = imageryKinds();
  const kindById = (id) => kinds.find((kind) => kind.id === id);
  const asked = given(args.kind)
    ? kinds.find((kind) => isNamed(kind, args.kind))
    : null;
  if (given(args.kind) && !asked)
    return {
      field: 'kind',
      allowed: kinds.map((kind) => kind.id),
      error: `Unknown imagery kind "${args.kind}". Available: ${labelList(kinds)}.`,
    };
  if (!given(args.show))
    return { kind: asked ?? kindById(preferred[0]), display: null };

  const offered = asked ? displaysFor(asked.id) : imageryExtensions().displays;
  const named = offered.filter((display) => isNamed(display, args.show));
  if (!named.length)
    return {
      field: 'show',
      allowed: offered.map((display) => display.id),
      error: offered.length
        ? `Unknown display preset "${args.show}"${asked ? ` for ${asked.label}` : ''}. Available: ${labelList(offered)}.`
        : `There are no display presets${asked ? ` for ${asked.label}` : ''} here.`,
    };
  const owners = kinds.filter((kind) =>
    named.some((display) => display.kinds.includes(kind.id)),
  );
  const kind =
    asked ??
    preferred
      .map((id) => owners.find((owner) => owner.id === id))
      .find(Boolean) ??
    (owners.length === 1 ? owners[0] : null);
  if (!kind)
    return {
      field: 'kind',
      allowed: owners.map((owner) => owner.id),
      error: `"${args.show}" is a preset of more than one kind: ${labelList(owners)}. Name the kind.`,
    };
  const fits = named.filter((display) => display.kinds.includes(kind.id));
  return {
    kind,
    display:
      fits.find((display) => folded(display.id) === folded(args.show)) ??
      fits[0],
  };
}

/** The preset a day draws with now, or null when it draws its own tile. */
const drawnDisplay = (snapshot, productKey) =>
  displayForDay(
    displayFor(snapshot.show) ?? defaultDisplay(snapshot.kind ?? 'optical'),
    productKey,
  );
/** The day the map shows or is about to. */
const dayComing = (snapshot) =>
  dayOnMap(snapshot) ||
  snapshot.pins?.a?.key ||
  snapshot.preview?.pending ||
  snapshot.recommended?.key ||
  null;

/**
 * Parse `dateRange` into epoch-ms bounds. Accepts `{from, to}` ISO dates or
 * `{days}` (the last N days).
 * @returns {{from: number, to: number}|null|{error: string}}
 */
export function imageryDateRange(dateRange, now = Date.now()) {
  if (!dateRange || typeof dateRange !== 'object') return null;
  if (Number.isFinite(Number(dateRange.days)) && Number(dateRange.days) > 0)
    return { from: now - Number(dateRange.days) * DAY_MS, to: now };
  const from = dateRange.from ? Date.parse(dateRange.from) : -Infinity;
  // A bare end date means the whole of that day.
  const to = dateRange.to
    ? Date.parse(dateRange.to) +
      (/^\d{4}-\d{2}-\d{2}$/.test(dateRange.to) ? DAY_MS - 1 : 0)
    : now;
  if (Number.isNaN(from) || Number.isNaN(to))
    return { error: 'dateRange needs ISO dates (YYYY-MM-DD) or days.' };
  return { from, to };
}

/**
 * The candidates that satisfy the filters, ranked by the layer's own rule
 * (coverage, then clear sky, then newest).
 * @param {Array<object>} candidates Layer snapshot candidates.
 * @param {{from?: number, to?: number, maxCloudPct?: number|null, truncated?: boolean, tenMetre?: 'near' | 'prefer'}} filters
 */
export function selectImagery(
  candidates,
  {
    from = -Infinity,
    to = Infinity,
    maxCloudPct = null,
    truncated = false,
    tenMetre = 'near',
  } = {},
) {
  // Compared as UTC days: an acquisition belongs to the day it was taken.
  const dayOf = (ms) =>
    Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
  const first = dayOf(from);
  const last = dayOf(to);
  const inRange = (candidate) =>
    (!first || candidate.day >= first) && (!last || candidate.day <= last);
  const cloudOk = (candidate) => withinMaxCloud(candidate, maxCloudPct);
  const eligible = (candidates || []).filter(
    (c) => c.availability !== 'empty' && inRange(c) && cloudOk(c),
  );
  const ranked = rankLatest(eligible, {
    maxCloud: maxCloudPct ?? undefined,
    truncated,
    tenMetre,
  });
  return { eligible, best: ranked.candidate, reason: ranked.reason };
}

/** Wait until `test(snapshot)` holds, the time runs out, or the turn is superseded. */
function waitFor(layer, test, { timeoutMs, isCurrent }) {
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    let unsubscribe = () => {};
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(poll);
      unsubscribe();
      resolve(value);
    };
    const check = () => {
      if (!isCurrent()) return finish('cancelled');
      const snapshot = layer.getSnapshot();
      if (test(snapshot)) finish('ready');
    };
    unsubscribe = layer.subscribe?.(check) || (() => {});
    const poll = setInterval(check, 250);
    timer = setTimeout(() => finish('timeout'), timeoutMs);
    check();
  });
}

/**
 * Run one `find_imagery` call.
 * @param {object} deps
 * @param {object} deps.dataManager
 * @param {object} deps.viewer
 * @param {(areaId: string) => object|null} deps.getArea Stored area by id.
 * @param {(enabled: boolean) => Promise<object>} deps.enableLayer set_layer_visibility for the layer.
 * @param {(step: string, label?: string) => void} [deps.progress] Step reports.
 * @param {object} args Tool arguments; `center` ({lat, lon}) is the resolved
 *   pointer, never a model argument.
 * @param {{isCurrent?: () => boolean, signal?: AbortSignal}} [options]
 */
export async function findImagery(
  {
    dataManager,
    viewer,
    getArea,
    enableLayer,
    progress = () => {},
    now = () => Date.now(),
  },
  args = {},
  { isCurrent = () => true, signal = null } = {},
) {
  const fail = (code, error, extra = {}) => ({
    ok: false,
    action: 'find_imagery',
    code,
    error,
    ...extra,
  });
  const current = () => !signal?.aborted && isCurrent();
  const layer = dataManager?.layers?.get(LAYER_ID)?.module;
  if (!layer?.setBox || !layer?.getSnapshot)
    return fail(
      'LAYER_UNAVAILABLE',
      'The Recent Imagery layer is not available.',
    );

  const range = imageryDateRange(args.dateRange, now());
  if (range?.error) return fail('BAD_VALUE', range.error);
  if (
    args.beforeDate !== undefined &&
    args.beforeDate !== null &&
    !(
      /^\d{4}-\d{2}-\d{2}$/.test(String(args.beforeDate)) &&
      Number.isFinite(Date.parse(args.beforeDate))
    )
  )
    return fail('BAD_VALUE', 'beforeDate needs an ISO date (YYYY-MM-DD).');
  const beforeRange = args.beforeDate
    ? imageryDateRange({ to: args.beforeDate }, now())
    : null;
  const maxCloudPct =
    args.maxCloudPct === undefined || args.maxCloudPct === null
      ? null
      : Math.max(0, Math.min(100, Number(args.maxCloudPct)));
  if (maxCloudPct !== null && !Number.isFinite(maxCloudPct))
    return fail('BAD_VALUE', 'maxCloudPct must be 0–100.');

  const lookAsked = given(args.kind) || given(args.show);
  const open = layer.getSnapshot();
  const openKind = open.kind ?? 'optical';
  // Nothing but a kind or a preset, with a box open: switch what is open. A box
  // left behind by a camera that moved away is not "here": the view is searched.
  const inView = layer.viewBox?.(viewer);
  const switchOnly =
    lookAsked &&
    Boolean(open.box) &&
    (!inView || boxesOverlap(open.box, inView)) &&
    dataManager.isEnabled?.(LAYER_ID) === true &&
    !asksForSearch(args);
  const look = resolveLook(
    args,
    switchOnly ? [openKind] : ['optical', openKind],
  );
  if (look.error)
    return fail('BAD_VALUE', look.error, {
      field: look.field,
      allowed: look.allowed,
    });
  const { kind, display } = look;
  const optical = kind.id === 'optical';
  // The sources are optical ones; another kind's are always on.
  if (!optical && given(args.source) && args.source !== 'any')
    return fail(
      'BAD_VALUE',
      `source names an optical source. Leave it out for ${kind.label}.`,
      { field: 'source', allowed: ['any'] },
    );

  // The area, resolved before anything changes on screen.
  const center =
    Number.isFinite(args.center?.lat) && Number.isFinite(args.center?.lon)
      ? { lat: args.center.lat, lon: args.center.lon }
      : null;
  const where = args.areaId ? 'area' : center ? 'point' : 'view';
  // An unresolved sentinel never searches the view in its place.
  if (!args.areaId && !center && args.area === 'pointer')
    return fail('NO_POINTER', 'Point at the spot on the map first.');
  let box = null;
  let areaName = null;
  if (where === 'area') {
    const record = getArea(args.areaId);
    if (!record)
      return fail(
        'AREA_UNKNOWN',
        `No area "${args.areaId}" on this page — call resolve_area again.`,
      );
    const [west, south, east, north] = record.bbox;
    // 30 m pixels over a landmark-sized area show a handful of blobs: a small
    // area gets the layer's own 10 km box around its centre instead.
    // west > east is the short arc across the date line. The layer's helpers
    // measure and centre it.
    const { width, height } = boxSideKm({ west, south, east, north });
    const small = width < 5 && height < 5;
    box = small
      ? { pin: boxCentre({ west, south, east, north }) }
      : { west, south, east, north };
    areaName = record.name;
  } else if (where === 'point') {
    box = { pin: center };
    areaName = args.centerLabel
      ? String(args.centerLabel)
      : 'the spot under the pointer';
  }

  if (!current())
    return fail('CANCELLED', 'This request was superseded.', {
      cancelled: true,
    });

  const offWatch = watchExplicitLayerOff(dataManager, LAYER_ID);
  let stopCallerAbort = () => {};
  const displaced = () =>
    offWatch.requested()
      ? displacedLayerResult(
          dataManager,
          LAYER_ID,
          'find_imagery',
          'Recent Imagery was turned off while I searched, so I left it off and discarded the result.',
        )
      : fail(
          'DISPLACED',
          'The imagery panel was changed by hand while I searched, so I left it as it is.',
          { cancelled: true, ...(areaName ? { area: areaName } : {}) },
        );
  try {
    const sources =
      optical && Object.hasOwn(SOURCE_CHIPS, args.source)
        ? SOURCE_CHIPS[args.source]
        : null;
    const proposed = switchOnly
      ? open.box
      : box?.pin
        ? boxFromPin(box.pin.lon, box.pin.lat)
        : (box ?? layer.viewBox(viewer));
    const effective = sources ?? open.sources;
    // The optical limits, for a search that is about to run.
    const checked = optical && !(switchOnly && openKind === 'optical');
    if (checked && !effective.s2 && !effective.hls && !effective.viirs)
      return fail(
        'SOURCES_OFF',
        'Every Recent Imagery source is off. Pick a detail level on its row, or name a source.',
      );
    if (
      checked &&
      effective.s2 &&
      !effective.hls &&
      !effective.viirs &&
      proposed &&
      validateBox(proposed).ok &&
      !tenMetreAllowed(proposed)
    ) {
      return fail(
        'TEN_METRE_TOO_LARGE',
        '10 m imagery needs an area up to 200 km across. Zoom in or pick a smaller area.',
        areaName ? { area: areaName } : {},
      );
    }
    if (!dataManager.isEnabled?.(LAYER_ID)) {
      const enabled = await enableLayer(true);
      if (offWatch.requested()) return displaced();
      if (!current())
        return fail('CANCELLED', 'This request was superseded.', {
          cancelled: true,
        });
      if (enabled?.ok === false)
        return fail(
          'LAYER_OFF',
          enabled.error || 'Recent Imagery could not be turned on.',
        );
    }

    // The operator's own settings, put back if the box is refused.
    const before = layer.getSnapshot();
    const choose = () =>
      box?.pin
        ? layer.boxFromPinAt(box.pin.lon, box.pin.lat)
        : box
          ? layer.setBox(box)
          : layer.useCurrentView(viewer);
    const refused = () =>
      fail(
        'BOX_REFUSED',
        (layer.getSnapshot().boxError || 'That area cannot be searched.') +
          '. Zoom in or pick a smaller area.',
        areaName ? { area: areaName } : {},
      );
    if (!switchOnly && (!proposed || !validateBox(proposed).ok)) {
      choose();
      return refused();
    }

    const windowNote = 'the catalog covers the last 30 days';
    // A kind of hourly pictures lists hours, not the 30 days.
    const windowed = !productKeys(kind.id).every((key) => PRODUCTS[key].frames);
    /** The kind and the preset the map shows now, for the answer. */
    const lookNow = (snap, productKey) => {
      const drawn = productKey ? drawnDisplay(snap, productKey) : null;
      const kinds = imageryKinds();
      const shownKind = kinds.find(({ id }) => id === (snap.kind ?? 'optical'));
      return {
        ...(shownKind && (lookAsked || kinds.length > 1)
          ? { kind: labelled(shownKind) }
          : {}),
        ...(drawn ? { show: labelled(drawn) } : {}),
      };
    };
    /** " (Optical, NDVI)", in an answer to a call that asked for a look. */
    const lookSay = ({ kind: shownKind, show }) =>
      lookAsked ? ` (${labelList([shownKind, show].filter(Boolean))})` : '';
    const describe = (candidate, slot, snap) => {
      const product = PRODUCTS[candidate.product];
      // The figure the day was picked by: cloud over the box once measured.
      const site = siteCloudPct(candidate);
      const figure = !hasCloudFigure(candidate.product)
        ? null
        : (site ?? candidate.cloud?.max ?? null);
      return {
        date: candidate.day,
        source: sourceName(product, candidate.product),
        resolutionM: product?.resolutionM ?? null,
        cloudPct: figure === null ? null : round(figure),
        onMap: snap.shown?.[slot] === candidate.key,
        cloudWords: site !== null ? '% cloud here' : '% cloud',
      };
    };
    const daySay = (day, pct, words) =>
      `${day}${pct !== null ? `, ${pct}${words}` : ''}`;
    /** The refusal of a preset, with the SHOW row's own reason. */
    const showRefused = (productKey, what) => {
      const why = whyUnavailable(display, productKey);
      const reason = (
        why?.hint ||
        why?.text ||
        'this day cannot make it'
      ).replace(/\.$/, '');
      const snap = layer.getSnapshot();
      return fail(
        'SHOW_UNAVAILABLE',
        `${what} show ${display.label}: ${reason}.`,
        {
          reason,
          ...lookNow(snap, parseCandidateKey(dayComing(snap))?.product),
          ...(areaName ? { area: areaName } : {}),
        },
      );
    };
    const cannotShow = (key) => {
      const product = parseCandidateKey(key)?.product;
      return Boolean(display && product && !canShow(display, product));
    };

    const kindChanges = (before.kind ?? 'optical') !== kind.id;
    // The day on screen cannot make the preset: say why and change nothing.
    if (switchOnly && !kindChanges && cannotShow(dayComing(before))) {
      const { product, day } = parseCandidateKey(dayComing(before));
      return showRefused(product, `The ${day} day cannot`);
    }
    // Another kind keeps its own pins and settings while it is off screen.
    if (kindChanges) layer.setKind?.(kind.id);
    const arrived = layer.getSnapshot();
    /** Everything this request set, back as it was; the kind goes last. */
    const restore = () => {
      if (sources) {
        if (before.detail?.auto) layer.setParams({ detail: 'auto' });
        else layer.setSources(before.sources);
      }
      if (display) layer.setShow?.(arrived.show ?? '');
      if (!switchOnly && arrived.mode) layer.setMode?.(arrived.mode);
      if (kindChanges) layer.setKind?.(before.kind ?? 'optical');
    };
    if (sources) layer.setSources(sources);
    if (display) layer.setShow?.(display.id);
    if (!switchOnly) {
      layer.setMode?.('image');
      if (!choose()) {
        restore();
        return refused();
      }
    }

    // This request owns the panel state it just set. The operator can take
    // the panel back at any moment (a new box, CLEAR, a pin, a source or mode
    // switch); from then on it is theirs and this request stops without
    // touching it. Checked in every wait and before every write.
    const taken = layer.getSnapshot();
    let owned = panelOwnershipKey(taken);
    const isOurs = (snap) =>
      !offWatch.requested() &&
      (panelOwnershipKey(snap) === owned ||
        panelOwnershipKey(withDroppedPins(snap, taken.pins)) === owned);
    const cancelOwnedSearch = () => {
      if (isOurs(layer.getSnapshot())) layer.cancelPendingSearch?.();
    };
    // A search that was already running is not this request's to cancel.
    if (!switchOnly || kindChanges)
      signal?.addEventListener?.('abort', cancelOwnedSearch, { once: true });
    stopCallerAbort = () =>
      signal?.removeEventListener?.('abort', cancelOwnedSearch);
    if (signal?.aborted && (!switchOnly || kindChanges)) cancelOwnedSearch();
    if (!switchOnly) progress('catalog', areaName || 'the view');
    else if (kindChanges) progress('catalog');

    const searched = await waitFor(
      layer,
      (snap) => !snap.searching || !isOurs(snap),
      { timeoutMs: SEARCH_WAIT_MS, isCurrent: current },
    );
    if (searched === 'cancelled')
      return fail('CANCELLED', 'This request was superseded.', {
        cancelled: true,
      });
    let snapshot = layer.getSnapshot();
    if (!isOurs(snapshot)) return displaced();
    if (searched === 'timeout' || snapshot.searching)
      return fail(
        'SEARCH_TIMEOUT',
        'The imagery catalog is slow — the panel will fill in when it answers.',
      );
    if (snapshot.error && !snapshot.candidates.length)
      return fail('CATALOG_UNAVAILABLE', snapshot.error);
    // 10 m days are picked by the cloud over the box, as START HERE picks
    // them: wait while it is measured (the layer ends that wait in 3 s).
    if (snapshot.siteWaiting) {
      const measured = await waitFor(
        layer,
        (snap) => !snap.siteWaiting || !isOurs(snap),
        { timeoutMs: SITE_CLOUD_WAIT_MS, isCurrent: current },
      );
      if (measured === 'cancelled')
        return fail('CANCELLED', 'This request was superseded.', {
          cancelled: true,
        });
      snapshot = layer.getSnapshot();
      if (!isOurs(snapshot)) return displaced();
    }

    // Voice keeps to the catalog window: the panel's older clear days stay out.
    const inWindow = snapshot.candidates.filter((c) => !c.older);
    const ranking = {
      maxCloudPct,
      truncated: snapshot.notes?.some((note) => /truncated/i.test(note)),
      tenMetre: snapshot.detail?.prefer10m ? 'prefer' : 'near',
    };
    const noImagery = (total) => {
      // The panel's own limit keeps days off the list this searches.
      const hidden = snapshot.maxCloud != null && snapshot.cloudHiddenCount;
      const clouded =
        maxCloudPct !== null && productKeys(kind.id).some(hasCloudFigure);
      const nowShown = lookNow(snapshot, null);
      return {
        ok: true,
        action: 'find_imagery',
        count: 0,
        total,
        shown: null,
        ...nowShown,
        say: `No imagery matches${clouded ? ` under ${maxCloudPct}% cloud` : ''}${lookSay(nowShown)}${windowed ? ` — ${windowNote}` : ''}.${hidden ? ` Max cloud on the panel is ${snapshot.maxCloud}%, which hides ${hidden} more.` : ''}`,
        display: windowed ? { window: windowNote } : {},
      };
    };

    if (switchOnly) {
      const pinned = snapshot.pins?.a?.key ?? null;
      const wrongDay = cannotShow(dayComing(snapshot));
      if (wrongDay && (!kindChanges || pinned)) {
        const { product, day } = parseCandidateKey(dayComing(snapshot));
        restore();
        return showRefused(
          product,
          `The ${day} day${kindChanges ? ` pinned in ${kind.label}` : ''} cannot`,
        );
      }
      // The new kind's own search: any of its days may be chosen.
      if (wrongDay) {
        const { best: other } = selectImagery(
          inWindow.filter((c) => !cannotShow(c.key)),
          ranking,
        );
        if (!other) {
          const { product } = parseCandidateKey(dayComing(snapshot));
          restore();
          return showRefused(product, `No ${kind.label} day found here can`);
        }
        layer.setAssignment('a', other.key);
        owned = panelOwnershipKey(layer.getSnapshot());
      }
      if (!dayComing(layer.getSnapshot())) return noImagery(0);
      progress('drape');
      const besides = (snap) =>
        snap.mode === 'ab' ? (snap.pins?.b?.key ?? null) : null;
      const drawn = await waitFor(
        layer,
        (snap) =>
          !isOurs(snap) ||
          (Boolean(dayOnMap(snap)) &&
            (!snap.pins?.a?.key || snap.shown?.a === snap.pins.a.key) &&
            (!besides(snap) || snap.shown?.b === besides(snap))),
        { timeoutMs: DRAPE_WAIT_MS, isCurrent: current },
      );
      if (drawn === 'cancelled')
        return fail('CANCELLED', 'This request was superseded.', {
          cancelled: true,
        });
      snapshot = layer.getSnapshot();
      if (!isOurs(snapshot)) return displaced();
      const key = snapshot.pins?.a?.key ?? dayComing(snapshot);
      if (!key) return noImagery(0);
      const dayOf = (dayKey) =>
        snapshot.candidates.find((c) => c.key === dayKey) ?? {
          ...parseCandidateKey(dayKey),
          key: dayKey,
        };
      const day = dayOf(key);
      const slot = snapshot.shown?.b === key ? 'b' : 'a';
      const { cloudWords, ...shown } = describe(day, slot, snapshot);
      const nowShown = lookNow(snapshot, day.product);
      // A / B: the other day draws the same preset only if it can make it.
      const otherKey = besides(snapshot);
      const other = otherKey ? dayOf(otherKey) : null;
      const otherShown = other ? lookNow(snapshot, other.product).show : null;
      return {
        ok: true,
        action: 'find_imagery',
        shown,
        ...nowShown,
        ...(other
          ? {
              beside: {
                date: other.day,
                ...(otherShown && { show: otherShown }),
              },
            }
          : {}),
        say: `${shown.source} from ${daySay(day.day, shown.cloudPct, cloudWords)}${lookSay(nowShown)}${other ? `, beside ${other.day}${otherShown && otherShown.id !== nowShown.show?.id ? ` in ${otherShown.label}` : ''}` : ''}${shown.onMap ? '' : ' — still loading'}`,
        display: { acquired: day.timeRange?.start || day.day },
      };
    }

    const found = selectImagery(inWindow, { ...(range || {}), ...ranking });
    // Only a day that can make the asked preset is chosen.
    const usable = display
      ? inWindow.filter((c) => canShow(display, c.product))
      : inWindow;
    const { eligible, best } = display
      ? selectImagery(usable, { ...(range || {}), ...ranking })
      : found;
    // The before day: the best up to beforeDate, on an earlier day than the
    // after day, so the swipe always reads earlier on the left.
    const earlier =
      best && beforeRange
        ? selectImagery(
            usable.filter((c) => c.day < best.day),
            { ...beforeRange, ...ranking },
          ).best
        : null;
    if (!best && found.best) {
      // The best day still opens, with the preset it had.
      layer.setShow?.(arrived.show ?? '');
      layer.setAssignment('a', found.best.key);
      const refusal = showRefused(
        found.best.product,
        `No ${kind.label} day found here can`,
      );
      refusal.error += ` The best day, ${found.best.day}, is open without it.`;
      return refusal;
    }
    if (!best) return noImagery(inWindow.length);

    // Re-checked at the commit: the candidate list must still be this box's.
    if (!current())
      return fail('CANCELLED', 'This request was superseded.', {
        cancelled: true,
      });
    if (!isOurs(layer.getSnapshot())) return displaced();
    // Slot by day: the after day is A alone, or B beside the before day in A.
    const pins = earlier ? { a: earlier, b: best } : { a: best, b: null };
    const pin = (slot, candidate) =>
      layer.setAssignment(slot, candidate.key) ||
      layer.getSnapshot().pins?.[slot]?.key === candidate.key;
    const prior = layer.getSnapshot();
    if (earlier) layer.setMode?.('ab');
    const rejected = [pins.a, pins.b].find(
      (candidate, index) => candidate && !pin(index ? 'b' : 'a', candidate),
    );
    if (rejected && earlier) {
      // Half a pair is not left behind: A and the mode go back as they were.
      layer.setAssignment('a', prior.pins?.a?.key ?? null);
      if (prior.pins?.b?.key) layer.setAssignment('b', prior.pins.b.key);
      if (prior.mode) layer.setMode?.(prior.mode);
    }
    owned = panelOwnershipKey(layer.getSnapshot());
    if (rejected)
      return fail(
        'PIN_REJECTED',
        `The ${rejected.day} acquisition could not be shown — it has no pixels over this area.`,
      );
    const pinIsOurs = (snap) =>
      isOurs(snap) &&
      snap.pins?.a?.key === pins.a.key &&
      (!pins.b || snap.pins?.b?.key === pins.b.key);
    progress('drape', earlier ? `${earlier.day} → ${best.day}` : best.day);
    // Two days also wait for the swipe: the layer's comparison starts once
    // both drape, or reports why it cannot (suspended, or its error).
    const settled = (snap) =>
      snap.shown?.a === pins.a.key &&
      (!pins.b ||
        (snap.shown?.b === pins.b.key &&
          Boolean(
            snap.comparison?.active || snap.comparison?.suspended || snap.error,
          )));
    const draped = await waitFor(
      layer,
      (snap) => settled(snap) || !pinIsOurs(snap),
      { timeoutMs: DRAPE_WAIT_MS, isCurrent: current },
    );
    if (draped === 'cancelled')
      return fail('CANCELLED', 'This request was superseded.', {
        cancelled: true,
      });
    snapshot = layer.getSnapshot();
    // A pin the operator replaced, or the layer dropped as empty, is not "still
    // loading" — it is not ours any more.
    if (!pinIsOurs(snapshot)) return displaced();
    const { cloudWords, ...shown } = describe(
      best,
      earlier ? 'b' : 'a',
      snapshot,
    );
    const { cloudWords: beforeCloudWords, ...shownBefore } = earlier
      ? describe(earlier, 'a', snapshot)
      : {};
    const nowShown = lookNow(snapshot, best.product);
    const { source, cloudPct, onMap } = shown;
    const onMapBoth = onMap && (!earlier || shownBefore.onMap);
    // Both days on the map do not make a swipe: the layer may have no
    // comparison here (no globe map, or the Esri map is unavailable).
    const sideBySide = earlier ? snapshot.comparison?.active === true : null;
    // Not showing only for a reason the layer gives; otherwise it is starting.
    const swipeRefused = Boolean(
      snapshot.comparison?.suspended || snapshot.error,
    );
    const noSwipe =
      onMapBoth && !sideBySide
        ? swipeRefused
          ? ` — both are pinned, but the swipe is not showing${snapshot.error ? ` (${snapshot.error})` : ''}`
          : ' — the swipe is still loading'
        : '';
    // No limit is claimed for days that carry no cloud figure.
    const cloudNote =
      maxCloudPct !== null && !hasCloudFigure(best.product)
        ? ' — these days carry no cloud figure, so the cloud limit was not applied'
        : '';
    // The catalog stops at its record cap; say so rather than imply it is all.
    const capped = snapshot.notes?.find((note) => /truncated/i.test(note));
    const date = best.timeRange?.start || best.day;
    const say = earlier
      ? `Before: ${shownBefore.source} from ${daySay(earlier.day, shownBefore.cloudPct, beforeCloudWords)}; after: ${source} from ${daySay(best.day, cloudPct, cloudWords)}${sideBySide ? ', side by side' : ''}${lookSay(nowShown)}${onMapBoth ? noSwipe : ' — still loading'}${cloudNote}`
      : `${source} from ${daySay(best.day, cloudPct, cloudWords)}${lookSay(nowShown)}${onMap ? '' : ' — still loading'}${cloudNote}${beforeRange ? ` — no day earlier than it up to ${args.beforeDate} matches in the last 30 days, so it shows alone` : ''}`;
    return {
      ok: true,
      action: 'find_imagery',
      count: eligible.length,
      total: inWindow.length,
      shown,
      ...nowShown,
      ...(beforeRange
        ? {
            before: earlier ? shownBefore : null,
            sideBySide: Boolean(sideBySide),
          }
        : {}),
      ...(areaName ? { area: areaName } : {}),
      say,
      display: {
        acquired: date,
        ...(windowed ? { window: windowNote } : {}),
        ...(capped ? { caveat: capped } : {}),
        ...(snapshot.pins?.a?.label ? { label: snapshot.pins.a.label } : {}),
      },
    };
  } finally {
    stopCallerAbort();
    offWatch.stop();
  }
}
