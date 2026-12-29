/**
 * Referents: the numbered things the latest voice result listed, so "the
 * second one" or "that one" can resolve without the model copying ids.
 *
 * The registry mirrors what the voice card shows: a result replaces the list
 * when the card displays it with numbered rows (see resultDisplay.js, which
 * both the card and this registry read — analyst items and OSM places
 * included, in the order the model reads them in the tool output).
 *
 * Session-scoped: the voice commands clear it when a session ends.
 */

import { presentResult } from './resultDisplay.js';

/** The numbered rows visible in the voice card and therefore resolvable later. */
export const MAX_DISPLAYED_REFERENTS = 5;
const REFERENT_PLACE_LIMIT = 48;

function finite(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function formatFrpMwLabel(frp) {
  if (!(frp > 0)) return '';
  return frp >= 10 ? String(Math.round(frp)) : frp.toFixed(1);
}

/**
 * What a record without a name of its own is called ("M4.2 · 5 km S of
 * Lisbon", "45 MW fire"), or '' when its layer has no such words.
 */
export function formatFallbackReferentLabel(entry, layerId) {
  if (layerId === 'earthquakes') {
    const mag = finite(entry.magnitude ?? entry.mag);
    if (mag !== null) {
      const title = `M${mag.toFixed(1)}`;
      const where =
        typeof entry.place === 'string'
          ? entry.place.replace(/\s+/g, ' ').trim()
          : '';
      if (!where) return title;
      const short =
        where.length > REFERENT_PLACE_LIMIT
          ? `${where.slice(0, REFERENT_PLACE_LIMIT - 1).trimEnd()}…`
          : where;
      return `${title} · ${short}`;
    }
  }
  if (layerId === 'local-firms') {
    const frp = finite(entry.frp);
    if (frp !== null && frp > 0) {
      return `${formatFrpMwLabel(frp)} MW fire`;
    }
  }
  return '';
}

function normalize(entry, index) {
  if (!entry || typeof entry !== 'object') return null;
  // Identity is the canonical key (transponder hex, vessel id, NORAD id); a
  // display `id` such as a callsign is only a label, and two contacts can
  // share one. Vessels can share an MMSI too, so a vessel's key is its
  // `vesselId` when the row names one.
  const layerId = entry.layerId ?? entry.layerKey ?? null;
  const id =
    layerId === 'local-firms' && entry.key
      ? entry.key
      : (entry.icao24 ??
        entry.vesselId ??
        entry.mmsi ??
        entry.noradId ??
        entry.id ??
        null);
  const explicitLabel = String(
    entry.label ?? entry.callsign ?? entry.name ?? '',
  ).trim();
  const label =
    explicitLabel ||
    formatFallbackReferentLabel(entry, layerId) ||
    String(entry.id ?? id ?? '').trim();
  if (!label && id === null) return null;
  return {
    n: index + 1,
    id: id === null ? null : String(id),
    label: label || String(id),
    layerId,
    lat: finite(entry.lat ?? entry.latitude),
    lon: finite(entry.lon ?? entry.longitude),
  };
}

/** Referents a tool result offers, in card order; [] when it offers none. */
export function referentsFromResult(name, result) {
  if (!result || typeof result !== 'object' || result.ok === false) return [];
  return presentResult(name, result)?.referents || [];
}

/** Numbered referent records ({n, id, label, layerId, lat, lon}). */
export function normalizeReferents(entries, max = MAX_DISPLAYED_REFERENTS) {
  return (Array.isArray(entries) ? entries : [])
    .slice(0, max)
    .map(normalize)
    .filter(Boolean)
    .map((entry, index) => ({ ...entry, n: index + 1 }));
}

export function createReferentRegistry({ max = MAX_DISPLAYED_REFERENTS } = {}) {
  let list = [];
  let generation = 0;
  return {
    /** Bumped by every clear; read before an action, checked after it. */
    generation() {
      return generation;
    },
    /**
     * Replace the list with a result's referents; empty results keep it
     * unless they are a result set of their own. A
     * result whose action started before the last clear (a new session or a
     * cancelled turn) is refused.
     */
    recordResult(name, result, { since = generation } = {}) {
      if (since !== generation) return false;
      if (!result || typeof result !== 'object' || result.ok === false)
        return false;
      const shown = presentResult(name, result);
      const entries = shown?.referents || [];
      // A new result set (a count, a place search) replaces the list even
      // when it is empty: "the second one" never reaches an older answer.
      if (!entries.length && !shown?.resultSet) return false;
      list = normalizeReferents(entries, max);
      return list.length > 0;
    },
    /** 1-based lookup; negative counts from the end ("the last one" = -1). */
    get(n) {
      const index = Number(n);
      if (!Number.isInteger(index) || index === 0) return null;
      return (index > 0 ? list[index - 1] : list[list.length + index]) || null;
    },
    list() {
      return list.slice();
    },
    clear() {
      list = [];
      generation++;
    },
  };
}
