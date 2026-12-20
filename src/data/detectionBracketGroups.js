import {
  airportCode,
  airportsWithin,
  loadAirports,
  loadedAirportIndex,
  NEAR_AIRPORT_KM,
} from './airports.js';
import { toLonLatH } from '../geo/ellipsoid.js';
import {
  worldCellKeyAt,
  worldLevelForResolution,
  worldCellWidthMeters,
} from './worldHierarchy.js';
import { hypot3, Vec3 } from '../geo/vector.js';

// Wait through at least one label solve before splitting a sparse orbital
// cell. An occupied UI rectangle still removes its badge on this paint.
const GROUP_RELEASE_MS = 180;

// Local projected area of a ground tangent square. The cross product of the
// screen-coordinate gradients gives its area scale along the surface normal.
function projectedCellArea(frame, p, sx, sy, cellMeters) {
  const m = frame.viewProjectionMatrix;
  const w = m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15];
  const u = (2 * sx) / frame.width - 1;
  const v = 1 - (2 * sy) / frame.height;
  const ax = m[0] - u * m[3],
    ay = m[4] - u * m[7],
    az = m[8] - u * m[11];
  const bx = m[1] - v * m[3],
    by = m[5] - v * m[7],
    bz = m[9] - v * m[11];
  const det =
    p.x * (ay * bz - az * by) +
    p.y * (az * bx - ax * bz) +
    p.z * (ax * by - ay * bx);
  return (
    ((Math.abs(det) / hypot3(p.x, p.y, p.z)) *
      frame.width *
      frame.height *
      (cellMeters / w) ** 2) /
    4
  );
}

/**
 * Resolve an airport code for a grouped cell. Tight cells keep the exact
 * `NEAR_AIRPORT_KM` runway proximity match; wide Country/Regional cells widen
 * to half the cell width and accept only major (`size === 'large'`) hubs so
 * major hubs read as `DEN 15` / `ORD 39` without small airstrips hijacking
 * en-route clusters.
 */
let _airportsLoading = false;

function ensureAirportIndex() {
  const index = loadedAirportIndex();
  if (index) return index;
  if (
    !_airportsLoading &&
    typeof globalThis.fetch === 'function' &&
    typeof globalThis.location?.origin === 'string' &&
    globalThis.location.origin.startsWith('http')
  ) {
    _airportsLoading = true;
    void loadAirports().then(
      () => {
        _airportsLoading = false;
      },
      () => {
        _airportsLoading = false;
      },
    );
  }
  return null;
}

export function resolveCellAirportCode(index, at, cellMeters) {
  if (!index || !at) return '';
  const radiusKm = Math.max(NEAR_AIRPORT_KM, cellMeters / 2000);
  const nearby = airportsWithin(index, at.lat, at.lon, radiusKm);
  if (!nearby.length) return '';
  if (radiusKm <= NEAR_AIRPORT_KM) return airportCode(nearby[0]);
  for (let i = 0; i < nearby.length; i++) {
    if (nearby[i].size === 'large') return airportCode(nearby[i]);
  }
  return '';
}

/**
 * One glyph a frame collects, kept across frames: a class of its own, so its
 * numbers are written in place (a `{}` literal filled field by field shares
 * shapes whose fields hold numbers boxed).
 */
class BracketGlyph {
  constructor() {
    this.cell = null;
    this.layerId = '';
    this.sourceId = '';
    this.color = '';
    this.alpha = 0;
    this.x = 0;
    this.y = 0;
    this.hw = 0;
    this.hh = 0;
    this.shape = 0;
    this.orbital = false;
  }
}

/** Dense globe-fixed cells for Country, Regional, and Metro group brackets. */
export class DetectionBracketGroups {
  cells = new Map();
  badges = [];
  prevBadges = [];
  prevBadgeCount = 0;
  glyphs = [];
  glyphCount = 0;
  _prevGlyphCount = 0;
  _cellList = [];
  _cellCount = 0;
  _groupedCells = [];
  _groupedCount = 0;
  _checkBadgeRect = { x: 0, y: 0, w: 0, h: 0 };
  _sampleBox = new Float64Array(4);
  /** A sampled point's x, y and z (`sampleAt`). */
  _sampleXYZ = new Float64Array(3);
  /** That point as an object, for `projectedCellArea` (`_areaPointOf`). */
  _areaPoint = new Vec3();
  stamp = 0;
  previousVP = new Float64Array(16);
  level = -1;

