import { msg } from '../i18n/index.js';
import { keepsFullLoad } from './contextNearby.js';
import {
  canPairWorldwide,
  cappedShown,
  feedTroubled,
  rowOn,
} from './layerRowState.js';

/** The layers that get a count tile, in this order: feeds not billed per request. */
export const COUNT_TILE_LAYERS = Object.freeze([
  { id: 'flights', label: msg('Flights'), icon: 'flight' },
  { id: 'satellites', label: msg('Satellites'), icon: 'satellite_alt' },
  { id: 'cctv', label: msg('Cameras'), icon: 'videocam' },
  { id: 'ais-live-vessels', label: msg('Vessels'), icon: 'directions_boat' },
  {
    id: 'local-firms',
    label: msg('Fire detections'),
    hint: msg('last 24 h'),
    windowHours: 24,
    icon: 'local_fire_department',
  },
]);
const TILE_IDS = new Set(COUNT_TILE_LAYERS.map((layer) => layer.id));

/** While enabled, satellites and a regional flights fallback count loaded items. */
export const usesLoadedCount = (id, tone) =>
  id === 'satellites' || (id === 'flights' && tone === 'fallback');

/**
 * A layer's own count when it is the whole world's, `{count, at}`: a layer
 * whose snapshot covers the world (`loadedCountArea` null, as the live source
 * contract says) reports the world's count each poll (`worldwideCount`, every
 * record before filters), newer than the worldwide summary fetched every half
 * hour. Null otherwise, while the layer counts what it
 * loaded (`usesLoadedCount`), and while it has counted nothing.
 * @param {string} id @param {string|null|undefined} tone
 * @param {{worldwideCount?: number|null, lastUpdate?: number, dataAt?: number|null, loadedCountArea?: object|null, atMs?: number}|null|undefined} stats - The layer's, while it is on.
 * @returns {{count: number, at: number|null}|null} `at` null: a snapshot of unknown time.
 */
export function ownWorldwideCount(id, tone, stats) {
  if (!stats || stats.loadedCountArea !== null || usesLoadedCount(id, tone))
    return null;
  // Following the world clock to another time, its count is that time's.
  if (Number.isFinite(stats.atMs)) return null;
  // The world's count, not what is drawn: hidden categories and contacts
  // another layer draws still count.
  const count = stats.worldwideCount;
  if (!(count > 0)) return null;
  // A snapshot of unknown time (`dataAt` null) counts at no known time: any
  // dated summary wins over it.
  if (Object.hasOwn(stats, 'dataAt') && stats.dataAt === null)
    return { count, at: null };
  if (!Number.isFinite(stats.lastUpdate)) return null;
  return { count, at: stats.lastUpdate };
}

/** A live cap and its own total describe one poll, even when its rows lack worldwide coverage. */
function selectWorldwideCount(id, tone, stats, summary) {
  if (stats?.capped && !stats.error && canPairWorldwide(stats))
    return {
      count: stats.totalCount,
      at: Number.isFinite(stats.totalCountAt)
        ? stats.totalCountAt
        : Number.isFinite(stats.lastUpdate)
          ? stats.lastUpdate
          : null,
    };
  // Otherwise use the newer of a complete snapshot and the summary.
  const own = ownWorldwideCount(id, tone, stats);
  if (!own) return summary ?? null;
  if (!summary || !Number.isFinite(summary.at)) return own;
  if (own.at === null) return summary;
  return own.at >= summary.at ? own : summary;
}

/** The worldwide count a layer's card shows at globe view; null while it counts what it loaded. `stats`: the layer's own, while it is on (`ownWorldwideCount`). */
export const worldwideCountOf = (counts, id, tone, stats = null) =>
  usesLoadedCount(id, tone)
    ? null
    : selectWorldwideCount(id, tone, stats, counts?.state?.counts?.[id]);

/** A layer that never has a count tile: hidden from Data Layers, Directions, or a source that is unavailable. */
const tileless = (row) =>
  row.showInTogglePanel === false ||
  row.id === 'directions' ||
  Boolean(row.stats?.sourceUnavailable);

