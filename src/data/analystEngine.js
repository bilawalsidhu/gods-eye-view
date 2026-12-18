

import { pointInRing } from './naturalEarthRegions.js';

export const ANALYST_LAYERS = {
  flights: { numeric: ['altitudeM', 'speedMps', 'verticalRateMps'], text: ['callsign', 'icao24', 'originCountry', 'operator', 'routeOrigin', 'routeDestination', 'aircraftClass'], flags: ['military', 'onGround'] },
  military: { numeric: ['altitudeM', 'speedMps', 'verticalRateMps'], text: ['callsign', 'icao24', 'originCountry', 'operator', 'aircraftClass'], flags: ['military', 'onGround'] },
  'ais-live-vessels': { numeric: ['speedKts', 'courseDeg'], text: ['name', 'mmsi', 'shipType', 'destination', 'navStatus'], flags: [] },
  'local-firms': { numeric: ['frp'], text: ['confidence', 'satellite'], flags: [] },
  earthquakes: { numeric: ['magnitude', 'depthKm'], text: ['place'], flags: [] },
};

const EARTH_R_KM = 6371;

export function haversineKm(lat1, lon1, lat2, lon2) {
  const d2r = Math.PI / 180;
  const dLat = (lat2 - lat1) * d2r;
  const dLon = (lon2 - lon1) * d2r;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * d2r) * Math.cos(lat2 * d2r) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function applyFilter(records, filter) {
  const { field, op, value } = filter || {};
  if (!field || !op) return records;
  return records.filter((r) => {
    const got = r[field];
    if (got === null || got === undefined) return false;
    switch (op) {
      case 'gt': return Number(got) > Number(value);
      case 'gte': return Number(got) >= Number(value);
      case 'lt': return Number(got) < Number(value);
      case 'lte': return Number(got) <= Number(value);
      case 'eq': {
        if (typeof got === 'boolean' || typeof value === 'boolean') return Boolean(got) === Boolean(value);
        return String(got).toLowerCase() === String(value).toLowerCase();
      }
      case 'neq': return String(got).toLowerCase() !== String(value).toLowerCase();
      case 'contains': return String(got).toLowerCase().includes(String(value).toLowerCase());
      default: return true;
    }
  });
}

export function applyScope(records, scope, resolved) {
  if (!scope || scope.kind === 'anywhere') return records;
  if (scope.kind === 'region' && resolved?.ring) {
    return records.filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon)
      && pointInRing(resolved.ring, r.lat, r.lon));
  }
  if (scope.kind === 'radius' || scope.kind === 'view') {
    const c = resolved?.center;
    const km = resolved?.km;
    if (!c || !Number.isFinite(km)) return records;
    return records.filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon)
      && haversineKm(c.lat, c.lon, r.lat, r.lon) <= km);
  }
  return records;
}

function summarize(items, sortField) {
  const summary = { count: items.length };
  if (sortField && items.length) {
    const vals = items.map((r) => Number(r[sortField])).filter(Number.isFinite);
    if (vals.length) {
      summary[`${sortField}Min`] = Math.min(...vals);
      summary[`${sortField}Max`] = Math.max(...vals);
    }
  }
  return summary;
}