  clear() {
    this.cells.clear();
    this._cellList.length =
      this._cellCount =
      this._groupedCells.length =
      this._groupedCount =
      this.badges.length =
      this.prevBadgeCount =
      this.glyphs.length =
      this.glyphCount =
      this._prevGlyphCount =
        0;
    this.uiRects = null;
    this.level = -1;
  }

  begin(frame, mpp, options = null) {
    // Snapshot last paint's badge rects into pooled objects so label placement
    // avoids them with zero per-frame allocations.
    const count = this.badges.length;
    this.prevBadgeCount = count;
    for (let i = 0; i < count; i++) {
      const b = this.badges[i];
      const slot =
        this.prevBadges[i] ?? (this.prevBadges[i] = { x: 0, y: 0, w: 0, h: 0 });
      slot.x = b.x - b.hw - 2;
      slot.y = b.y - b.hh - 2;
      slot.w = (b.hw + 2) * 2;
      slot.h = (b.hh + 2) * 2;
    }
    this.orbital = options?.orbital === true;
    this.minCount = options?.minCount ?? 2;
    this.minNamedCount = options?.minNamedCount ?? this.minCount;
    this.maxBadges = options?.maxBadges ?? Number.POSITIVE_INFINITY;
    const targetPx = options?.targetPx ?? 72;
    const level = worldLevelForResolution(mpp, targetPx, this.level);
    if (level !== this.level) {
      this.cells.clear();
      for (let i = 0; i < this._cellCount; i++) this._cellList[i] = null;
      this._cellCount = 0;
      for (let i = 0; i < this._groupedCount; i++) this._groupedCells[i] = null;
      this._groupedCount = 0;
      for (let i = 0; i < this.glyphs.length; i++) this.glyphs[i].cell = null;
      this.badges.length = 0;
      this.glyphCount = 0;
    }
    this.uiRects = frame.uiRects;
    this.level = level;
    this.cellMeters = worldCellWidthMeters(level);
    const vp = frame.viewProjectionMatrix;
    const focalScale = hypot3(vp[1], vp[5], vp[9]);
    // Pan around an ellipsoid can introduce sub-millimetre height noise.
    // Compare against the last measured scale so a slow zoom still accumulates.
    this.resized =
      this.mpp === undefined ||
      Math.abs(this.mpp - mpp) > this.mpp * 0.001 ||
      Math.abs(this.focalScale - focalScale) > this.focalScale * 0.001 ||
      this.width !== frame.width ||
      this.height !== frame.height;
    this.cameraMoved = false;
    for (let i = 0; i < 16; i++) {
      if (this.previousVP[i] !== frame.viewProjectionMatrix[i])
        this.cameraMoved = true;
      this.previousVP[i] = frame.viewProjectionMatrix[i];
    }
    if (this.resized) {
      this.mpp = mpp;
      this.focalScale = focalScale;
    }
    this.width = frame.width;
    this.height = frame.height;
    this.stamp++;
    this._prevGlyphCount = this.glyphCount;
    this.glyphCount = 0;
  }

  sample(frame, pos, sx, sy, hw, hh, type) {
    const box = this._sampleBox;
    box[0] = sx;
    box[1] = sy;
    box[2] = hw;
    box[3] = hh;
    return this.sampleAt(frame, pos, box, type);
  }

  /**
   * `sample` with the glyph's screen x, y, half width and half height in
   * `box[0..3]`: a per-contact caller hands numbers over this way, as passed
   * numbers are boxed.
   * @param {Float64Array} box
   */
  sampleAt(frame, pos, box, type) {
    const xyz = this._sampleXYZ;
    xyz[0] = pos.x;
    xyz[1] = pos.y;
    xyz[2] = pos.z;
    return this.sampleAtXYZ(frame, xyz, box, type);
  }