function tileCount(row, { worldwide, recent, now, tone, kind }) {
  const { id, stats } = row;
  if (tileless(row)) return null;
  const on = rowOn(row);
  const live = on ? stats : null;
  const worldwideCount = selectWorldwideCount(id, tone, live, worldwide[id]);
  const kept = on ? null : recent(id, now);
  // The summary covers only the core groups. Older versions also saved
  // partial loads, so only a verified complete load outranks the summary.
  const loadWins = on
    ? usesLoadedCount(id, tone)
    : keepsFullLoad(id) && kept?.complete === true;
  const known = worldwideCount?.count > 0 && !loadWins ? worldwideCount : null;
  const remembered = known ? null : kept;
  const count = known?.count ?? remembered?.count ?? live?.count;
  if (
    !Number.isFinite(count) ||
    (count <= 0 && (!row.enabled || feedTroubled(tone))) ||
    (!known && on && kind !== 'items')
  ) {
    const core = TILE_IDS.has(id);
    if (row.lifecycleState === 'enabling' && (kind === 'items' || core))
      return { count: null, at: null, worldwide: core, pending: true };
    return null;
  }
  const stamp = known
    ? known.at
    : remembered
      ? // A source time ahead of the load (a bulletin issue time) shows its load.
        Math.min(remembered.at, remembered.seenAt)
      : // A count of marked cities does not take the detail tiles' load time.
        live?.countNoun
        ? live.lastUpdate
        : Number.isFinite(live?.lastUpdate)
          ? live.lastUpdate
          : live?.loadedAt;
  return {
    count,
    at: Number.isFinite(stamp) ? stamp : null,
    worldwide: Boolean(known),
    // A capped layer that is on shows part of its own poll's total.
    shown:
      known && live && canPairWorldwide(live)
        ? cappedShown(live, known.count)
        : null,
  };
}

const PRIORITY_COUNT_LAYERS = COUNT_TILE_LAYERS.slice(0, 3).map(({ id }) => id);

/** A layer's place among count rows: the priority layers first, then `layers` order; a layer not listed goes last. */
export function countLayerRank(id, layers = []) {
  const priority = PRIORITY_COUNT_LAYERS.indexOf(id);
  if (priority >= 0) return priority;
  const at = layers.findIndex((layer) => layer.id === id);
  return PRIORITY_COUNT_LAYERS.length + (at < 0 ? layers.length : at);
}

export const COUNT_TILE_PAGE = 4;

/** Choose the count tiles Inspect shows, including placeholders until counts arrive. */
export function selectCountTiles(
  rows,
  { worldwide, recent, now, toneOf, kindOf, settled = {}, autoRank = () => 0 },
) {
  const byId = new Map();
  for (const row of rows) {
    const { id } = row;
    const tile = tileCount(row, {
      worldwide,
      recent,
      now,
      tone: toneOf(row),
      kind: kindOf(id),
    });
    if (!tile) continue;
    const on = rowOn(row);
    byId.set(id, { id, row, ...tile, on });
  }
  // Placeholders fill the row to four; a layer the server answered is no longer pending.
  for (const { id } of COUNT_TILE_LAYERS) {
    if (byId.size >= COUNT_TILE_PAGE) break;
    const row = rows.find((candidate) => candidate.id === id);
    if (byId.has(id) || !row || rowOn(row) || tileless(row)) continue;
    byId.set(id, {
      id,
      row,
      count: null,
      at: null,
      worldwide: true,
      on: false,
      pending: !settled[id],
    });
  }
  return [...byId.values()]
    .map((tile) => ({
      tile,
      auto: tile.on ? autoRank(tile.id) : 0,
      rank: countLayerRank(tile.id, rows),
    }))
    .sort(
      (a, b) =>
        Number(b.tile.on) - Number(a.tile.on) ||
        a.auto - b.auto ||
        a.rank - b.rank,
    )
    .slice(0, COUNT_TILE_PAGE * 3)
    .map(({ tile }) => tile);
}

/** Minimum time between asks each time Inspect is shown again. */
export const LAYER_COUNTS_REFETCH_MS = 30 * 60_000;
/** Time between asks while the server reports a tile it is still filling. */
export const LAYER_COUNTS_WARM_RETRY_MS = 8_000;
/** Failed asks in a row while a tile warms before the follow-ups stop. */
export const LAYER_COUNTS_WARM_FAILURES = 3;

function setCount(counts, layerId, row) {
  const known = counts[layerId];
  if (known === row || (known?.at === row?.at && known?.count === row?.count))
    return counts;
  const next = { ...counts };
  if (row) next[layerId] = row;
  else delete next[layerId];
  return next;
}

