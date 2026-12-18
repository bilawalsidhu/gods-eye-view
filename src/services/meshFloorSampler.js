import { approxDistanceKm } from '../data/approxDistance.js';
import { heightsOf } from '../queries/heights.js';
import { findCamera, findGlobe } from '../render/rendererOf.js';

/** Construct an instance-owned meshFloorSampler service with explicit dependencies. */
export function createMeshFloorSampler({
  groundFloor,
  signal,
  eventTarget = null,
  requestFrame = globalThis.requestAnimationFrame?.bind(globalThis) ?? null,
}) {
  const {
    coarseFloorCoord,
    cachedMeshFloor,
    reportValidatedMeshFloorCell,
    meshFloorPriorReady,
    setMeshFloorPreferred,
    meshFloorPreferred,
    cachedGroundFloor,
  } = groundFloor;
  signal?.throwIfAborted();
  // The visible photogrammetric mesh can sit above the Re:Earth bare-earth DEM
  // in the google-3d regime. This module samples the mesh height at the
  // callers' points, a few probes per coarse cell, and reports them to
  // groundFloor.js, which keeps each reading that passes its gate at its own
  // point; cachedGroundFloor() then answers mesh-first, from the reading
  // nearest the asked point.
  //
  // Rationing: scene.sampleHeight forces tile-load prioritization at the probe
  // point, so sampling is (a) gated to cells NEAR the viewer — where tiles are
  // streamed and where an error is visible at all, (b) capped per call, (c) at
  // most MAX_PROBES_PER_CELL readings per cell for the session, each at a
  // point apart from the others, (d) skipped entirely outside the google-3d
  // regime. A returned-undefined probe (tiles not streamed yet) is NOT
  // latched — it retries on a later call.
  //
  // Sample acceptance is sanity-gated against the DEM prior when warm (a
  // vertical probe can hit a rooftop or another aircraft instead of pavement):
  // the mesh legitimately sits ABOVE bare earth, so the window is asymmetric.

  /** @constant {number} Max scene samples per call (one call per layer poll). */
  const MAX_SAMPLES_PER_CALL = 40;
  /** @constant {number} Scene samples taken in one frame. Each is a render of
   *  the surface under the point read back from the GPU, which the page waits
   *  for: a call's forty in one frame held that frame for hundreds of
   *  milliseconds, once a poll (once a minute of a clock played at a minute a
   *  second). The call takes the first at once and the rest one a frame. */
  const SAMPLES_PER_FRAME = 1;
  /** @constant {number} Only cells within this range of the viewer subpoint are
   *  sampled. Beyond the streamed fine-LOD area a probe returns coarse-tile heights. */
  const MAX_SAMPLE_DIST_KM = 15;
  /** @constant {number} No sampling when the camera is above this height — the
   *  streamed LOD under a high camera is coarse everywhere, so every probe
   *  would latch junk. */
  const MAX_CAMERA_HEIGHT_M = 25_000;
  /** @constant {number} Readings per cell: a cell is probed at most this
   *  many times, each at a point apart from the others, and groundFloor keeps
   *  each reading at its point (a read answers from the nearest one). */
  const MAX_PROBES_PER_CELL = 8;
  /** @constant {number} How far apart (degrees, about 17 m) a new probe must
   *  be from the cell's earlier ones to be worth taking. */
  const PROBE_APART_DEG = 0.00015;
  /** @type {Map<string, Array<{lat: number, lon: number}>>} Points probed
   *  per cell that returned a reading. */
  const _probedPoints = new Map();
  /** Scratch for probe coordinates (degrees). */
  const _scratchProbe = { lon: 0, lat: 0 };

  /**
   * True when the globe is hidden (the google-3d regime draws the mesh
   * alone) and the drawn 3D tiles have loaded what is in view; false with
   * the globe shown or no tiles drawn. Asked of the globe port once per poll.
   * The globe check matters on its own: the regime flag can still say
   * photoreal while a switch to a globe stack is loading, or after a silent
   * one, and a probe of the globe there would latch terrain as mesh.
   * @param {object} viewer
   * @returns {boolean}
   */
  function _surfaceSettled(viewer) {
    try {
      const globe = findGlobe(viewer);
      return (
        globe?.isGlobeVisible?.() === false &&
        globe.isSettled('surface') === true
      );
    } catch {
      /* mid-teardown */
    }
    return false;
  }

  /**
   * The query port to probe `viewer` with and the camera's pose, or null when
   * nothing may be probed now: another regime, a torn-down viewer, no
   * depth-texture support, a camera too high for fine tiles, or drawn tiles
   * still streaming.
   * @param {object|undefined} viewer
   * @returns {{heights: object, pose: object}|null}
   */
  function _probeHeights(viewer) {
    if (!meshFloorPreferred()) return null;
    if (!viewer || viewer.isDestroyed?.()) return null;
    const heights = heightsOf(viewer);
    // Without depth-texture support every probe throws: nothing to latch.
    if (!heights?.supported().surface) return null;
    // While tiles are mid-stream a probe can return coarse heights. Sample only when
    // tiles have settled and the camera is low enough to stream fine detail.
    let pose;
    try {
      pose = findCamera(viewer)?.pose();
    } catch {
      return null; // mid-teardown
    }
    const camH = pose?.height;
    if (!Number.isFinite(camH) || camH > MAX_CAMERA_HEIGHT_M) return null;
    if (!_surfaceSettled(viewer)) return null;
    return { heights, pose };
  }

  /** @type {Map<string|symbol, {viewer: object, points: Array<{lat: number, lon: number}>,
   *  next: number, attempted: Set<string>, sampled: number,
   *  exclude: string[]|undefined, viewerLat: number|undefined,
   *  viewerLon: number|undefined, onMissed: Function|undefined,
   *  onRefused: Function|undefined}>} Per caller (its `sets`), the points of its
   *  latest call not yet walked. The callers take turns, one sample a frame
   *  in all. */
  const _pending = new Map();
  let _frameRequested = false;

  /** Tell a caller's callback about `point`; a callback that throws stops
   *  neither the walk nor the other callers' turns. */
  function _tell(callback, point) {
    if (typeof callback !== 'function') return;
    try {
      callback(point);
    } catch (error) {
      console.warn('[meshFloorSampler] callback failed:', error);
    }
  }

  /**
   * Walk `batch`'s points from where it stopped, taking at most `budget`
   * samples. True when the batch is done: every point walked or the call's
   * budget spent.
   */
  function _walk(batch, heights, budget) {
    const { points, attempted, exclude, viewerLat, viewerLon } = batch;
    const { onMissed, onRefused } = batch;
    let taken = 0;
    while (batch.next < points.length) {
      if (batch.sampled >= MAX_SAMPLES_PER_CALL) return true;
      if (taken >= budget) return false;
      const p = points[batch.next++];
      if (!Number.isFinite(p?.lat) || !Number.isFinite(p?.lon)) continue;
      const cell = coarseFloorCoord(p.lat, p.lon);
      const key = `${cell.lat},${cell.lon}`;
      if (attempted.has(key)) continue;
      // A cell with a reading is probed again only at a point well apart
      // from the ones already probed, a few times at most, so the cell's
      // readings follow where its vehicles actually are.
      const probes = _probedPoints.get(key);
      if (
        cachedMeshFloor(cell.lat, cell.lon) != null &&
        (probes?.length >= MAX_PROBES_PER_CELL ||
          probes?.some(
            (q) =>
              Math.abs(q.lat - p.lat) < PROBE_APART_DEG &&
              Math.abs(q.lon - p.lon) < PROBE_APART_DEG,
          ))
      )
        continue;
      attempted.add(key);
      if (
        Number.isFinite(viewerLat) &&
        Number.isFinite(viewerLon) &&
        approxDistanceKm(viewerLat, viewerLon, cell.lat, cell.lon) >
          MAX_SAMPLE_DIST_KM
      ) {
        continue; // too far: tiles not streamed there, probe would be a guaranteed miss
      }
      // Probe where the caller's point is, not at the cell's centre: a
      // centre that falls on a roof would lift everything in the cell.
      _scratchProbe.lon = p.lon;
      _scratchProbe.lat = p.lat;
      const height = heights.now(_scratchProbe, { exclude });
      // A miss counts against the budget whatever its cause: past the support
      // gate a probe only throws mid-teardown, when every later cell would too.
      batch.sampled += 1;
      taken += 1;
      if (height === null) {
        _tell(onMissed, p); // tiles not loaded yet — no negative latch
        continue;
      }
      // Latch only against a real Re:Earth prior. A geoid fallback can reject valid
      // samples at elevated fields. Without a prior, a coarse tile, rooftop or aircraft
      // hit cannot be distinguished from the surface. Waiting for the DEM costs one poll.
      // `tilesLoaded` can be satisfied by coarse tiles under a high camera. A resolution
      // gate would need per-tile `geometricError`.
      const accepted = reportValidatedMeshFloorCell(p.lat, p.lon, height);
      if (!accepted) _tell(onMissed, p);
      // A spot counts as probed once the gate has judged it against a real
      // prior: accepted, or refused with the cell's DEM warm. A spot refused
      // only because the DEM was still cold is tried again later. Each spot is
      // recorded once, so a cell retried while it has no reading does not fill
      // its probe allowance with the same spot.
      if (!accepted && !meshFloorPriorReady(cell.lat, cell.lon)) continue;
      if (!accepted) _tell(onRefused, p);
      if (!probes) _probedPoints.set(key, [{ lat: p.lat, lon: p.lon }]);
      else if (
        probes.length < MAX_PROBES_PER_CELL &&
        !probes.some(
          (q) =>
            Math.abs(q.lat - p.lat) < PROBE_APART_DEG &&
            Math.abs(q.lon - p.lon) < PROBE_APART_DEG,
        )
      )
        probes.push({ lat: p.lat, lon: p.lon });
    }
    return true;
  }

  /** One frame of the next caller's pending points, then the next frame if
   *  any are left. */
  function _onFrame() {
    _frameRequested = false;
    if (signal?.aborted) {
      _pending.clear();
      return;
    }
    const first = _pending.entries().next();
    if (first.done) return;
    const [key, batch] = first.value;
    _pending.delete(key);
    // Tiles streaming or the camera up high: dropped, as a call then takes
    // nothing; the caller's next poll brings its points again.
    const probe = _probeHeights(batch.viewer);
    if (probe) {
      // Near the camera where it is now, not where it was at the call: the
      // fine tiles are streamed around it.
      if (Number.isFinite(probe.pose.lat) && Number.isFinite(probe.pose.lon)) {
        batch.viewerLat = probe.pose.lat;
        batch.viewerLon = probe.pose.lon;
      }
      // Not done: back in line behind the other callers.
      if (!_walk(batch, probe.heights, SAMPLES_PER_FRAME))
        _pending.set(key, batch);
    }
    if (_pending.size) _requestFrame();
  }

  function _requestFrame() {
    if (_frameRequested || !requestFrame) return;
    _frameRequested = true;
    requestFrame(_onFrame);
  }

  /**
   * Samples the rendered mesh height for the coarse cells containing `points`,
   * a few probes per cell, budget-capped, viewer-proximity-gated. Call ONCE per
   * layer poll (never per contact, never per frame). The first sample is
   * taken at once and the rest one a frame after it (`SAMPLES_PER_FRAME`); a
   * later call with the same `sets` takes the place of what this one has left.
   *
   * @param {object|undefined} viewer - The viewer whose renderer draws the
   *   mesh (skipped when absent/torn down). The probe asks its query port
   *   (`heightsOf`), which sees through every draw set not drawn as ground.
   * @param {Array<{lat: number, lon: number}>} points - Contact/waypoint coords.
   * @param {object} [options]
   * @param {string[]} [options.sets] - The caller's own draw set ids, seen
   *   through as well.
   * @param {number} [options.viewerLat] @param {number} [options.viewerLon]
   *   Viewer subpoint (computed once by the caller's poll).
   * @param {(point: {lat: number, lon: number}) => void} [options.onMissed] -
   *   Called with each point probed that kept no reading (tiles not loaded
   *   there, or refused by the gate), as its probe is taken: during this
   *   call or a later frame. A point whose probe is never taken (the call's
   *   budget spent, its place taken by a later call, tiles streaming when its
   *   frame comes) is not reported.
   * @param {(point: {lat: number, lon: number}) => void} [options.onRefused] -
   *   Called, after `onMissed`, with each point whose reading the gate
   *   refused against a real DEM prior; never for a point refused while the
   *   DEM there was still cold, nor for tiles not loaded.
   */
  function sampleMeshFloorCells(
    viewer,
    points,
    { sets, viewerLat, viewerLon, onMissed, onRefused } = {},
  ) {
    const exclude = Array.isArray(sets) ? sets : undefined;
    // A caller is known by its sets. A call without any (a single point, as
    // a camera asks) is its own: it never takes another's place.
    const key = exclude?.length ? exclude.join('\n') : Symbol('call');
    // Whatever this call reads, it takes the place of what the caller's last
    // call has left: those points are older than these.
    _pending.delete(key);
    const probe = _probeHeights(viewer);
    if (!probe) return;
    if (!Array.isArray(points) || !points.length) return;
    const batch = {
      viewer,
      // A copy: the caller may reuse its array for the next poll.
      points: points.slice(),
      next: 0,
      attempted: new Set(),
      sampled: 0,
      exclude,
      viewerLat,
      viewerLon,
      onMissed,
      onRefused,
    };
    // With no frames to spread over (no `requestAnimationFrame`), every read
    // is taken now, as one call took them all before.
    if (
      _walk(batch, probe.heights, requestFrame ? SAMPLES_PER_FRAME : Infinity)
    )
      return;
    _pending.set(key, batch);
    _requestFrame();
  }

  // Mesh cells apply only while the photoreal (google-3d) stack renders. The scene
  // rebroadcasts stack changes as `gev:map-stack-changed` on `eventTarget`.
  const onStack = (event) => {
    const id = event?.detail?.activeId;
    if (id) setMeshFloorPreferred(id === 'photoreal');
  };
  eventTarget?.addEventListener('gev:map-stack-changed', onStack);
  signal?.addEventListener(
    'abort',
    () => eventTarget?.removeEventListener('gev:map-stack-changed', onStack),
    { once: true },
  );
  return { MAX_SAMPLE_DIST_KM, sampleMeshFloorCells, cachedGroundFloor };
}