export function createAnalystEngine(providers) {
  let lastResult = null;

  async function query(spec = {}) {
    const layers = (spec.followUp && lastResult)
      ? null
      : (Array.isArray(spec.layers) && spec.layers.length ? spec.layers : ['flights']);

    let records;
    let layersQueried;
    if (layers === null) {
      records = lastResult.items.slice();
      layersQueried = lastResult.coverage.layersQueried;
    } else {
      records = [];
      layersQueried = [];
      const unknown = layers.filter((k) => !ANALYST_LAYERS[k]);
      if (unknown.length) {
        return {
          ok: false,
          error: `I can't query ${unknown.join(', ')} yet — supported layers: ${Object.keys(ANALYST_LAYERS).join(', ')}.`,
          coverage: { layersQueried: [], scope: 'unsupported-layer' },
        };
      }
      for (const key of layers) {
        if (!ANALYST_LAYERS[key]) continue;
        const rows = providers.getRecords(key) || [];
        layersQueried.push({ layerKey: key, records: rows.length });
        for (const row of rows) records.push({ layerKey: key, ...row });
      }
    }

    let resolvedScope = null;
    let scopeNote = 'anywhere';

    let scopeLabel = 'anywhere in the loaded data';
    const scope = spec.scope || { kind: 'view' };
    if (scope.kind === 'region' && scope.name) {
      const region = await providers.resolveRegionRing(scope.name);
      if (!region?.ring) {
        return {
          ok: false,
          error: `I couldn't resolve a boundary for "${scope.name}" — try a state, country, or a named natural region.`,
          coverage: { layersQueried, scope: `region:${scope.name}:unresolved` },
        };
      }
      resolvedScope = region;
      scopeNote = `region:${region.name}`;
      scopeLabel = `over ${region.name}`;
    } else if (scope.kind === 'radius') {

      const explicitCenter = scope.center && Number.isFinite(scope.center.lat)
        ? scope.center
        : null;
      const subject = explicitCenter ? null : providers.getContextSubject?.() || null;
      const view = providers.getViewContext();

      const subjectCenter = Number.isFinite(subject?.lat) && Number.isFinite(subject?.lon)
        ? { lat: subject.lat, lon: subject.lon }
        : null;
      const center = explicitCenter || subjectCenter || { lat: view.lat, lon: view.lon };
      resolvedScope = { center, km: Number(scope.km) || 100 };
      if (subjectCenter) resolvedScope.centeredOn = subject.label || null;
      scopeNote = resolvedScope.centeredOn
        ? `radius:${resolvedScope.km}km@${resolvedScope.centeredOn}`
        : `radius:${resolvedScope.km}km`;
      scopeLabel = resolvedScope.centeredOn
        ? `within ${resolvedScope.km} km of ${resolvedScope.centeredOn}`
        : `within ${resolvedScope.km} km`;
    } else if (scope.kind === 'view') {
      const view = providers.getViewContext();
      resolvedScope = { center: { lat: view.lat, lon: view.lon }, km: view.viewRadiusKm };
      scopeNote = `view:${Math.round(view.viewRadiusKm)}km`;
      scopeLabel = 'in view';
    } else {
      scopeNote = 'anywhere';
      scopeLabel = 'anywhere in the loaded data';
    }
    let items = applyScope(records, scope, resolvedScope);

    for (const f of spec.filters || []) items = applyFilter(items, f);

    const sortBy = spec.sortBy || null;
    if (sortBy === 'distance') {
      const ref = resolvedScope?.center || providers.getViewContext();
      for (const it of items) {
        it.distanceKm = (Number.isFinite(it.lat) && Number.isFinite(it.lon))
          ? Math.round(haversineKm(ref.lat, ref.lon, it.lat, it.lon) * 10) / 10 : null;
      }
    }
    if (sortBy) {
      const dir = spec.sortDir === 'asc' ? 1 : -1;
      items.sort((a, b) => (Number(a[sortBy]) - Number(b[sortBy])) * dir
        || String(a.id).localeCompare(String(b.id)));
      if (sortBy === 'distance') items.sort((a, b) => (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9));
    }
    const limit = Math.max(1, Math.min(50, Number(spec.limit) || 10));
    const top = items.slice(0, limit);

    const result = {
      ok: true,
      count: items.length,
      items: top,
      truncated: items.length > top.length,
      summary: summarize(items, sortBy && sortBy !== 'distance' ? sortBy : null),
      scopeLabel,
      coverage: {
        layersQueried,
        scope: scopeNote,
        followUp: Boolean(spec.followUp && lastResult),
        note: 'client-side data only — answers cover what the enabled layers currently hold',
      },

      ...(resolvedScope?.centeredOn ? { centeredOn: resolvedScope.centeredOn } : {}),
    };
    lastResult = { items, coverage: result.coverage };
    return result;
  }

  return {
    query,
    reset() { lastResult = null; },
    hasMemory() { return Boolean(lastResult); },
  };
}
