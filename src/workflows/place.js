/**
 * Where a run looks, one shape for every workflow: the view, an item, or a
 * shape drawn by hand. Built from a run's scope (src/app/workflows.js
 * runScopes), so a workflow that needs a box, an outline or a point reads it
 * here rather than from each scope kind.
 */

/** The least and greatest of `values`, without spreading a long list. */
function rangeOf(values) {
  let low = Infinity;
  let high = -Infinity;
  for (const value of values) {
    if (value < low) low = value;
    if (value > high) high = value;
  }
  return [low, high];
}

/**
 * The degrees box round GeoJSON coordinates, or null when there are none.
 * A shape drawn by hand never crosses ±180° (runScopes skips one that
 * does), so its box runs from its least to its greatest longitude. Any
 * other outline, such as a found place's extent, goes the narrower way
 * round: a place over ±180° gets a box with west > east.
 */
function boxOf(coordinates, { drawn }) {
  const lons = [];
  const lats = [];
  const visit = (value) => {
    if (typeof value?.[0] === 'number') {
      const [lon, lat] = value;
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
      lons.push(lon);
      lats.push(lat);
    } else if (Array.isArray(value)) value.forEach(visit);
  };
  visit(coordinates);
  if (!lons.length) return null;
  let [west, east] = rangeOf(lons);
  const [south, north] = rangeOf(lats);
  if (!drawn && east - west > 180) {
    const [from, to] = rangeOf(lons.map((lon) => (lon < 0 ? lon + 360 : lon)));
    if (to - from < east - west) {
      west = from > 180 ? from - 360 : from;
      east = to > 180 ? to - 360 : to;
    }
  }
  return { west, south, east, north };
}

/** A drawn scope's outline as GeoJSON, from `positions` when it has none. */
function outlineOf(scope) {
  if (scope.outline?.type) return scope.outline;
  const pairs = (scope.positions ?? []).map(({ lat, lon }) => [lon, lat]);
  if (!pairs.length) return null;
  if (scope.geometry === 'point')
    return { type: 'Point', coordinates: pairs[0] };
  if (scope.geometry === 'line')
    return { type: 'LineString', coordinates: pairs };
  return { type: 'Polygon', coordinates: [[...pairs, pairs[0]]] };
}

/**
 * @typedef {object} Place
 * @property {'view'|'item'|'shape'} kind
 * @property {string} label The scope's name.
 * @property {{west: number, south: number, east: number, north: number}|null} bbox
 *   The place's own box, unpadded: the view's bounds, a site's outline box,
 *   or a drawn shape's; null for an item with no outline.
 * @property {object|null} outline A drawn shape's GeoJSON geometry ([lon, lat],
 *   each polygon's rings kept); null for the view and items.
 * @property {{lat: number, lon: number}|null} point An item's position or a
 *   pin's; null for the view, lines and areas.
 * @property {string|null} sourceId `layer:id` for an item, `drawn:id` for a
 *   drawn shape with an id; null for the view.
 * @property {boolean} crossesAntimeridian The box runs west to east over
 *   ±180° (west > east).
 */

/**
 * A run's scope as a Place, or null for no scope or an unknown kind.
 * @param {object} scope
 * @returns {Place|null}
 */
export function placeOf(scope) {
  const label = typeof scope?.name === 'string' ? scope.name : '';
  const place = (fields) => ({
    label,
    bbox: null,
    outline: null,
    point: null,
    sourceId: null,
    ...fields,
    crossesAntimeridian: Boolean(
      fields.bbox && fields.bbox.west > fields.bbox.east,
    ),
  });
  if (scope?.kind === 'scene') {
    const { west, south, east, north } = scope.bounds ?? {};
    return place({ kind: 'view', bbox: { west, south, east, north } });
  }
  if (scope?.kind === 'entity') {
    const { lat, lon } = scope.position ?? {};
    const bounds = scope.bounds;
    return place({
      kind: 'item',
      bbox: bounds
        ? {
            west: bounds.west,
            south: bounds.south,
            east: bounds.east,
            north: bounds.north,
          }
        : null,
      point: Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null,
      sourceId: `${scope.layer}:${scope.id}`,
    });
  }
  if (scope?.kind === 'aoi') {
    const outline = outlineOf(scope);
    const pin = scope.geometry === 'point' ? scope.positions?.[0] : null;
    return place({
      kind: 'shape',
      bbox: outline
        ? boxOf(outline.coordinates, { drawn: scope.drawn === true })
        : null,
      outline,
      point: pin ? { lat: pin.lat, lon: pin.lon } : null,
      sourceId:
        typeof scope.markId === 'string' ? `drawn:${scope.markId}` : null,
    });
  }
  return null;
}
