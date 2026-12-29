import { gstime } from 'satellite.js';
import { satelliteOrbitClass } from '../../data/satelliteClass.js';
import { noradIdFromSatnum } from '../../sources/tle.js';
import {
  elementsCosparId,
  elementsLaunchYear,
  satrecFromElements,
} from '../../sources/orbitalElements.js';
import { reckonEarthFixed, sampleOrbit } from './motion.js';
import {
  DENSE_REFRESH_FRAMES,
  DENSE_GROUP_PATH,
  DENSE_SAMPLES_PER_FRAME_MAX,
  POINT_STYLES,
  DENSE_CREATE_CHUNK,
  ORBIT_SAMPLE_HORIZON_MS,
} from './policy.js';

export function createCatalog({ state: layerState, services, parts, source }) {
  function _abortActiveUpdates() {
    for (const controller of layerState._activeUpdateControllers)
      controller.abort();
    layerState._activeUpdateControllers.clear();
    layerState._denseLoadController?.abort();
    layerState._denseLoadController = null;
  }

  /**
   * Sample a small per-frame slice of the dense extras (round-robin); every
   * point is then reckoned from its sample each frame (rendering.js
   * _reckonPoints). At normal speed the full dense set is sampled once every
   * ~DENSE_REFRESH_FRAMES frames (~5s at 60fps), so per-frame cost stays ~35
   * propagations (~0.1 ms) even with 10K+ Starlink sats — spreading the work
   * per frame avoids the once-per-second spike a tick-sized chunk (~2K props
   * ≈ 4ms) would cause. While time plays fast, or after a seek, the slice
   * grows so each sample stays within ORBIT_SAMPLE_HORIZON_MS of the world
   * time, up to DENSE_SAMPLES_PER_FRAME_MAX a frame.
   * @param {number} worldStepMs How far the world time moved since the last
   *   frame (NaN on the first).
   */

  function _propagateDenseChunk(worldStepMs) {
    const count = layerState._denseIds.length;
    if (count === 0) return;
    const share = Math.max(
      1 / DENSE_REFRESH_FRAMES,
      Number.isFinite(worldStepMs)
        ? Math.abs(worldStepMs) / ORBIT_SAMPLE_HORIZON_MS
        : 1,
    );
    const perFrame = Math.min(
      count,
      DENSE_SAMPLES_PER_FRAME_MAX,
      Math.max(1, Math.ceil(count * share)),
    );
    const nowMs = layerState.now();
    for (let i = 0; i < perFrame; i++) {
      if (layerState._denseCursor >= count) layerState._denseCursor = 0;
      const noradId = layerState._denseIds[layerState._denseCursor++];
      if (noradId === layerState._trackedNorad) continue; // per-frame tracked path owns it
      const sat = layerState._catalog.get(noradId);
      if (!sat) continue;
      const sample = sampleOrbit(sat.satrec, nowMs, sat.orbitSample);
      if (sample) sat.orbitSample = sample;
    }
  }

  /**
   * Load the dense catalog extras (Starlink) as points-only satellites.
   * Chunked so ~10K satrec builds + initial propagations never block a
   * frame; a token guards against mode flips / catalog rebuilds mid-load.
   */

  async function _loadDenseCatalog({ signal = null } = {}) {
    if (!layerState._viewer || !parts.rendering._hasPointCollection())
      return { status: 'source-unavailable', reason: 'layer-unavailable' };
    layerState._denseLoadController?.abort();
    const resourceController = new AbortController();
    layerState._denseLoadController = resourceController;
    const loadSignal = signal
      ? AbortSignal.any([signal, resourceController.signal])
      : resourceController.signal;
    const token = ++layerState._denseLoadToken;
    layerState._denseStatus = 'loading';
    layerState._denseError = null;
    parts.controls._notifyRowControls();
    try {
      loadSignal.throwIfAborted();
      const res = await source.readGroup(DENSE_GROUP_PATH, {
        signal: loadSignal,
      });
      if (!res.ok) {
        console.warn(
          `[Data:Satellites] Dense group '${DENSE_GROUP_PATH}' fetch failed (${res.status})`,
        );
        _denseLoadFailed(token, `feed unavailable (${res.status})`);
        return {
          status: 'source-unavailable',
          reason: `feed unavailable (${res.status})`,
        };
      }
      const text = res.text;
      loadSignal.throwIfAborted();
      if (
        token !== layerState._denseLoadToken ||
        layerState._params.catalog !== 'dense'
      ) {
        return { status: 'superseded', reason: 'dense-load-superseded' };
      }

      const entries = parts.orbits.parseTLE(text);
      const style = POINT_STYLES.dense;
      const nowMs = layerState.now();
      const gmst = gstime(new Date(nowMs));
      let added = 0;

      for (let start = 0; start < entries.length; start += DENSE_CREATE_CHUNK) {
        loadSignal.throwIfAborted();
        if (
          token !== layerState._denseLoadToken ||
          layerState._params.catalog !== 'dense' ||
          !parts.rendering._hasPointCollection()
        ) {
          return { status: 'superseded', reason: 'dense-load-superseded' };
        }
        const end = Math.min(start + DENSE_CREATE_CHUNK, entries.length);
        for (let i = start; i < end; i++) {
          const entry = entries[i];
          const satrec = satrecFromElements(entry);
          if (!satrec || satrec.error !== 0) continue;
          const noradId = noradIdFromSatnum(satrec.satnum);
          if (layerState._catalog.has(noradId)) continue; // core catalog keeps priority
          // Its first sample places it now and moves it from then on.
          const orbitSample = sampleOrbit(satrec, nowMs);
          if (!orbitSample) continue;

          layerState._catalog.set(noradId, {
            name: entry.name,
            satrec,
            group: 'dense',
            groups: ['starlink'],
            constellation: 'starlink',
            countryCode: 'US',
            orbitClass: satelliteOrbitClass(satrec),
            launchYear: elementsLaunchYear(entry),
            line1: entry.line1,
            cosparId: elementsCosparId(entry),
            line2: entry.line2,
            // The dense feed is CelesTrak's Starlink group.
            satelliteClass: 'starlink',
            ucs: null,
            satcat: null,
            sensor: null,
            orbitSample,
          });
          parts.rendering._addPoint(
            noradId,
            reckonEarthFixed(orbitSample, nowMs, gmst, { x: 0, y: 0, z: 0 }),
            style,
          );
          layerState._denseIds.push(noradId);
          layerState._denseStale ||= Boolean(res.stale);
          added++;
        }
        // Yield to the event loop between chunks.
        await new Promise((resolve) => setTimeout(resolve, 0));
        loadSignal.throwIfAborted();
      }

      // A 200 that yields nothing usable is still a failed load — an empty body,
      // an HTML error page the proxy passed through, or a feed of TLEs the core
      // catalog already owns. Treating it as success is the same lie as treating
      // a 502 as success, just through a different door.
      if (added === 0) {
        console.warn(
          `[Data:Satellites] Dense group '${DENSE_GROUP_PATH}' returned no usable satellites`,
        );
        _denseLoadFailed(token, 'feed returned no satellites');
        return {
          status: 'source-unavailable',
          reason: 'feed returned no satellites',
        };
      }

      layerState._count = layerState._points.size;
      layerState._catalogRevision++;
      parts.rendering?._syncSpotlight?.();
      layerState.coverageChanged();
      layerState._denseStatus = 'ready';
      layerState._countCompletedAt = Date.now();
      layerState._denseFallback = false;
      console.log(
        `[Data:Satellites] Dense catalog: +${added} ${DENSE_GROUP_PATH} (points only)`,
      );
      // The panel would otherwise keep the pre-load count and legend until the
      // next natural refresh — up to the 5-minute catalog interval.
      parts.controls._notifyRowControls();
      // After a core rebuild a tracked Starlink is added again here, its dot
      // shown and its ring gone: its dot is hidden again and its ring drawn.
      parts.tracking._reconcileTrackedMarks();
      parts.tracking._applyPendingTrackingRestore();
      return { status: 'ready', added };
    } catch (e) {
      if (loadSignal.aborted || e?.name === 'AbortError') {
        return {
          status: 'cancelled',
          reason: String(loadSignal.reason || 'aborted'),
        };
      }
      console.warn('[Data:Satellites] Dense catalog load failed:', e);
      _denseLoadFailed(token, 'feed unreachable');
      return { status: 'source-unavailable', reason: 'feed unreachable' };
    } finally {
      if (layerState._denseLoadController === resourceController)
        layerState._denseLoadController = null;
    }
  }

  /**
   * Settle a failed dense load: drop any partial chunk, return the layer to the
   * core catalog, and leave the reason on the chip. Reverting the param is the
   * point — a chip that reads ACTIVE over an empty sky is a lie.
   * @param {number} token The load token that failed.
   * @param {string} reason Short operator-facing cause.
   */

  function _denseLoadFailed(token, reason) {
    // A newer load (or a mode flip) already owns the state — say nothing.
    if (token !== layerState._denseLoadToken) return;
    // Separate from _denseStatus, which stays 'failed' for the chip: the
    // fallback core count is pending until the next core load or an explicit
    // core choice.
    layerState._denseFallback = true;
    layerState._params.catalog = 'core';
    _removeDenseCatalog();
    // Back on core, Starlink is off: hide the core catalog's own Starlink
    // points again, and say so in the class choice.
    if (layerState._params.classes)
      layerState._params.classes = {
        ...layerState._params.classes,
        starlink: false,
      };
    parts.controls._applyClassVisibility();
    layerState._denseStatus = 'failed';
    layerState._denseError = reason;
    parts.controls._notifyRowControls();
  }

  /** Remove all dense extras (catalog entries, points, tracking if needed). */

  function _removeDenseCatalog() {
    layerState._denseLoadController?.abort();
    layerState._denseLoadController = null;
    layerState._denseLoadToken++; // cancel any in-flight dense load
    if (
      layerState._trackedNorad !== null &&
      layerState._catalog.get(layerState._trackedNorad)?.group === 'dense'
    ) {
      parts.tracking._clearTracking();
    }
    for (const noradId of layerState._denseIds) {
      parts.rendering._removePoint(noradId);
      layerState._catalog.delete(noradId);
    }
    layerState._denseIds = [];
    layerState._denseStale = false;
    layerState._denseCursor = 0;
    layerState._count = layerState._points.size;
    layerState._catalogRevision++;
    parts.rendering?._syncSpotlight?.();
    layerState.coverageChanged();
  }
  return {
    _abortActiveUpdates,
    _propagateDenseChunk,
    _loadDenseCatalog,
    _denseLoadFailed,
    _removeDenseCatalog,
  };
}
