/**
 * Shared layer snapshot envelope for voice and HUD answers.
 *
 * Data Layers chips, `analyst_query`, `get_current_view_state`, and the HUD
 * summary must all name the same feed-state. This module is the one envelope:
 * it classifies `getStats()` through `layerFeedState` and stamps the result
 * so a stale or degraded feed cannot be narrated as live. Cesium-free so the
 * HUD summary proxy can import it from Node.
 *
 * @module data/layerSnapshot
 */

import { keySetupRequirementEnvVars } from '../keySetupCore.mjs';
import { layerFeedState } from './feedState.js';
import { layerDataAgeMs } from '../time/ageUnit.js';

/** English key guidance for a layer waiting on any of its keys. */
function keyBlockedText(ids) {
  const envVars = [ids]
    .flat()
    .map((id) => (id ? keySetupRequirementEnvVars(id) : null))
    .filter(Boolean);
  return envVars.length
    ? `key required: add ${envVars.join(' or ')} in Provider Settings`
    : 'key required: add a provider key in Provider Settings';
}

/**
 * How many items a layer holds, for voice, the HUD and the world packet:
 * null for a layer of map pictures (`pictureOnly`), which has none to count.
 * @param {object|null} [stats] Layer getStats() result.
 * @returns {number|null}
 */
export function layerItemCount(stats) {
  if (stats?.pictureOnly) return null;
  const count = Number(stats?.count);
  return Number.isFinite(count) ? count : 0;
}

/** Feed states the Data Layers chips and voice/HUD provenance share. */
export const LAYER_FEED_STATES = Object.freeze([
  'nominal',
  'loading',
  'degraded',
  'stale',
  'partial',
  'fallback',
  'unavailable',
]);

/** Snapshot feed-state including a disabled layer. */
export const SNAPSHOT_FEED_STATES = Object.freeze([
  ...LAYER_FEED_STATES,
  'off',
]);

/**
 * Lower rank is more severe. Voice/HUD `overall` is the worst queried state
 * so a mixed roster cannot hide an unavailable or stale feed behind a nominal
 * neighbour.
 */
export const FEED_STATE_SEVERITY = Object.freeze({
  unavailable: 0,
  loading: 1,
  degraded: 2,
  stale: 3,
  fallback: 4,
  partial: 5,
  nominal: 6,
  off: 7,
});

function snapshotError(stats) {
  const err = stats?.error || stats?.lastError || stats?.managerRefreshError;
  if (err == null || err === '') return null;
  return err instanceof Error ? err.message : String(err);
}

/**
 * Age of a lastUpdate timestamp in whole seconds.
 * @param {number|null|undefined} lastUpdate Epoch ms.
 * @param {number} [now=Date.now()] Clock for tests.
 * @returns {number|null} Non-negative seconds, or null when unknown.
 */
export function snapshotAgeSec(lastUpdate, now = Date.now()) {
  const stamp = Number(lastUpdate);
  if (!Number.isFinite(stamp) || stamp <= 0) return null;
  return Math.max(0, Math.floor((now - stamp) / 1000));
}

/** Whole seconds of `layerDataAgeMs`, or null. */
function dataAgeSec(stats, now) {
  const ms = layerDataAgeMs(stats, now);
  return ms === null ? null : Math.floor(ms / 1000);
}

/** `snapshotAgeLabel` for the data's age by the shared rule. */
function dataAgeLabel(stats, now) {
  const sec = dataAgeSec(stats, now);
  return sec === null ? null : snapshotAgeLabel(now - sec * 1000, now);
}

/**
 * Compact age label matching the Data Layers meta line.
 * @param {number|null|undefined} lastUpdate Epoch ms.
 * @param {number} [now=Date.now()] Clock for tests.
 * @returns {string|null} `just now` / `12s ago` / `4m ago` / `2h ago`.
 */
export function snapshotAgeLabel(lastUpdate, now = Date.now()) {
  const sec = snapshotAgeSec(lastUpdate, now);
  if (sec === null) return null;
  if (sec < 5) return 'just now';
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  return `${Math.floor(sec / 3600)}h ago`;
}

