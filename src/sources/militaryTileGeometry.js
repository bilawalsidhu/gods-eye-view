/** Decode the Planetiler typed-id convention; unknown schemes stay unnamed. */
export function militaryOsmKey(featureKey) {
  const id = Number(featureKey);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const prefix = ['', 'n', 'w', 'r'][id % 10];
  return prefix ? `${prefix}${Math.floor(id / 10)}` : null;
}

const groupNames = new WeakMap();
const groupAnchors = new WeakMap();

/** How many unnamed-area marker points a session remembers. */
const MILITARY_ANCHOR_CAP = 4096;

/**
 * The key an unnamed area's marker point is remembered under: its OSM
 * identity where the tile carries one (the same at every tile zoom and in an
 * Overpass answer), else the tile-local feature key.
 */
export function militaryAnchorKey(featureKey) {
  return militaryOsmKey(featureKey) || String(featureKey);
}

/** Clip a polygon ring to a tile core, retaining winding and a closed ring. */
export function clipTileRing(ring, box) {
  let points = ring.slice(0, -1);
  for (const [axis, edge, sign] of [
    [0, box.west, 1],
    [0, box.east, -1],
    [1, box.south, 1],
    [1, box.north, -1],
  ]) {
    const output = [];
    for (let i = 0; i < points.length; i++) {
      const a = points[(i + points.length - 1) % points.length],
        b = points[i];
      const ai = (a[axis] - edge) * sign >= 0,
        bi = (b[axis] - edge) * sign >= 0;
      if (ai !== bi) {
        const t = (edge - a[axis]) / (b[axis] - a[axis]);
        const p = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
        p[axis] = edge;
        output.push(p);
      }
      if (bi) output.push(b);
    }
    points = output;
  }
  return points.length >= 3 ? [...points, points[0]] : [];
}

/** Return only real boundary segments, never the straight edges introduced by tile clipping. */
export function militaryOutlineLines(ring, box) {
  const lines = [];
  let line = [];
  const epsilon = 1e-8;
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1],
      b = ring[i];
    const seam = [
      [0, box.west],
      [0, box.east],
      [1, box.south],
      [1, box.north],
    ].some(
      ([axis, edge]) =>
        Math.abs(a[axis] - edge) < epsilon &&
        Math.abs(b[axis] - edge) < epsilon,
    );
    if (seam) {
      if (line.length > 1) lines.push(line);
      line = [];
    } else {
      if (!line.length) line.push(a);
      line.push(b);
    }
  }
  if (line.length > 1) lines.push(line);
  return lines;
}

function inside(point, ring) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i],
      b = ring[j];
    if (
      a[1] > point[1] !== b[1] > point[1] &&
      point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]
    )
      hit = !hit;
  }
  return hit;
}
const inPolygon = (point, rings) =>
  inside(point, rings[0]) &&
  !rings.slice(1).some((ring) => inside(point, ring));
function bounds(ring) {
  const x = ring.map((p) => p[0]),
    y = ring.map((p) => p[1]);
  return {
    west: Math.min(...x),
    east: Math.max(...x),
    south: Math.min(...y),
    north: Math.max(...y),
  };
}
function overlaps(a, b, eps) {
  return (
    a.west <= b.east + eps &&
    b.west <= a.east + eps &&
    a.south <= b.north + eps &&
    b.south <= a.north + eps
  );
}
function distance2(p, a, b) {
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  const t = Math.max(
    0,
    Math.min(
      1,
      ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy) || 0,
    ),
  );
  return (p[0] - a[0] - t * dx) ** 2 + (p[1] - a[1] - t * dy) ** 2;
}
function touches(a, b, epsilon) {
  if (!overlaps(a.bbox, b.bbox, epsilon)) return false;
  if (
    a.rings[0].some((p) => inPolygon(p, b.rings)) ||
    b.rings[0].some((p) => inPolygon(p, a.rings))
  )
    return true;
  const cross = (p, q, r) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  for (const ar of a.rings)
    for (const br of b.rings) {
      for (let i = 1; i < ar.length; i++)
        for (let j = 1; j < br.length; j++) {
          const p = ar[i - 1],
            q = ar[i],
            r = br[j - 1],
            s = br[j];
          if (
            cross(p, q, r) * cross(p, q, s) < 0 &&
            cross(r, s, p) * cross(r, s, q) < 0
          )
            return true;
          if (
            Math.min(
              distance2(p, r, s),
              distance2(q, r, s),
              distance2(r, p, q),
              distance2(s, p, q),
            ) <=
            epsilon ** 2
          )
            return true;
        }
    }
  return false;
}
function ringMoment(ring) {
  const [ox, oy] = ring[0];
  let sum = 0,
    x = 0,
    y = 0;
  for (let i = 1; i < ring.length; i++) {
    const a = [ring[i - 1][0] - ox, ring[i - 1][1] - oy],
      b = [ring[i][0] - ox, ring[i][1] - oy];
    const c = a[0] * b[1] - b[0] * a[1];
    sum += c;
    x += (a[0] + b[0]) * c;
    y += (a[1] + b[1]) * c;
  }
  return {
    area: Math.abs(sum / 2),
    point: sum ? [ox + x / (3 * sum), oy + y / (3 * sum)] : ring[0],
  };
}

