import {
  FLOOR_REREAD_ATTEMPTS,
  FLOOR_REREAD_MAX_ATTEMPTS,
  FLOOR_REREAD_MS,
  FLOOR_WARM_PER_POLL,
  TRANSIT_POLL_MS,
  TERRAIN_HEIGHT_CACHE_MAX,
  TERRAIN_HEIGHT_FRESH_MS,
  TERRAIN_NEED,
  TERRAIN_READ_BUDGET_MS,
  TERRAIN_READ_WINDOW_MS,
  TERRAIN_REFRESH_BUDGET_MS,
  TERRAIN_SETTLE_MS,
  withinViewBounds,
} from './policy.js';
import { heightsOf } from '../../queries/heights.js';
import { readFix } from '../../data/contactPlayback.js';
import { HEIGHT_SAMPLE_MAX_ALTITUDE_M } from '../../data/transitPolicy.js';

/** Surface preparation off the render path, shared by markers and history. */
export function createHeight({ state, services, parts }) {
  const { governorRequestRender } = services.render;
  const {
    cachedGroundFloor,
    neighborFloorM,
    warmGroundFloor,
    coarseFloorCoord,
    GROUND_FLOOR_LIFT_M,
  } = services.ground;

  /**
   * Whether ground matters at this camera. Above the gate a few metres of
   * terrain are invisible, so the fleet renders on the ellipsoid and nothing
   * is warmed — a national view must not queue a country's worth of cells.
   * @returns {boolean}
   */
  function nearGround() {
    return parts.rendering.cameraHeightM() <= HEIGHT_SAMPLE_MAX_ALTITUDE_M;
  }

  // A regional poll can finish all its retries before the descent. Wake
  // the existing bounded cycle once on entry, off the camera/render path.
  let wasNearGround = null;
  function syncGroundGate() {
    const near = nearGround();
    const entering = near && wasNearGround === false;
    wasNearGround = near;
    if (!entering || !state._vehicles.size) return;
    if (state._floorTimer) {
      // Reuse a pending pass on rapid reversals instead of queuing more.
      state._floorAttempts = 0;
      return;
    }
    state._floorTimer = setTimeout(anchorFloors, 0);
  }

  const terrainPoint = { lon: 0, lat: 0 };
  const AGAINST_TERRAIN = Object.freeze({ against: 'terrain' });
  /** Point key → `{ h, at }`: the height read there and when. */
  const terrainHeights = new Map();
  /** Floor cell → the last height read anywhere in that cell. */
  const terrainCells = new Map();
  let terrainWindowAt = -Infinity;
  let terrainTrailMs = 0;
  let terrainMarkerMs = 0;
  let terrainRefreshMs = 0;
  // Per need: when the round of re-reads under way began (Infinity outside
  // one), whether a pass in this window met a kept point due a re-read, and
  // whether the window left one of the round unread; see terrainHeight.
  const terrainRoundAt = [Infinity, Infinity, Infinity];
  const terrainRoundMet = [false, false, false];
  const terrainRoundLeft = [false, false, false];
  /** Drawn points a pass left unread or due a re-read; see rereadFloors. */
  let terrainWaiting = 0;
  let passing = false;
  /** When the globe last had terrain tiles loading or reported a load. */
  let terrainChangedAt = -Infinity;
  let terrainLoadsSeen = NaN;
  /** The globe's `surfaceVersion` the kept heights were read from. */
  let terrainSurfaceRead = null;

  /** A number unique to a point on a 1e-5° grid. */
  function gridKey(lat, lon) {
    return (
      (Math.round(lat * 1e5) + 9e6) * 36000001 + Math.round(lon * 1e5) + 18e6
    );
  }

  function terrainCacheLimit() {
    const cap = state._volumeCap?.maxTerrainEntries;
    return Number.isSafeInteger(cap) && cap > 0
      ? Math.min(cap, TERRAIN_HEIGHT_CACHE_MAX)
      : TERRAIN_HEIGHT_CACHE_MAX;
  }

  function trimOldest(map, limit) {
    if (map.size <= limit) return;
    for (const old of map.keys()) {
      map.delete(old);
      if (map.size <= limit) break;
    }
  }

  /** Apply a changed volume cap immediately, retaining the newest insertions. */
  function trimTerrainCache() {
    const limit = terrainCacheLimit();
    trimOldest(terrainHeights, limit);
    trimOldest(terrainCells, limit);
  }

  function makeRoom(map, limit) {
    if (map.size >= limit) trimOldest(map, limit - Math.max(1, limit >> 2));
  }

  function clearTerrainHeights() {
    terrainHeights.clear();
    terrainCells.clear();
    terrainWindowAt = -Infinity;
    terrainRoundAt.fill(Infinity);
    terrainRoundLeft.fill(false);
    terrainLoadsSeen = NaN;
  }

  /** A drawn point waits for a read: a pass comes back for it. */
  function wait(need) {
    if (need === TERRAIN_NEED.HISTORY) return;
    terrainWaiting++;
    // Past the cycle's cap, a point left waiting outside a pass brings one more.
    if (
      !passing &&
      !state._floorTimer &&
      state._floorAttempts <= FLOOR_REREAD_MAX_ATTEMPTS + 1
    )
      state._floorTimer = setTimeout(rereadFloors, FLOOR_REREAD_MS);
  }

  /**
   * The loaded terrain's height at a point: a height (kept or borrowed when
   * the read is put off); null when none is loaded and none kept; undefined
   * when put off with nothing kept or borrowed. Reuse and budgets are in
   * policy.js.
   *
   * Requests come in the same order every pass. Once a window leaves kept
   * points unread, later windows re-read only points not read since it
   * began, until a window with a pass leaves none of them unread: only a
   * pass asks for every vehicle. The selected vehicle's
   * own position is outside the rounds: it is re-read whenever it falls due.
   * Without that, the first points would be re-read forever and the rest
   * never.
   */
  function terrainHeight(lat, lon, cell, need, selected) {
    const now = performance.now();
    if (now - terrainWindowAt >= TERRAIN_READ_WINDOW_MS) {
      for (let i = 0; i < terrainRoundAt.length; i++) {
        if (terrainRoundLeft[i]) {
          if (terrainRoundAt[i] === Infinity)
            terrainRoundAt[i] = terrainWindowAt;
        } else if (terrainRoundMet[i]) terrainRoundAt[i] = Infinity;
        terrainRoundMet[i] = terrainRoundLeft[i] = false;
      }
      terrainWindowAt = now;
      terrainTrailMs = terrainMarkerMs = terrainRefreshMs = 0;
      const loads = parts.rendering.terrainLoads();
      if (!parts.rendering.terrainSettled() || loads !== terrainLoadsSeen) {
        terrainChangedAt = now;
        terrainLoadsSeen = loads;
      }
    }
    const key = gridKey(lat, lon);
    const held = terrainHeights.get(key);
    if (
      held &&
      (now - held.at < TERRAIN_HEIGHT_FRESH_MS ||
        held.at >= terrainChangedAt + TERRAIN_SETTLE_MS)
    )
      return held.h;
    const marker = need === TERRAIN_NEED.MARKER;
    if (held && passing) terrainRoundMet[need] = true;
    const share = need === TERRAIN_NEED.HISTORY ? 0.25 : 1;
    const half = TERRAIN_READ_BUDGET_MS / 2;
    const affordable = marker
      ? !held ||
        (terrainMarkerMs < half &&
          terrainTrailMs + terrainMarkerMs < TERRAIN_READ_BUDGET_MS &&
          terrainRefreshMs + terrainMarkerMs < TERRAIN_REFRESH_BUDGET_MS &&
          (selected || held.at < terrainRoundAt[need]))
      : terrainTrailMs + Math.min(terrainMarkerMs, half) <
          TERRAIN_READ_BUDGET_MS * share &&
        (!held ||
          (terrainRefreshMs + Math.min(terrainMarkerMs, half) <
            TERRAIN_REFRESH_BUDGET_MS * share &&
            held.at < terrainRoundAt[need]));
    if (!affordable) {
      wait(need);
      if (held) {
        if (held.at < terrainRoundAt[need]) terrainRoundLeft[need] = true;
        return held.h;
      }
      const borrowed = terrainCells.get(cell);
      if (borrowed !== undefined) return borrowed;
      return undefined;
    }
    terrainPoint.lon = lon;
    terrainPoint.lat = lat;
    const rendered = heightsOf(state._viewer).now(
      terrainPoint,
      AGAINST_TERRAIN,
    );
    const spent = performance.now() - now;
    if (marker) terrainMarkerMs += spent;
    else {
      terrainTrailMs += spent;
      if (held) terrainRefreshMs += spent;
    }
    // A tile that left the globe keeps the height it gave.
    if (rendered === null) return held?.h ?? null;
    const limit = terrainCacheLimit();
    if (held) {
      held.h = rendered;
      held.at = now;
    } else {
      makeRoom(terrainHeights, limit);
      terrainHeights.set(key, { h: rendered, at: now });
    }
    makeRoom(terrainCells, limit);
    terrainCells.set(cell, rendered);
    return rendered;
  }

  /**
   * The floor under a vehicle, and the best fallback if its own cell is cold.
   * @param {number} lat
   * @param {number} lon
   * @param {object|null} [entry] The vehicle (its QA fixture floor and key).
   * @param {number} [need] How much the answer matters; see TERRAIN_NEED.
   * @returns {{cell: string, height: number|null, prior: number|null, deferred?: true}}
   */
  function requestHeight(lat, lon, entry = null, need = TERRAIN_NEED.PATH) {
    const coarse = coarseFloorCoord(lat, lon);
    const cell = `${coarse.lat},${coarse.lon}`;
    const fixtureFloor =
      entry?.qaFloorM ?? state._qaFixtureFloors?.get(entry?.key);
    if (Number.isFinite(fixtureFloor))
      return { cell, height: fixtureFloor, prior: null };
    let deferred = false;
    // On a terrain globe, use the loaded surface under the marker. This reads
    // tiles already loaded and does not launch a terrain request.
    const globe = parts.rendering.globeSurface();
    // A height belongs to the surface it was read from; the version moves
    // with the terrain provider, the globe shown or hidden, and the 3D tilesets
    // shown. Read on every request, hidden or flat included, so no change
    // between two reads is missed.
    const surface = parts.rendering.surfaceVersion();
    if (surface !== terrainSurfaceRead) {
      clearTerrainHeights();
      terrainSurfaceRead = surface;
    }
    if (globe !== 'none') {
      if (globe === 'flat')
        return { cell, height: GROUND_FLOOR_LIFT_M, prior: null };
      const rendered = terrainHeight(
        lat,
        lon,
        cell,
        need,
        entry !== null && entry.key === state._selectedKey,
      );
      if (Number.isFinite(rendered))
        return { cell, height: rendered + GROUND_FLOOR_LIFT_M, prior: null };
      deferred = rendered === undefined;
    }
    const floor = cachedGroundFloor(lat, lon);
    if (Number.isFinite(floor)) {
      return { cell, height: floor + GROUND_FLOOR_LIFT_M, prior: null };
    }
    // Left for a later window, not missed: nothing to warm or borrow.
    if (deferred) return { cell, height: null, prior: null, deferred: true };
    if (!nearGround()) {
      // Far enough away that the ellipsoid is indistinguishable from the
      // street: draw, do not wait, do not warm.
      return { cell, height: null, prior: 0 };
    }
    const neighbour = neighborFloorM(coarse);
    return {
      cell,
      height: null,
      // A neighbouring floor is a coarse prior, never a clearance guarantee.
      prior: Number.isFinite(neighbour)
        ? neighbour + GROUND_FLOOR_LIFT_M
        : null,
    };
  }

  const newestFix = {};
  let cellCursors = new WeakMap();
  let budgetAt = -Infinity;
  let demUsed = new Set(),
    meshUsed = 0;
  function rereadFloors() {
    state._floorTimer = null;
    if (!state._enabled) return;
    passing = true;
    terrainWaiting = 0;
    const onGround = nearGround(),
      candidates = [];
    const entries = [...state._vehicles.values()].filter(
      (entry) =>
        entry.key === state._selectedKey ||
        state._visible.has(entry) ||
        withinViewBounds(state._viewBounds, entry.segment?.from || entry.to),
    );
    // The budget goes in request order: paths on screen before those off it.
    const rank = (entry) =>
      entry.key === state._selectedKey ? 0 : state._visible.has(entry) ? 1 : 2;
    entries.sort((a, b) => rank(a) - rank(b));
    // Every vehicle's own position before any trail: the first trails of a
    // pass must not spend the budget the last markers are waiting on.
    const markers = entries.map((entry) => {
      const fix = readFix(entry.track, entry.track.count - 1, newestFix);
      return {
        lat: fix.lat,
        lon: fix.lon,
        answer: requestHeight(fix.lat, fix.lon, entry, TERRAIN_NEED.MARKER),
      };
    });
    for (const [i, entry] of entries.entries()) {
      const newest = markers[i];
      const cells = new Map();
      const collect = (point, answer) => {
        if (!onGround) return;
        // A cell keeps the last point offered in it: the path is walked
        // oldest first, so that is where the vehicle is now or about to be,
        // and the mesh sampler reads the surface there.
        const held = cells.get(answer.cell);
        if (held) {
          held.lat = point.lat;
          held.lon = point.lon;
        } else if (!answer.deferred)
          cells.set(answer.cell, {
            lat: point.lat,
            lon: point.lon,
            cell: answer.cell,
            warm: answer.height !== null,
          });
      };
      parts.trails.prepareEntry(entry, collect);
      const { answer } = newest;
      entry.heightCell = answer.cell;
      // The selected vehicle's path also offers its history, newest segment
      // first; the vehicle's own cell is read where its newest fix is, and is
      // offered from the marker's answer when the path's read of that fix was
      // put off.
      collect(newest, answer);
      if (answer.height !== null) {
        entry.heightM = answer.height;
        entry.heightResolved = true;
        if (entry.heightPending) {
          entry.heightPending = false;
          state._visibilityDirty = true;
        }
      }
      candidates.push({
        entry,
        cells: [...cells.values()],
        cursor: 0,
        start: cellCursors.get(entry) || 0,
      });
    }
    const selectedCells =
      candidates[0]?.entry.key === state._selectedKey
        ? candidates[0].cells.slice(0, 12)
        : [];
    const ordered = [...selectedCells],
      seen = new Set(selectedCells.map((cell) => cell.cell));
    const start = candidates.length
      ? state._floorCursor % candidates.length
      : 0;
    let remaining = true;
    while (remaining) {
      remaining = false;
      for (let i = 0; i < candidates.length; i++) {
        const candidate = candidates[(start + i) % candidates.length];
        if (candidate.cursor >= candidate.cells.length) continue;
        const index =
          (candidate.start + candidate.cursor++) % candidate.cells.length;
        const cell = candidate.cells[index];
        remaining = true;
        if (!seen.has(cell.cell)) {
          seen.add(cell.cell);
          ordered.push({
            ...cell,
            entry: candidate.entry,
            next: (index + 1) % candidate.cells.length,
          });
        }
      }
    }
    state._floorCursor += FLOOR_WARM_PER_POLL;
    const dem = [],
      mesh = [];
    for (const cell of ordered) {
      let admitted = false;
      if (
        !cell.warm &&
        (demUsed.has(cell.cell) || demUsed.size < FLOOR_WARM_PER_POLL)
      ) {
        demUsed.add(cell.cell);
        dem.push(cell);
        admitted = true;
      }
      if (cell.warm && meshUsed + mesh.length < 40) {
        mesh.push(cell);
        admitted = true;
      }
      if (admitted && cell.entry) cellCursors.set(cell.entry, cell.next);
    }
    meshUsed += mesh.length;
    for (let i = 0; i < dem.length; i += 8)
      warmGroundFloor(dem.slice(i, i + 8));
    parts.rendering.sampleMeshFloors(mesh);
    // Cached completions can be adopted now; asynchronous completions are
    // adopted by the next bounded reread.
    for (const entry of entries) parts.trails.prepareEntry(entry);
    parts.rendering.requestVisibility();
    governorRequestRender('transit-floor');
    passing = false;
    // A pass that left a drawn point waiting for a terrain read comes back
    // for it, up to FLOOR_REREAD_MAX_ATTEMPTS: terrain that keeps loading
    // keeps points falling due.
    const attempt = state._floorAttempts++;
    if (
      attempt < FLOOR_REREAD_ATTEMPTS ||
      (terrainWaiting > 0 && attempt < FLOOR_REREAD_MAX_ATTEMPTS)
    )
      state._floorTimer = setTimeout(rereadFloors, FLOOR_REREAD_MS);
  }

  /** Start a fresh re-read cycle. Called once per poll, never per frame. */
  function anchorFloors() {
    if (state._floorTimer) {
      clearTimeout(state._floorTimer);
      state._floorTimer = null;
    }
    state._floorAttempts = 0;
    const now = performance.now();
    if (now - budgetAt >= TRANSIT_POLL_MS) {
      demUsed = new Set();
      meshUsed = 0;
      budgetAt = now;
    }
    rereadFloors();
  }

  function clear() {
    wasNearGround = null;
    budgetAt = -Infinity;
    cellCursors = new WeakMap();
    demUsed.clear();
    meshUsed = 0;
    if (state._floorTimer) {
      clearTimeout(state._floorTimer);
      state._floorTimer = null;
    }
    state._floorAttempts = 0;
    state._heightDirty.clear();
    clearTerrainHeights();
  }

  return {
    nearGround,
    syncGroundGate,
    trimTerrainCache,
    requestHeight,
    anchorFloors,
    rereadFloors,
    clear,
  };
}
