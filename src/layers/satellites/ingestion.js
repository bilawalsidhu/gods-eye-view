import { gstime } from 'satellite.js';
import { msg } from '../../i18n/index.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { finiteVector } from '../../geo/vector.js';
import {
  classificationGroupsFor,
  resolveSatelliteConstellation,
  resolveSatelliteCountryCode,
  satelliteOrbitClass,
} from '../../data/satelliteClass.js';
import { noradIdFromSatnum } from '../../sources/tle.js';
import {
  elementsCatalogNumber,
  elementsCosparId,
  elementsLaunchYear,
  satrecFromElements,
} from '../../sources/orbitalElements.js';
import { reckonEarthFixed, sampleOrbit } from './motion.js';
import { ISS_NORAD, resolveCatalogGroups } from './policy.js';
import { classifySatellite, parseSatcatCsv } from './classes.js';
import { matchImagingSensor } from './sensors.js';

/**
 * How long a catalog rebuild waits for SATCAT before it classifies without
 * it, ms. SATCAT can hang for the proxy's whole upstream timeout (20 s); the
 * late answer reclassifies in place.
 */
export const SATCAT_WAIT_MS = 3000;

/**
 * How long a complete, current SATCAT read is kept before the layer asks
 * again, ms. SATCAT changes daily and the proxy caches it a day, so the
 * five-minute TLE update does not read all eleven groups each time.
 */
export const SATCAT_KEEP_MS = 6 * 60 * 60 * 1000;

/**
 * The status line's text when an update leaves groups out, or null: CelesTrak
 * groups first (the bulk of the catalog), else the amateur observers' feed.
 * English data; the panel translates it through FEED_ERROR_PATTERNS
 * (ui/statusText.js).
 */
export function groupOutageText(failed) {
  const celestrak = failed.filter((group) => group.source == null);
  // i18n-ignore: English data; the panel shows it through FEED_ERROR_PATTERNS (ui/statusText.js)
  if (celestrak.length)
    return `${celestrak.length} CelesTrak group${celestrak.length === 1 ? '' : 's'} unavailable`;
  const other = failed.find((group) => group.source);
  // i18n-ignore: English data, as above
  return other ? `${other.source} feed unavailable` : null;
}

/**
 * The layer's catalog reads. `services.stage(name, 'start' | 'end')`, when
 * given, is told where each poll spends its time: 'satellites.poll.read' around
 * each group's element-set parse, 'satellites.poll.take' around taking the new
 * catalog into the layer. Each start has its end, even when what it marks
 * throws. Errors thrown by `stage` are ignored: the poll runs exactly as
 * without it. Without it nothing is told.
 */