/**
 * Pick the most severe feed-state from a list.
 * @param {Iterable<string|null|undefined>} states Feed-state strings.
 * @returns {'nominal'|'loading'|'degraded'|'stale'|'partial'|'fallback'|'unavailable'|'off'|null}
 */
export function worstFeedState(states) {
  let worst = null;
  let worstRank = Number.POSITIVE_INFINITY;
  for (const state of states || []) {
    if (!Object.hasOwn(FEED_STATE_SEVERITY, state)) continue;
    const rank = FEED_STATE_SEVERITY[state];
    if (rank < worstRank) {
      worst = state;
      worstRank = rank;
    }
  }
  return worst;
}

/**
 * One honest layer snapshot for voice/HUD narration.
 *
 * Disabled layers report `feedState: 'off'` — the same reading the chips use —
 * even if leftover stats would otherwise classify as stale. Counts and errors
 * still travel so a disabled layer with a last-known error is inspectable.
 *
 * @param {object} [layer] `DataLayerManager.getAll()` projection, or a layer-like
 *   object with `id`, `enabled`, `stats`, and optional `source`/`name`.
 * @param {{ now?: number }} [options]
 * @returns {{
 *   id: string|null,
 *   name: string|null,
 *   enabled: boolean,
 *   feedState: string,
 *   source: string|null,
 *   count: number|null,
 *   lastUpdate: number|null,
 *   ageSec: number|null,
 *   ageLabel: string|null,
 *   error: string|null,
 * }}
 */
export function layerSnapshot(layer = {}, { now = Date.now() } = {}) {
  const stats = (layer && typeof layer.stats === 'object' && layer.stats) || {};
  const source = String(stats.source || layer.source || '').trim() || null;
  const enabled = Boolean(layer.enabled);
  const count = layerItemCount(stats);
  const lastUpdate = Number.isFinite(Number(stats.lastUpdate))
    ? Number(stats.lastUpdate)
    : null;
  // A layer whose every network waits on a key has no feed yet: voice and
  // the HUD say so instead of narrating zero records as nominal. A model
  // field on the map (`fieldShown`) is a feed; the key guidance stays the
  // error, for the stations.
  const keyWaiting = stats.keyRequired === true && count === 0;
  const keyBlocked = keyWaiting && stats.fieldShown !== true;
  const feedState = !enabled
    ? 'off'
    : keyBlocked
      ? 'unavailable'
      : layerFeedState({ ...stats, source });
  return {
    id: layer.id || layer.layerKey || null,
    name: layer.name || layer.label || layer.id || layer.layerKey || null,
    enabled,
    feedState,
    source,
    count,
    lastUpdate,
    // How old the data is, by the rule every surface ages it by.
    ageSec: dataAgeSec(stats, now),
    ageLabel: dataAgeLabel(stats, now),
    error:
      snapshotError(stats) ??
      (keyWaiting ? keyBlockedText(layer.requiresKeyId) : null),
  };
}

/**
 * Snapshot every layer in a roster.
 * @param {Array<object>} [layers]
 * @param {{ now?: number }} [options]
 * @returns {Array<object>}
 */
export function layerSnapshots(layers = [], options) {
  if (!Array.isArray(layers)) return [];
  return layers.map((layer) => layerSnapshot(layer, options));
}

function asSnapshot(entry, now) {
  if (!entry || typeof entry !== 'object') return layerSnapshot({}, { now });
  if (typeof entry.feedState === 'string') return entry;
  return layerSnapshot(entry, { now });
}

/**
 * Mechanical narration note so the model does not have to infer honesty.
 * @param {Array<object>} layers Snapshots.
 * @param {string|null} overall Worst considered feed-state.
 * @returns {string}
 */
