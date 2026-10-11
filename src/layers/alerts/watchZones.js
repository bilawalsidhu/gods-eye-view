import { ringBounds, ringContains, validPoint } from './geometry.js';

export const WATCH_ZONE_LIMIT = 12;
export const WATCH_ZONE_MAX_VERTICES = 64;
const NAME_LIMIT = 40;

/**
 * Validate one stored watch zone. Returns a clean copy or null.
 * A zone is a named [lon, lat] ring; nothing else about it is trusted.
 */
export function normalizeWatchZone(value) {
  const ring = value?.ring;
  if (
    !Array.isArray(ring) ||
    ring.length < 3 ||
    ring.length > WATCH_ZONE_MAX_VERTICES
  )
    return null;
  const clean = [];
  for (const vertex of ring) {
    const point = { lon: vertex?.[0], lat: vertex?.[1] };
    if (!validPoint(point)) return null;
    clean.push([point.lon, point.lat]);
  }
  const id = typeof value.id === 'string' ? value.id : '';
  if (!/^[a-z0-9-]{1,40}$/.test(id)) return null;
  const name =
    (typeof value.name === 'string' ? value.name.trim() : '').slice(
      0,
      NAME_LIMIT,
    ) || 'Watch zone';
  return {
    id,
    name,
    ring: clean,
    createdAtMs: Number.isFinite(value.createdAtMs) ? value.createdAtMs : null,
  };
}

/** Validate a stored list of zones, dropping bad and duplicate entries. */
export function normalizeWatchZones(value) {
  if (!Array.isArray(value)) return [];
  const zones = [];
  const ids = new Set();
  for (const entry of value) {
    const zone = normalizeWatchZone(entry);
    if (!zone || ids.has(zone.id)) continue;
    ids.add(zone.id);
    zones.push(zone);
    if (zones.length >= WATCH_ZONE_LIMIT) break;
  }
  return zones;
}

/** A zone covering a [west, south, east, north] rectangle in degrees. */
export function watchZoneFromRectangle(rectangle, { id, name, nowMs }) {
  const [west, south, east, north] = rectangle ?? [];
  if (!(west < east) || !(south < north)) return null;
  return normalizeWatchZone({
    id,
    name,
    createdAtMs: nowMs,
    ring: [
      [west, south],
      [east, south],
      [east, north],
      [west, north],
    ],
  });
}

/**
 * Follow which objects are inside which zones and report arrivals.
 *
 * The first look at a zone records who is already inside without reporting
 * them: a watch reports what changes, not what was there when it was set.
 * An object must be missing from a zone for `exitGraceMs` before it can
 * arrive again, so a contact flickering in the feed is reported once.
 */
export function createWatchZoneTracker({ exitGraceMs = 5 * 60_000 } = {}) {
  /** @type {Map<string, Map<string, number>>} zone id -> object key -> last seen */
  const inside = new Map();
  return {
    /**
     * @param {Array<object>} zones Normalized zones.
     * @param {Array<{layer: string, id: string, title: string, lat: number,
     *   lon: number, altitudeM?: number|null}>} objects
     * @param {number} nowMs
     */
    observe(zones, objects, nowMs) {
      const alerts = [];
      const live = new Set();
      for (const zone of zones ?? []) {
        live.add(zone.id);
        const primed = inside.has(zone.id);
        const members = inside.get(zone.id) ?? new Map();
        inside.set(zone.id, members);
        const bounds = ringBounds(zone.ring);
        for (const object of objects ?? []) {
          if (
            !validPoint(object) ||
            object.lon < bounds[0] ||
            object.lon > bounds[2] ||
            object.lat < bounds[1] ||
            object.lat > bounds[3] ||
            !ringContains(zone.ring, object)
          )
            continue;
          const key = `${object.layer}:${object.id}`;
          const arrived = !members.has(key);
          members.set(key, nowMs);
          if (!arrived || !primed) continue;
          alerts.push({
            id: `watch:${zone.id}:${key}`,
            kind: 'watch-zone',
            severity: 2,
            title: `${object.title} entered ${zone.name}`,
            detail: `Watch zone "${zone.name}".`,
            lat: object.lat,
            lon: object.lon,
            altitudeM: Number.isFinite(object.altitudeM)
              ? object.altitudeM
              : null,
            subject: { layer: object.layer, id: object.id },
            related: { layer: 'alerts', id: zone.id },
          });
        }
        for (const [key, seenAt] of members)
          if (nowMs - seenAt > exitGraceMs) members.delete(key);
      }
      for (const id of inside.keys()) if (!live.has(id)) inside.delete(id);
      return alerts;
    },
    /** Forget a zone, e.g. after the layer has had no data for a while. */
    reset() {
      inside.clear();
    },
  };
}