  /**
   * `sampleAt` of the point in `xyz[0..2]`, read into numbers once by a
   * per-contact caller: a point read again here, as other code reads points
   * of many kinds, would have its numbers boxed.
   * @param {Float64Array} xyz
   */
  sampleAtXYZ(frame, xyz, box, type) {
    const sx = box[0];
    const sy = box[1];
    const hw = box[2];
    const hh = box[3];
    const key = worldCellKeyAt(xyz, this.level);
    let c = this.cells.get(key);
    if (!c) {
      // One monomorphic cell shape prevents V8 hidden-class polymorphism (and
      // Float64 HeapNumber boxing in finish()) when airportIndex resolves later.
      c = {
        key,
        grouped: false,
        area: 0,
        stamp: -1,
        count: 0,
        footprint: 0,
        sumX: 0,
        sumY: 0,
        sumZ: 0,
        visible: false,
        airCount: 0,
        color: '',
        layerId: '',
        alpha: 0,
        activeBadge: false,
        releaseAt: Infinity,
        retryAt: -Infinity,
        rank: 0,
        population: -1,
        lastFootprint: -1,
        position: { x: 0, y: 0, z: 0 },
        x: 0,
        y: 0,
        hw: 0,
        hh: 0,
        airportIndex: null,
        code: '',
        textCount: -1,
        textCode: '',
        text: '',
      };
      this.cells.set(key, c);
      this._cellList[this._cellCount++] = c;
    }
    if (c.stamp !== this.stamp) {
      if (this.resized || c.stamp < 0)
        c.area = projectedCellArea(
          frame,
          this._areaPointOf(xyz),
          sx,
          sy,
          this.cellMeters,
        );
      c.stamp = this.stamp;
      c.count = c.footprint = c.sumX = c.sumY = c.sumZ = 0;
      c.visible = false;
      c.airCount = 0;
    }
    c.count++;
    if (type === 'AIR') c.airCount++;
    c.footprint += 4 * hw * hh;
    c.sumX += xyz[0];
    c.sumY += xyz[1];
    c.sumZ += xyz[2];
    return c;
  }
  /** The point in `xyz` as an object, for `projectedCellArea`. */
  _areaPointOf(xyz) {
    const p = this._areaPoint;
    p.x = xyz[0];
    p.y = xyz[1];
    p.z = xyz[2];
    return p;
  }

  // Retain only scalars and draw attributes, never contacts or layer objects.
  add(cell, layerId, sourceId, color, alpha, sx, sy, hw, hh, shape, orbital) {
    if (!cell.visible) {
      cell.visible = true;
      cell.color = color;
      cell.layerId = layerId;
      cell.alpha = alpha;
    } else if (alpha > cell.alpha) {
      cell.alpha = alpha;
    }
    const i = this.glyphCount++;
    const g = this.glyphs[i] ?? (this.glyphs[i] = new BracketGlyph());
    g.cell = cell;
    g.layerId = layerId;
    g.sourceId = sourceId;
    g.color = color;
    g.alpha = alpha;
    g.x = sx;
    g.y = sy;
    g.hw = hw;
    g.hh = hh;
    g.shape = shape;
    g.orbital = orbital;
  }

  _badgeBlocked(cx, cy, hw, hh, chromeRects, occupied, badgeCount) {
    const rx = cx - hw;
    const ry = cy - hh;
    const rw = hw * 2;
    const rh = hh * 2;
    if (chromeRects) {
      for (let i = 0; i < chromeRects.length; i++) {
        const r = chromeRects[i];
        if (rx < r.x + r.w && rx + rw > r.x && ry < r.y + r.h && ry + rh > r.y)
          return true;
      }
    }
    if (occupied && typeof occupied.collides === 'function') {
      const checkBadgeRect = this._checkBadgeRect;
      checkBadgeRect.x = rx;
      checkBadgeRect.y = ry;
      checkBadgeRect.w = rw;
      checkBadgeRect.h = rh;
      if (occupied.collides(checkBadgeRect, 2)) return true;
    }
    const pad = 2;
    for (let i = 0; i < badgeCount; i++) {
      const b = this.badges[i];
      const bx = b.x - b.hw - pad;
      const by = b.y - b.hh - pad;
      const bw = (b.hw + pad) * 2;
      const bh = (b.hh + pad) * 2;
      if (rx < bx + bw && rx + rw > bx && ry < by + bh && ry + rh > by)
        return true;
    }
    return false;
  }