/** Own an Inspector's count request: one per showing (at most every 30 minutes), then one every 8 s while the server is filling a tile. Hiding cancels it. */
export function createLayerCounts({
  getCounts,
  readState,
  writeState,
  readShown,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let eligible = false;
  let active = null;
  let stopped = false;
  let retryTimer = null;
  // The last answer named a tile the server is filling.
  let warming = false;
  let failures = 0;
  function clearRetry() {
    if (retryTimer === null) return;
    clearTimer(retryTimer);
    retryTimer = null;
  }
  function followUp(delayMs) {
    clearRetry();
    if (stopped) return;
    retryTimer = setTimer(() => {
      retryTimer = null;
      if (stopped || active || !eligible || !readShown()) return;
      return start();
    }, delayMs);
  }
  function ownsVisibleAttempt(attempt) {
    if (active !== attempt) return false;
    if (readShown()) return true;
    eligible = false;
    cancel();
    return false;
  }

  function cancel() {
    clearRetry();
    if (!active) return;
    const { controller, previousAttemptAt, startedAt } = active;
    active = null;
    const state = readState();
    if (state.lastAttemptAt === startedAt)
      writeState({ ...state, lastAttemptAt: previousAttemptAt });
    controller.abort();
  }

  async function ask(attempt) {
    if (!ownsVisibleAttempt(attempt)) return;
    let body;
    try {
      body = await getCounts({ signal: attempt.controller.signal });
    } catch {
      // Keep the last successful counts on a failed read.
    }
    if (!ownsVisibleAttempt(attempt)) return;
    active = null;
    const state = readState();
    if (!Array.isArray(body?.counts)) {
      // During a fill, wait 16, 32 and 64 s before ending follow-ups on the fourth failure.
      if (warming && ++failures <= LAYER_COUNTS_WARM_FAILURES)
        followUp(LAYER_COUNTS_WARM_RETRY_MS * 2 ** failures);
      else warming = false;
      return;
    }
    failures = 0;
    // Translate server observations to the display clock on receipt.
    const clockOffsetMs = Number.isFinite(body.now) ? now() - body.now : 0;
    let complete = true;
    const reported = {};
    const answered = new Set();
    for (const row of body.counts) {
      const layerId = row?.layerId;
      const count = row?.count == null ? NaN : Number(row.count);
      if (
        typeof layerId !== 'string' ||
        !layerId ||
        !Number.isFinite(count) ||
        count < 0
      ) {
        complete = false;
        continue;
      }
      if (TILE_IDS.has(layerId)) answered.add(layerId);
      if (!TILE_IDS.has(layerId) || count === 0) continue;
      const stamp = row.at == null ? null : Number(row.at);
      const at = Number.isFinite(stamp) ? stamp : null;
      reported[layerId] = {
        count,
        at: at === null ? null : at + clockOffsetMs,
      };
    }
    let counts = state.counts;
    // A complete response replaces every tile. A malformed row means only
    // named layers are updated. An undated count never replaces a dated one.
    for (const layerId of TILE_IDS) {
      const row = reported[layerId];
      if (!row && !complete) continue;
      if (row?.at === null && Number.isFinite(counts[layerId]?.at)) continue;
      counts = setCount(counts, layerId, row);
    }
    // A layer answered (zero included) is settled until the server says it is filling it.
    const settled = complete ? {} : { ...state.settled };
    for (const layerId of complete ? TILE_IDS : answered)
      settled[layerId] = true;
    if (Array.isArray(body.warming))
      for (const layerId of body.warming) delete settled[layerId];
    const before = state.settled || {};
    const settledChanged =
      Object.keys(settled).length !== Object.keys(before).length ||
      Object.keys(settled).some((layerId) => !before[layerId]);
    if (counts !== state.counts || settledChanged)
      writeState({ ...state, counts, settled });
    // Keep asking about every tile the server is filling, partial counts included.
    warming =
      Array.isArray(body.warming) &&
      body.warming.some((id) => TILE_IDS.has(id));
    if (warming) followUp(LAYER_COUNTS_WARM_RETRY_MS);
  }

  function start() {
    const state = readState();
    const startedAt = now();
    const attempt = {
      controller: new AbortController(),
      previousAttemptAt: state.lastAttemptAt,
      startedAt,
    };
    active = attempt;
    writeState({ ...state, lastAttemptAt: startedAt });
    if (active === attempt) return ask(attempt);
  }

  return {
    // The worldwide summary shows in every view, so any shown panel asks.
    update({ shown }) {
      if (stopped) return;
      const wasEligible = eligible;
      eligible = shown;
      if (!shown) return cancel();
      if (wasEligible || active) return;
      const { lastAttemptAt } = readState();
      const since = lastAttemptAt === null ? Infinity : now() - lastAttemptAt;
      // Reopening during a fill waits until the next follow-up is due.
      if (warming) {
        const waitMs = LAYER_COUNTS_WARM_RETRY_MS * 2 ** failures;
        return since >= waitMs ? start() : followUp(waitMs - since);
      }
      if (since < LAYER_COUNTS_REFETCH_MS) return;
      return start();
    },
    stop() {
      stopped = true;
      cancel();
    },
  };
}