export function createIngestion({
  state: layerState,
  services,
  parts,
  source,
  extraGroups = [],
}) {
  /**
   * Tell `services.stage`, when given, that a poll stage starts or ends.
   * What it throws is dropped, so the poll runs as it would without it.
   */
  function _stage(name, edge) {
    try {
      const stage = services.stage;
      if (typeof stage === 'function') stage.call(services, name, edge);
    } catch {
      // Marks only describe the poll; they never change it.
    }
  }

  const catalogGroups = resolveCatalogGroups(
    extraGroups?.length ? extraGroups : source?.extraGroups,
  );
  /**
   * The local packs the classes and zoom steps are read from: the UCS pack
   * and the imaging-sensor pack. Neither is needed to render: a failed read
   * leaves the last pack (or none) and classification falls back to names
   * and groups.
   */
  async function _readLocalEvidence() {
    const ucs = layerState._ucs
      ? Promise.resolve(layerState._ucs)
      : Promise.resolve()
          .then(() => source.readUcs?.())
          .then((pack) => (pack instanceof Map ? pack : null))
          .catch((error) => {
            console.warn('[Data:Satellites] UCS pack unavailable:', error);
            return null;
          });
    // The sensor pack only adds zoom steps in the orbital view; without it
    // every satellite keeps the base steps.
    const sensors = layerState._sensors
      ? Promise.resolve(layerState._sensors)
      : Promise.resolve()
          .then(() => source.readSensors?.())
          .then((index) => (index?.byNorad instanceof Map ? index : null))
          .catch((error) => {
            console.warn(
              '[Data:Satellites] Imaging sensor pack unavailable:',
              error,
            );
            return null;
          });
    const [pack, sensorIndex] = await Promise.all([ucs, sensors]);
    if (pack) layerState._ucs = pack;
    if (sensorIndex) layerState._sensors = sensorIndex;
  }

  /**
   * CelesTrak SATCAT for every SATCAT-enabled group (not `classified` or
   * extra groups with `satcat: false`): type and status, which refine the
   * classes. Groups previously observed returning 400/404 are skipped to
   * prevent retry storms.
   * @returns {Promise<Array<{records: Map, stale: boolean}|{unsupported: true}|null>>}
   */
  function _readSatcat(signal) {
    if (typeof source.readSatcat !== 'function') return Promise.resolve([]);
    // A complete, current read is kept; a stale or failed one is asked again.
    if (
      layerState._satcatState === 'current' &&
      Date.now() - layerState._satcatReadAtMs < SATCAT_KEEP_MS
    )
      return Promise.resolve([]);
    const supported = catalogGroups.filter(
      (groupDef) =>
        groupDef.satcat &&
        !layerState._satcatUnsupportedGroups?.has(groupDef.path),
    );
    if (!supported.length) return Promise.resolve([]);
    return Promise.all(
      supported.map((groupDef) =>
        source
          .readSatcat(groupDef.path, { signal })
          .then((res) => {
            if (res?.ok) {
              return {
                records: parseSatcatCsv(res.text),
                stale: Boolean(res.stale),
              };
            }
            if (res?.status === 400 || res?.status === 404) {
              layerState._satcatUnsupportedGroups?.add(groupDef.path);
              return { unsupported: true };
            }
            return null;
          })
          .catch((error) => {
            if (signal.aborted || error?.name === 'AbortError') throw error;
            return null;
          }),
      ),
    );
  }

  /**
   * Merge SATCAT reads and say how current they are: 'current', 'stale' (a
   * group came from the proxy's last copy) or 'unavailable' (a group failed;
   * its earlier records, if any, stay).
   */
  function _mergeSatcat(groups) {
    let satcatState = 'current';
    let considered = 0;
    for (const group of groups) {
      if (group?.unsupported) continue;
      considered += 1;
      if (!group) {
        satcatState = 'unavailable';
        continue;
      }
      if (group.stale && satcatState === 'current') satcatState = 'stale';
      for (const [noradId, record] of group.records) {
        // A group served from the proxy's last copy never overrules a
        // current read of the same object, from this merge or an earlier one.
        const held = layerState._satcat.get(noradId);
        if (group.stale && held && !held.stale) continue;
        layerState._satcat.set(
          noradId,
          group.stale ? { ...record, stale: true } : record,
        );
      }
    }
    if (!considered) return;
    const changed = layerState._satcatState !== satcatState;
    layerState._satcatState = satcatState;
    layerState._satcatReadAtMs = Date.now();
    if (satcatState !== 'current')
      console.warn(`[Data:Satellites] SATCAT ${satcatState}: classes may lag`);
    // The row's info line says so (getRowControls).
    if (changed) parts.controls._notifyRowControls();
  }

  /**
   * Classify the catalog again once SATCAT lands after it was built: only
   * entries whose SATCAT record changed are read again; a changed class
   * restyles its point and refreshes visibility, the legend and the overlay.
   */
  function _reclassifyFromSatcat() {
    let changed = false;
    let metadataChanged = false;
    for (const [noradId, sat] of layerState._catalog) {
      if (sat.group === 'dense') continue;
      const satcat = layerState._satcat.get(noradId) || null;
      if (satcat === sat.satcat) continue;
      sat.satcat = satcat;
      // The Cockpit identity (owner, COSPAR id) reads SATCAT too.
      sat.cockpitIdentity = undefined;
      const next = classifySatellite({
        noradId,
        name: sat.name,
        group: sat.group,
        groups: classificationGroupsFor(sat.groups),
        ucs: sat.ucs,
        satcat,
        launchYear: sat.launchYear,
      });
      const nextCountry = resolveSatelliteCountryCode({
        ucs: sat.ucs,
        satcat,
        satelliteClass: next,
        constellation: sat.constellation,
      });
      if (nextCountry !== sat.countryCode) {
        sat.countryCode = nextCountry;
        metadataChanged = true;
      }
      if (next === sat.satelliteClass) continue;
      sat.satelliteClass = next;
      changed = true;
      if (layerState._points.has(noradId))
        parts.rendering._setPointStyle(
          noradId,
          parts.controls._pointStyleFor(noradId, sat.group),
        );
    }
    if (!changed) {
      if (metadataChanged) parts.rendering?._syncSpotlight?.();
      return;
    }
    parts.controls._applyClassVisibility();
    layerState._catalogRevision++;
    parts.controls._notifyRowControls();
  }

  /** Resolve null after `ms`, or at once when `signal` aborts. */
  function _waitOrAbort(ms, signal) {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms, null);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          resolve(null);
        },
        { once: true },
      );
    });
  }

  const methods = {
    async update(viewer, { signal = null } = {}) {
      const trackingRefreshEpoch = ++layerState._trackingRefreshEpoch;
      // Do NOT pre-seed `_lastTrackingRefreshOutcome` as `source-unavailable`
      // while initial CelesTrak group fetches are in flight: an in-flight or
      // aborted refresh must not trigger a false transient `load failed` /
      // `source-unavailable` verdict before the group requests settle.
      const resourceController = new AbortController();
      layerState._activeUpdateControllers.add(resourceController);
      const updateSignal = signal
        ? AbortSignal.any([signal, resourceController.signal])
        : resourceController.signal;
      try {
        updateSignal.throwIfAborted();
        // Load all configured groups in parallel; a failed/empty group degrades
        // gracefully (parseTLE of an upstream error body yields []).
        const localEvidence = _readLocalEvidence();
        const satcat = _readSatcat(updateSignal);
        // An abort can reject this before the groups settle and it is awaited.
        satcat.catch(() => {});
        const results = await Promise.all(
          catalogGroups.map(async (groupDef) => {
            try {
              const res = await source.readGroup(groupDef.path, {
                signal: updateSignal,
              });
              if (!res.ok) return { ...groupDef, entries: [], ok: false };
              let entries;
              _stage('satellites.poll.read', 'start');
              try {
                entries = parts.orbits.parseTLE(res.text);
              } finally {
                _stage('satellites.poll.read', 'end');
              }
              updateSignal.throwIfAborted();
              return {
                ...groupDef,
                entries,
                ok: entries.length > 0,
                stale: Boolean(res.stale),
              };
            } catch (error) {
              if (updateSignal.aborted || error?.name === 'AbortError')
                throw error;
              return { ...groupDef, entries: [], ok: false };
            }
          }),
        );
        await localEvidence;
        // SATCAT only refines classes: wait a moment for it, then classify
        // with what is held and let a late answer reclassify in place.
        const satcatInTime = await Promise.race([
          satcat.then((groups) => ({ groups })),
          _waitOrAbort(SATCAT_WAIT_MS, updateSignal),
        ]).catch(() => null);
        updateSignal.throwIfAborted();
        if (trackingRefreshEpoch !== layerState._trackingRefreshEpoch) return;
        if (satcatInTime) _mergeSatcat(satcatInTime.groups);
        else
          satcat
            .then((groups) => {
              if (
                updateSignal.aborted ||
                !layerState._enabled ||
                trackingRefreshEpoch !== layerState._trackingRefreshEpoch
              )
                return;
              _mergeSatcat(groups);
              _reclassifyFromSatcat();
            })
            .catch(() => {});

        const failedGroups = results.filter((r) => !r.ok);
        const failed = failedGroups.map((r) => r.path);
        if (failed.length > 0) {
          console.warn(
            `[Data:Satellites] Groups failed or empty: ${failed.join(', ')}`,
          );
        }
        console.log(
          `[Data:Satellites] Loaded ${results.map((r) => `${r.tag}:${r.entries.length}`).join(' ')}`,
        );

        // CelesTrak outage guard: if EVERY group failed, bail BEFORE clearing.
        // Wiping the collection + catalog here would blank every satellite
        // while the chip still read "just now". Keep the existing (stale)
        // catalog on screen and surface the outage instead — do NOT stamp
        // _lastUpdate.
        // The amateur observers' group alone is not a catalog: CelesTrak's
        // groups decide.
        if (results.every((r) => !r.ok || r.source)) {
          // English data (stats reach the voice tools); the panel translates it.
          layerState._lastError = msg('CelesTrak unreachable');
          layerState._partialFailedCount = 0;
          layerState._lastTrackingRefreshOutcome = {
            epoch: trackingRefreshEpoch,
            status: 'source-unavailable',
            failedGroups: [...failed],
          };
          console.warn(
            '[Data:Satellites] All CelesTrak groups failed — keeping existing catalog, surfacing outage',
          );
          // Re-apply dense mode is skipped (no fresh core catalog); tracking untouched.
          return;
        }

        // At least one group loaded — proceed with a fresh rebuild. Keep the
        // human diagnostic in `_lastError` and mark `_partialFailedCount` so
        // `getStats()` reports degraded (row-level notice, no `LOAD FAILED`
        // flash while live satellites are on screen).
        layerState._lastError = groupOutageText(failedGroups);
        layerState._partialFailedCount = failedGroups.length;

        // Clear existing
        _stage('satellites.poll.take', 'start');
        // Every start has its end, whatever throws in between.
        try {
          parts.rendering._clearPoints();
          parts.rendering._clearOrbitPaths(viewer);
          layerState._catalog.clear();
          // The detection overlay caches one record per satellite and stamps its
          // id/class at creation only. A rebuild can re-tag a satellite (a failed
          // group shifts which one wins dedupe), so the cache must go with the
          // catalog or those labels stay stale for the life of the session.
          layerState._detectionObjects.clear();
          layerState._coreIds = [];
          layerState._coreCursor = 0;
          layerState._denseIds = [];
          layerState._denseStale = false;
          layerState._denseCursor = 0;
          layerState._denseLoadController?.abort();
          layerState._denseLoadController = null;
          layerState._denseLoadToken++; // cancel any in-flight dense load against the old catalog
          parts.labels._syncIssOverlay();

          const nowMs = layerState.now();
          const now = new Date(nowMs);
          const gmst = gstime(now);

          // Process all element sets in configured group order
          const allEntries = [];
          for (const r of results) {
            for (const e of r.entries)
              allEntries.push({
                ...e,
                group: r.tag,
                groupPath: r.path,
                stale: r.stale,
                source: r.source,
              });
          }

          // Every group each element set came in, keyed by its catalog number:
          // the shown tag is the first, but classification reads them all.
          const groupsByNumber = new Map();
          for (const entry of allEntries) {
            const number = elementsCatalogNumber(entry);
            const groups = groupsByNumber.get(number);
            if (!groups) groupsByNumber.set(number, [entry.group]);
            else if (!groups.includes(entry.group)) groups.push(entry.group);
          }

          // Deduplicate by NORAD ID — first (most specific) group tag wins
          const seen = new Set();
          // Tracks core groups that have not yet placed a valid point; any
          // leftover marks the count incomplete.
          const missingGroups = new Set(results.map((r) => r.path));
          let coreStale = false;

          for (const entry of allEntries) {
            const satrec = satrecFromElements(entry);
            if (!satrec || satrec.error !== 0) continue;

            const noradId = noradIdFromSatnum(satrec.satnum);
            if (seen.has(noradId)) {
              if (layerState._points.has(noradId))
                missingGroups.delete(entry.groupPath);
              continue;
            }
            seen.add(noradId);

            // Store in catalog
            const launchYear = elementsLaunchYear(entry);
            const ucs = layerState._ucs?.get(noradId) || null;
            const satcat = layerState._satcat.get(noradId) || null;
            // The amateur observers' group says something only of the
            // satellites it alone carries: where a CelesTrak set won, its
            // CelesTrak groups classify it (`classified` would make a
            // geostationary comsat imaging).
            const groups = (
              groupsByNumber.get(elementsCatalogNumber(entry)) || [entry.group]
            ).filter(
              (group) => group !== 'classified' || entry.group === 'classified',
            );
            const constellation = resolveSatelliteConstellation({
              noradId,
              name: entry.name,
              group: entry.group,
              groups,
            });
            const satelliteClass = classifySatellite({
              noradId,
              name: entry.name,
              group: entry.group,
              groups: classificationGroupsFor(groups),
              ucs,
              satcat,
              launchYear,
            });
            const countryCode = resolveSatelliteCountryCode({
              ucs,
              satcat,
              satelliteClass,
              constellation,
            });
            const orbitClass = satelliteOrbitClass(satrec);
            // Seed the orbit sample right here so the first rendered frame
            // reckons from it without a redundant full-catalog SGP4 pass.
            const orbitSample = sampleOrbit(satrec, nowMs);
            let initialPosition = null;
            if (orbitSample) {
              initialPosition = reckonEarthFixed(orbitSample, nowMs, gmst, {
                x: 0,
                y: 0,
                z: 0,
              });
            } else {
              const pos = parts.orbits.propagatePosition(satrec, now);
              if (pos)
                initialPosition = fromDegrees(
                  pos.longitude,
                  pos.latitude,
                  pos.altitude,
                );
            }

            layerState._catalog.set(noradId, {
              name: entry.name,
              satrec,
              group: entry.group,
              groups,
              constellation,
              countryCode,
              orbitClass,
              // satellite.js does not keep the designator the year match reads.
              launchYear,
              // TLE lines only for a cache written before the switch to OMM.
              line1: entry.line1,
              line2: entry.line2,
              cosparId: elementsCosparId(entry),
              satelliteClass,
              // Who the elements come from, where it is not CelesTrak.
              ...(entry.source ? { source: entry.source } : {}),
              ucs,
              satcat,
              sensor: matchImagingSensor(layerState._sensors, {
                noradId,
                name: entry.name,
              }),
              ...(orbitSample ? { orbitSample } : {}),
            });

            coreStale ||= entry.stale;

            if (!finiteVector(initialPosition)) continue;
            missingGroups.delete(entry.groupPath);

            layerState._coreIds.push(noradId);

            // Add its dot (styling from the shared table, WS-D3)
            // Hidden classes keep their dot, so a toggle needs no rebuild.
            parts.rendering._addPoint(
              noradId,
              initialPosition,
              parts.controls._pointStyleFor(noradId, entry.group),
              parts.controls._classVisible(noradId),
            );
          }

          if (layerState._catalog.has(ISS_NORAD))
            parts.labels._syncIssOverlay();
          // Tracking carries on over the new catalog: the tracked satellite's
          // dot stays hidden, its ring is drawn again, and whether it is docked
          // is judged from the new elements.
          parts.tracking._reconcileTrackedMarks();

          layerState._coreStale = coreStale;
          // A cached body may lack satellites the group now carries, even where
          // its records only repeat fresh winners.
          layerState._coreCountIncomplete =
            missingGroups.size > 0 || results.some((r) => r.stale);
          layerState._denseFallback = false;
          layerState._count = layerState._points.size;
          layerState._catalogRevision++;
          layerState._lastUpdate = Date.now();
          layerState._countCompletedAt = layerState._lastUpdate;
          layerState._lastPropagation = Date.now();
          layerState._lastTrackingRefreshOutcome = {
            epoch: trackingRefreshEpoch,
            status: failed.length ? 'partial' : 'accepted',
            failedGroups: [...failed],
          };
        } finally {
          _stage('satellites.poll.take', 'end');
        }
        console.log(
          `[Data:Satellites] ${layerState._count} satellites active, ISS path shown`,
        );

        // Re-apply dense mode after a full catalog rebuild (fire-and-forget —
        // _loadDenseCatalog handles its own errors and token invalidation).
        layerState._denseLoadPromise =
          layerState._params.catalog === 'dense'
            ? parts.catalog._loadDenseCatalog({ signal: updateSignal })
            : Promise.resolve({ status: 'not-requested' });
        // The catalog the published voice subject was resolved against is gone.
        // Re-resolve it, or release the slot if the subject provably did not
        // survive. Deliberately not awaited: it waits on dense settlement, and
        // the rebuild must not block on that.
        void parts.tracking._reconcileTrackedSubjectContext();
        parts.tracking._applyPendingTrackingRestore();
        // Suppress docked station companions BEFORE `_syncSpotlight()` flushes
        // newly rebuilt points to the renderer so companion dots never flash.
        if (Array.isArray(parts.stationModels)) {
          for (const model of parts.stationModels)
            model._reconcileCompanions?.();
        }
        parts.rendering?._syncSpotlight?.();
        layerState.coverageChanged();
      } catch (e) {
        if (updateSignal.aborted || e?.name === 'AbortError') {
          throw new DOMException('Satellite update aborted', 'AbortError');
        }
        if (trackingRefreshEpoch === layerState._trackingRefreshEpoch) {
          layerState._lastTrackingRefreshOutcome = {
            epoch: trackingRefreshEpoch,
            status: 'source-unavailable',
            failedGroups: [],
          };
        }
        console.warn('[Data:Satellites] Fetch error:', e);
      } finally {
        layerState._activeUpdateControllers.delete(resourceController);
      }
    },
  };

  return { methods };
}