export function feedProvenanceNote(layers = [], overall = null) {
  if (!overall) {
    return 'No layer snapshot is attached. Do not invent a feed-state or a count.';
  }
  if (overall === 'nominal') {
    return 'Queried enabled layers are nominal. Still name the count scope; do not claim whole-world coverage.';
  }
  if (overall === 'off') {
    const names =
      layers
        .map((s) => s.name || s.id)
        .filter(Boolean)
        .join(', ') || 'the requested layer';
    return `${names} is off. Do not invent a count.`;
  }
  const flagged = layers.filter(
    (s) => s.feedState && s.feedState !== 'nominal' && s.feedState !== 'off',
  );
  const bits = flagged.map((s) => {
    // A snapshot made here carries its age by the shared rule (`ageSec`,
    // null when unknown); an older shape only its last update.
    const age = Object.hasOwn(s, 'ageSec')
      ? s.ageLabel
      : snapshotAgeLabel(s.lastUpdate);
    const name = s.name || s.id;
    if (s.feedState === 'stale') {
      const extras = [s.source, s.error].filter(Boolean).join(', ');
      const shown = age
        ? `is cached, last updated ${age}`
        : 'is cached (age unknown)';
      return `${name} ${shown}${extras ? ` (${extras})` : ''}`;
    }
    const extras = [s.source, age, s.error].filter(Boolean).join(', ');
    return `${name} is ${String(s.feedState).toUpperCase()}${extras ? ` (${extras})` : ''}`;
  });
  const body =
    bits.join('; ') ||
    (overall === 'stale'
      ? 'Cached feed'
      : `${String(overall).toUpperCase()} feed`);
  if (overall === 'partial')
    return `${body}. Narrate that coverage is incomplete with any count; do not claim full coverage.`;
  return `${body}. Narrate that provenance with any count; do not describe this as live.`;
}

/**
 * Shared envelope stamped onto analyst, view-state, and HUD payloads.
 * @param {Array<object>} [snapshots] Snapshots or raw `getAll()` rows.
 * @param {{ now?: number }} [options]
 * @returns {{ overall: string|null, layers: Array<object>, note: string }}
 */
export function feedProvenanceEnvelope(
  snapshots = [],
  { now = Date.now() } = {},
) {
  const layers = (Array.isArray(snapshots) ? snapshots : []).map((entry) =>
    asSnapshot(entry, now),
  );
  const active = layers.filter((s) => s.feedState && s.feedState !== 'off');
  const overall =
    worstFeedState(active.map((s) => s.feedState)) ||
    (layers.length ? 'off' : null);
  return {
    overall,
    layers,
    note: feedProvenanceNote(layers, overall),
  };
}

/**
 * The feed state and up to two layer names of a provenance envelope that is
 * not nominal, or null; the worst layers come first, so the names match the
 * state. Values stay English (`state` is a feed-state id, `names` are
 * `layer.name`); the HUD translates them for display.
 * @param {{ overall?: string|null, layers?: Array<object> }|null} envelope
 * @returns {{ state: string, names: string[] }|null}
 */
export function provenanceTag(envelope) {
  const overall = envelope?.overall;
  if (!overall || overall === 'nominal' || overall === 'off') return null;
  const names = (envelope.layers || [])
    .filter(
      (s) => s.feedState && s.feedState !== 'nominal' && s.feedState !== 'off',
    )
    .sort(
      (a, b) =>
        FEED_STATE_SEVERITY[a.feedState] - FEED_STATE_SEVERITY[b.feedState],
    )
    .map((s) => String(s.name || s.id || 'LAYER'))
    .slice(0, 2);
  return { state: overall, names };
}

const upperCase = (word) => word.toUpperCase();

/**
 * `STATE | text | LAYERS`: the state leads so a narrow readout never clips
 * it; the layer names trail so they never push out the text.
 * @param {string} text
 * @param {{ state: string, names: string[] }|null} tag From `provenanceTag`.
 * @param {(state: string) => string} [stateLabel]
 * @param {(name: string) => string} [layerLabel]
 * @returns {string}
 */
export function provenanceLine(
  text,
  tag,
  stateLabel = upperCase,
  layerLabel = upperCase,
) {
  if (!tag) return text;
  return [stateLabel(tag.state), text, tag.names.map(layerLabel).join('/')]
    .filter(Boolean)
    .join(' | ');
}

/**
 * Require a matching feedState for warning states: a view that is not
 * nominal falls back on a missing or different state.
 * @param {{ feedState?: string|null }|null} response The proxy's reply.
 * @param {{ overall?: string|null }|null} provenance The context's envelope.
 * @returns {boolean}
 */
export function hudSummaryMatchesProvenance(response, provenance) {
  const state = provenance?.overall;
  if (!state || state === 'nominal' || state === 'off') return true;
  return response?.feedState === state;
}
