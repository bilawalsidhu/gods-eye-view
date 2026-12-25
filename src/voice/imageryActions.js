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
  validateBox,
  tenMetreAllowed,
  boxSideKm,
  rankLatest,
  siteCloudPct,
  withinMaxCloud,
} from '../layers/recentImagery/model.js';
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
  ]);
}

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
    const sources = Object.hasOwn(SOURCE_CHIPS, args.source)
      ? SOURCE_CHIPS[args.source]
      : null;
    const proposed = box?.pin
      ? boxFromPin(box.pin.lon, box.pin.lat)
      : (box ?? layer.viewBox(viewer));
    const effective = sources ?? layer.getSnapshot().sources;
    if (!effective.s2 && !effective.hls && !effective.viirs)
      return fail(
        'SOURCES_OFF',
        'Every Recent Imagery source is off. Pick a detail level on its row, or name a source.',
      );
    if (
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
    if (!proposed || !validateBox(proposed).ok) {
      choose();
      return refused();
    }
    // A spoken search is an optical one; another kind keeps its own pins.
    const otherKind = before.kind && before.kind !== 'optical';
    if (otherKind) layer.setKind?.('optical');
    if (sources) layer.setSources(sources);
    layer.setMode?.('image');
    if (!choose()) {
      if (sources) {
        if (before.detail?.auto) layer.setParams({ detail: 'auto' });
        else layer.setSources(before.sources);
      }
      // The other kind's mode comes back with it.
      if (otherKind) layer.setKind?.(before.kind);
      else if (before.mode) layer.setMode?.(before.mode);
      return refused();
    }

    // This request owns the panel state it just set. The operator can take
    // the panel back at any moment (a new box, CLEAR, a pin, a source or mode
    // switch); from then on it is theirs and this request stops without
    // touching it. Checked in every wait and before every write.
    let owned = panelOwnershipKey(layer.getSnapshot());
    const isOurs = (snap) =>
      !offWatch.requested() && panelOwnershipKey(snap) === owned;
    const cancelOwnedSearch = () => {
      if (isOurs(layer.getSnapshot())) layer.cancelPendingSearch?.();
    };
    signal?.addEventListener?.('abort', cancelOwnedSearch, { once: true });
    stopCallerAbort = () =>
      signal?.removeEventListener?.('abort', cancelOwnedSearch);
    if (signal?.aborted) cancelOwnedSearch();
    progress('catalog', areaName || 'the view');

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
    const { eligible, best } = selectImagery(inWindow, {
      ...(range || {}),
      ...ranking,
    });
    // The before day: the best up to beforeDate, on an earlier day than the
    // after day, so the swipe always reads earlier on the left.
    const earlier =
      best && beforeRange
        ? selectImagery(
            inWindow.filter((c) => c.day < best.day),
            { ...beforeRange, ...ranking },
          ).best
        : null;
    const windowNote = 'the catalog covers the last 30 days';
    if (!best) {
      // The panel's own limit keeps days off the list this searches.
      const hidden = snapshot.maxCloud != null && snapshot.cloudHiddenCount;
      return {
        ok: true,
        action: 'find_imagery',
        count: 0,
        total: inWindow.length,
        shown: null,
        say: `No imagery matches${maxCloudPct !== null ? ` under ${maxCloudPct}% cloud` : ''} — ${windowNote}.${hidden ? ` Max cloud on the panel is ${snapshot.maxCloud}%, which hides ${hidden} more.` : ''}`,
        display: { window: windowNote },
      };
    }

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
    const describe = (candidate, slot) => {
      const product = PRODUCTS[candidate.product];
      // The figure the day was picked by: cloud over the box once measured.
      const site = siteCloudPct(candidate);
      return {
        date: candidate.day,
        source: sourceName(product, candidate.product),
        resolutionM: product?.resolutionM ?? null,
        cloudPct:
          site !== null
            ? round(site)
            : candidate.cloud
              ? round(candidate.cloud.max)
              : null,
        onMap: snapshot.shown?.[slot] === candidate.key,
        cloudWords: site !== null ? '% cloud here' : '% cloud',
      };
    };
    const { cloudWords, ...shown } = describe(best, earlier ? 'b' : 'a');
    const { cloudWords: beforeCloudWords, ...shownBefore } = earlier
      ? describe(earlier, 'a')
      : {};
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
    const daySay = (day, pct, words) =>
      `${day}${pct !== null ? `, ${pct}${words}` : ''}`;
    // The catalog stops at its record cap; say so rather than imply it is all.
    const capped = snapshot.notes?.find((note) => /truncated/i.test(note));
    const date = best.timeRange?.start || best.day;
    const say = earlier
      ? `Before: ${shownBefore.source} from ${daySay(earlier.day, shownBefore.cloudPct, beforeCloudWords)}; after: ${source} from ${daySay(best.day, cloudPct, cloudWords)}${sideBySide ? ', side by side' : ''}${onMapBoth ? noSwipe : ' — still loading'}`
      : `${source} from ${daySay(best.day, cloudPct, cloudWords)}${onMap ? '' : ' — still loading'}${beforeRange ? ` — no day earlier than it up to ${args.beforeDate} matches in the last 30 days, so it shows alone` : ''}`;
    return {
      ok: true,
      action: 'find_imagery',
      count: eligible.length,
      total: inWindow.length,
      shown,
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
        window: windowNote,
        ...(capped ? { caveat: capped } : {}),
        ...(snapshot.pins?.a?.label ? { label: snapshot.pins.a.label } : {}),
      },
    };
  } finally {
    stopCallerAbort();
    offWatch.stop();
  }
}