/**
 * Whether a fragment is a named airfield. A base's land touches or contains
 * its airfields, and merged into it they would have no marker of their own:
 * the runways would stand unmarked while the base's marker sits kilometres
 * away.
 */
const standsAlone = (fragment) => fragment.nameRecord?.class === 'airfield';

/**
 * Merge touching mapped parcels and tile fragments, preserving one
 * session-stable installation id and one marker point. A named airfield is
 * never merged into the land around it.
 *
 * A view holds only the tiles it covers, clipped at that tile zoom, so the
 * same installation arrives as a different set of fragments at every zoom and
 * pan. The marker point is therefore never taken from whichever fragments
 * happen to be loaded: a named installation stands at its name record's label
 * point, and an unnamed one keeps the first interior point found for it
 * (`anchors`, shared by every zoom) until that point is seen to lie outside
 * the area.
 * @param {object[]} records Tile fragments and whole parcels.
 * @param {Map<string, string>} [aliases] Session memory of installation ids.
 * @param {Map<string, number[]>} [anchors] Session memory of unnamed-area
 *   marker points, `[longitude, latitude]` by militaryAnchorKey.
 * @returns {object[]} One record per installation.
 */
export function mergeMilitaryFragments(
  records,
  aliases = new Map(),
  anchors = groupAnchors.get(aliases),
) {
  let titles = groupNames.get(aliases);
  if (!titles) groupNames.set(aliases, (titles = new Map()));
  if (!anchors) groupAnchors.set(aliases, (anchors = new Map()));
  const fragments = records
    .filter((r) => r.footprint?.length >= 4)
    .map((r) => ({
      ...r,
      rings: r.rings || [r.footprint],
      bbox: bounds(r.footprint),
    }));
  const parents = fragments.map((_, i) => i);
  const root = (i) => {
    while (parents[i] !== i) {
      parents[i] = parents[parents[i]];
      i = parents[i];
    }
    return i;
  };
  for (let i = 0; i < fragments.length; i++)
    for (let j = 0; j < i; j++) {
      if (root(i) === root(j)) continue;
      const a = fragments[i],
        b = fragments[j];
      // A named airfield is its own installation: only its own pieces join.
      if (standsAlone(a) || standsAlone(b)) {
        if (a.featureKey && a.featureKey === b.featureKey)
          parents[root(i)] = root(j);
        continue;
      }
      const scope = a.tileZoom ?? 'unknown';
      const known = aliases.get(`${scope}:${a.featureKey || a.id}`);
      if (
        (scope === (b.tileZoom ?? 'unknown') &&
          known &&
          known === aliases.get(`${scope}:${b.featureKey || b.id}`)) ||
        (a.featureKey && a.featureKey === b.featureKey) ||
        touches(a, b, 1e-10)
      )
        parents[root(i)] = root(j);
    }
  const groups = new Map();
  fragments.forEach((f, i) => {
    const key = root(i);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(f);
  });
  const usedIds = new Set();
  const merged = [...groups.values()].map((group) => {
    const keys = [...new Set(group.map((r) => r.featureKey || r.id))].sort();
    // Aliases are scoped to zoom. Old coarse associations are never union evidence.
    const zoom = group[0].tileZoom ?? 'unknown';
    const scoped = keys.map((key) => `${zoom}:${key}`);
    // What a parcel was grouped with before it was known to be an airfield
    // (tiles can answer before the names pack) is not its identity.
    const prior = group.every(standsAlone)
      ? []
      : scoped
          .map((key) => aliases.get(key))
          .filter(Boolean)
          .sort();
    const knownNames = [
      ...new Map(
        [
          ...prior.flatMap((id) => titles.get(`${zoom}:${id}`) || []),
          ...group.filter((r) => r.nameRecord).map((r) => r.nameRecord),
        ].map((r) => [r.osmKey, r]),
      ).values(),
    ].sort((a, b) => b.areaM2 - a.areaM2 || a.osmKey.localeCompare(b.osmKey));
    // Parcels not yet named (tiles ahead of the names pack) can bring an
    // airfield's knownNames name into the land around it; it is not a part
    // of that land, so it is listed only where nothing else is named.
    const land = knownNames.filter((r) => r.class !== 'airfield');
    const namedMembers = land.length ? land : knownNames;
    const primary = namedMembers[0];
    const typedKey = militaryOsmKey(keys[0]);
    let id =
      primary?.id ||
      prior[0] ||
      (typedKey ? `osm:military:${typedKey}` : `ofm:installation:${keys[0]}`);
    if (usedIds.has(id)) id = `ofm:installation:${keys[0]}`;
    usedIds.add(id);
    const aliasIds = [
      ...new Set([
        ...prior,
        ...keys.map((key) => {
          const typed = militaryOsmKey(key);
          return typed ? `osm:military:${typed}` : `ofm:installation:${key}`;
        }),
      ]),
    ].filter((alias) => alias !== id);
    const priorIds = new Set(prior);
    for (const [key, previous] of aliases)
      if (key.startsWith(`${zoom}:`) && priorIds.has(previous))
        aliases.set(key, id);
    for (const key of scoped) aliases.set(key, id);
    for (const previous of prior) titles.delete(`${zoom}:${previous}`);
    if (namedMembers.length)
      titles.set(`${zoom}:${id}`, namedMembers.slice(0, 2048));
    let area = 0,
      x = 0,
      y = 0;
    for (const f of group)
      for (let i = 0; i < f.rings.length; i++) {
        const m = ringMoment(f.rings[i]),
          weight = m.area * (i ? -1 : 1);
        area += weight;
        x += m.point[0] * weight;
        y += m.point[1] * weight;
      }
    const within = (p) => group.some((f) => inPolygon(p, f.rings));
    const anchorKeys = keys.map(militaryAnchorKey);
    // A remembered point stands unless a loaded tile shows it outside the
    // area; a point in a tile this view did not load cannot be checked.
    const remembered = anchorKeys
      .map((key) => anchors.get(key))
      .find(
        (p) =>
          p &&
          (within(p) ||
            group.every(
              (f) =>
                f.tileBounds &&
                !(
                  p[0] >= f.tileBounds.west &&
                  p[0] <= f.tileBounds.east &&
                  p[1] >= f.tileBounds.south &&
                  p[1] <= f.tileBounds.north
                ),
            )),
      );
    let point = primary
      ? [primary.longitude, primary.latitude]
      : remembered || (area > 0 ? [x / area, y / area] : group[0].footprint[0]);
    if (!primary && !remembered && !within(point)) {
      // Find the nearest interior horizontal interval at a fragment's mid-latitude.
      const candidates = [];
      for (const f of group) {
        const lat = (f.bbox.south + f.bbox.north) / 2,
          hits = [];
        for (const ring of f.rings)
          for (let i = 1; i < ring.length; i++) {
            const a = ring[i - 1],
              b = ring[i];
            if (a[1] > lat !== b[1] > lat)
              hits.push(a[0] + ((lat - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
          }
        hits.sort((a, b) => a - b);
        for (let i = 1; i < hits.length; i++) {
          const p = [(hits[i - 1] + hits[i]) / 2, lat];
          if (inPolygon(p, f.rings)) candidates.push(p);
        }
      }
      candidates.sort(
        (a, b) =>
          Math.hypot(a[0] - point[0], a[1] - point[1]) -
          Math.hypot(b[0] - point[0], b[1] - point[1]),
      );
      point = candidates[0] || group[0].footprint[0];
    }
    if (!primary)
      for (const key of anchorKeys) {
        // Without a remembered point every one held was seen outside the
        // area, so all are replaced; with one, only new parcels learn it.
        if (!remembered || !anchors.has(key)) anchors.set(key, point);
      }
    return {
      ...group[0],
      id,
      aliasIds,
      ...(primary
        ? {
            name: primary.name,
            class: primary.class,
            namedArea: true,
            osmKey: primary.osmKey,
            areaM2: primary.areaM2,
            namedMembers,
            memberNames: [
              ...new Set(namedMembers.slice(1).map((r) => r.name)),
            ].filter((name) => name !== primary.name),
          }
        : {}),
      longitude: point[0],
      latitude: point[1],
      footprints: group.map((f) => f.rings),
      outlineLines: group.flatMap((f) => f.outlineLines || [f.footprint]),
      sources: [
        ...new Map(
          group.flatMap((f) => f.sources).map((s) => [s.id, s]),
        ).values(),
      ],
    };
  });
  while (aliases.size > 4096) aliases.delete(aliases.keys().next().value);
  while (titles.size > 4096) titles.delete(titles.keys().next().value);
  while (anchors.size > MILITARY_ANCHOR_CAP)
    anchors.delete(anchors.keys().next().value);
  return [...merged, ...records.filter((r) => !r.footprint?.length)];
}