  finish(
    frame,
    live,
    append,
    boxesByLayer,
    uiRects = null,
    occupied = null,
    projectScreen = null,
    overlapsAir = null,
  ) {
    const groupedCells = this._groupedCells;
    let groupedCount = 0;
    const cellList = this._cellList;
    let writeIdx = 0;
    for (let i = 0; i < this._cellCount; i++) {
      const c = cellList[i];
      if (c.stamp !== this.stamp) {
        this.cells.delete(c.key);
        continue;
      }
      cellList[writeIdx++] = c;
      c.rank = c.count + (this.orbital && c.activeBadge ? 1 : 0);
      c.activeBadge = false;
      const airMajority = c.airCount > c.count / 2;
      let lostAirCode = false;
      if (!airMajority && (c.code !== '' || c.airportIndex !== null)) {
        c.code = '';
        c.airportIndex = null;
        lostAirCode = true;
      }
      const airportIndex =
        this.minNamedCount < this.minCount &&
        c.count >= this.minNamedCount &&
        airMajority
          ? ensureAirportIndex()
          : null;
      // Panning alone cannot merge or split a cell. Refresh when its population,
      // ground resolution, airport index readiness, air-majority code eligibility,
      // or a stationary glyph footprint changes.
      if (
        this.resized ||
        c.releaseAt !== Infinity ||
        c.population !== c.count ||
        (!this.cameraMoved && c.lastFootprint !== c.footprint) ||
        lostAirCode ||
        (airportIndex && c.airportIndex !== airportIndex)
      ) {
        const coverage = c.footprint / c.area;
        let required = this.minCount;
        if (this.minNamedCount < required && c.count >= this.minNamedCount) {
          if (airportIndex && c.count > 0) {
            c.position ??= {};
            c.position.x = c.sumX / c.count;
            c.position.y = c.sumY / c.count;
            c.position.z = c.sumZ / c.count;
            if (c.airportIndex !== airportIndex) {
              c.airportIndex = airportIndex;
              const at = toLonLatH(c.position);
              c.code = resolveCellAirportCode(
                airportIndex,
                at,
                this.cellMeters,
              );
            }
            if (c.code) required = this.minNamedCount;
          }
        }
        const minCoverage = c.code
          ? c.grouped
            ? 0.05
            : 0.08
          : c.grouped
            ? 0.18
            : 0.25;
        if (c.count >= required && coverage > minCoverage) {
          c.grouped = true;
          c.releaseAt = Infinity;
        } else if (this.orbital && c.grouped && !lostAirCode) {
          if (c.releaseAt === Infinity)
            c.releaseAt = frame.timestamp + GROUP_RELEASE_MS;
          if (frame.timestamp >= c.releaseAt) {
            c.grouped = false;
            c.releaseAt = Infinity;
          }
        } else {
          c.grouped = false;
          c.releaseAt = Infinity;
        }
      }
      c.population = c.count;
      c.lastFootprint = c.footprint;
      if (c.grouped && c.visible) groupedCells[groupedCount++] = c;
    }
    for (let i = writeIdx; i < this._cellCount; i++) cellList[i] = null;
    this._cellCount = writeIdx;
    for (let i = groupedCount; i < this._groupedCount; i++)
      groupedCells[i] = null;
    this._groupedCount = groupedCount;
    // Emit densest badges first so major hubs win any cap or collision tie;
    // in-place insertion sort avoids V8 TimSort scratch allocations.
    for (let i = 1; i < groupedCount; i++) {
      const cur = groupedCells[i];
      const rank = cur.rank;
      let j = i - 1;
      while (j >= 0 && groupedCells[j].rank < rank) {
        groupedCells[j + 1] = groupedCells[j];
        j--;
      }
      groupedCells[j + 1] = cur;
    }
    const m = frame.viewProjectionMatrix;
    const chromeRects = uiRects ?? frame.uiRects ?? null;
    const inset = 6;
    let badgeCount = 0;
    for (let i = 0; i < groupedCount; i++) {
      if (badgeCount >= this.maxBadges) break;
      const c = groupedCells[i];
      const n = c.count;
      c.position ??= {};
      const p = c.position;
      p.x = c.sumX / n;
      p.y = c.sumY / n;
      p.z = c.sumZ / n;
      const w = m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15];
      c.x =
        (((m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12]) / w + 1) *
          frame.width) /
        2;
      c.y =
        ((1 - (m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13]) / w) *
          frame.height) /
        2;
      if (projectScreen && !projectScreen(c)) continue;
      const index = c.airCount > c.count / 2 ? ensureAirportIndex() : null;
      if (c.airportIndex !== index) {
        c.airportIndex = index;
        const at = index && toLonLatH(p);
        c.code = resolveCellAirportCode(index, at, this.cellMeters);
      }
      const code = c.code || '';
      if (c.textCount !== n || c.textCode !== code) {
        c.textCount = n;
        c.textCode = code;
        c.text = code ? code + ' ' + n : String(n);
        c.hw = Math.max(15, Math.ceil(c.text.length * 4.0 + 7));
        c.hh = 11;
      }
      // A cell can straddle the viewport. Keep its count visible until its last
      // bracket leaves, without changing the membership at the clipping edge.
      c.x = Math.min(frame.width - c.hw - inset, Math.max(c.hw + inset, c.x));
      c.y = Math.min(frame.height - c.hh - inset, Math.max(c.hh + inset, c.y));
      // When an airport/metro cluster badge's centroid lands directly over live
      // aircraft fuselages (e.g. BUR 2), step to the first clear cardinal slot
      // around the cluster so neither the aircraft silhouettes nor the badge text
      // get sliced. Dense hubs fall back cleanly to the fly-over cutout pass.
      if (
        c.airCount > 0 &&
        typeof overlapsAir === 'function' &&
        overlapsAir(c.x, c.y, c.hw, c.hh)
      ) {
        const minX = c.hw + inset;
        const maxX = frame.width - c.hw - inset;
        const minY = c.hh + inset;
        const maxY = frame.height - c.hh - inset;
        const dy = c.hh + 16;
        const dx = c.hw + 16;
        for (let k = 0; k < 4; k++) {
          const cx =
            k === 2
              ? Math.min(maxX, Math.max(minX, c.x + dx))
              : k === 3
                ? Math.min(maxX, Math.max(minX, c.x - dx))
                : c.x;
          const cy =
            k === 0
              ? Math.min(maxY, Math.max(minY, c.y - dy))
              : k === 1
                ? Math.min(maxY, Math.max(minY, c.y + dy))
                : c.y;
          if (
            !overlapsAir(cx, cy, c.hw, c.hh) &&
            !this._badgeBlocked(
              cx,
              cy,
              c.hw,
              c.hh,
              chromeRects,
              occupied,
              badgeCount,
            )
          ) {
            c.x = cx;
            c.y = cy;
            break;
          }
        }
      }
      if (
        this._badgeBlocked(
          c.x,
          c.y,
          c.hw,
          c.hh,
          chromeRects,
          occupied,
          badgeCount,
        )
      ) {
        if (this.orbital) c.retryAt = frame.timestamp + GROUP_RELEASE_MS;
        continue;
      }
      if (this.orbital && frame.timestamp < c.retryAt) continue;
      c.activeBadge = true;
      this.badges[badgeCount++] = c;
    }
    if (this.badges.length !== badgeCount) this.badges.length = badgeCount;
    let merged = 0;
    let lastLayerId = '';
    let lastLiveSet = null;
    let lastMergedDelta = 0;
    for (let i = 0; i < this.glyphCount; i++) {
      const glyph = this.glyphs[i];
      const cell = glyph.cell;
      if (!cell.activeBadge) {
        append(glyph, glyph.shape, glyph.orbital);
      } else {
        if (glyph.layerId !== lastLayerId) {
          if (lastMergedDelta > 0) {
            boxesByLayer.set(
              lastLayerId,
              (boxesByLayer.get(lastLayerId) || lastMergedDelta) -
                lastMergedDelta,
            );
            lastMergedDelta = 0;
          }
          lastLayerId = glyph.layerId;
          lastLiveSet = live.get(lastLayerId) || null;
        }
        if (lastLiveSet !== null && lastLiveSet.has(glyph.sourceId)) {
          append(glyph, glyph.shape, glyph.orbital);
        } else {
          merged++;
          lastMergedDelta++;
        }
      }
    }
    if (lastMergedDelta > 0) {
      boxesByLayer.set(
        lastLayerId,
        (boxesByLayer.get(lastLayerId) || lastMergedDelta) - lastMergedDelta,
      );
    }
    for (let i = 0; i < this.badges.length; i++) {
      const c = this.badges[i];
      const minAlpha = c.code ? 0.82 : 0.78;
      if (c.alpha < minAlpha) c.alpha = minAlpha;
      append(c, 0, false);
      boxesByLayer.set(c.layerId, (boxesByLayer.get(c.layerId) || 0) + 1);
    }
    for (let i = this.glyphCount; i < this._prevGlyphCount; i++) {
      this.glyphs[i].cell = null;
    }
    this._prevGlyphCount = this.glyphCount;
    return merged;
  }
}
