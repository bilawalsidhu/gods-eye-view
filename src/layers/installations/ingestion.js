import { militaryOsmKey } from '../../data/militaryNames.js';
import { isUnavailableCapability } from '../../sources/capability.js';
import { msg } from '../../i18n/index.js';
import {
  classifyGoogleMilitaryPlace,
  installationWithinViewport,
} from './model.js';
/** One OSM element's key (`w123`) from either id scheme, else the id. */
export function rememberedKey(id) {
  const named = /^osm:military:([nwr]\d+)$/.exec(id);
  if (named) return named[1];
  const detailed = /^osm:(node|way|relation):(\d+)$/.exec(id);
  return detailed ? detailed[1][0] + detailed[2] : id;
}

/** Keep named point coverage until its matching polygon takes over. */
export function retainNamedHandoff(previous, records, box) {
  const named = new Map(
    previous.filter((r) => r.namedArea).map((r) => [rememberedKey(r.id), r]),
  );
  const represented = new Set();
  const next = records.map((record) => {
    represented.add(rememberedKey(record.id));
    for (const id of record.aliasIds || []) represented.add(rememberedKey(id));
    for (const member of record.namedMembers || [])
      represented.add(rememberedKey(member.id));
    for (const source of record.sources || []) {
      const key = militaryOsmKey(source.id);
      if (key) represented.add(key);
    }
    const prior =
      named.get(rememberedKey(record.id)) ||
      (record.aliasIds || [])
        .map((id) => named.get(rememberedKey(id)))
        .filter(Boolean)
        .sort((a, b) => b.areaM2 - a.areaM2)[0];
    // The named marker it takes over keeps its place: a polygon answered
    // ahead of the names pack holds only a provisional point of its own.
    return !record.namedArea && prior
      ? {
          ...record,
          name: prior.name,
          namedArea: true,
          areaM2: prior.areaM2,
          class: prior.class,
          longitude: prior.longitude,
          latitude: prior.latitude,
          markerPending: false,
        }
      : record;
  });
  for (const record of previous) {
    if (
      record.pointOnly &&
      record.namedArea &&
      !represented.has(rememberedKey(record.id)) &&
      record.longitude >= box.west &&
      record.longitude <= box.east &&
      record.latitude >= box.south &&
      record.latitude <= box.north
    )
      next.push(record);
  }
  return next;
}

export function createIngestion({
  state: layerState,
  services,
  parts,
  source,
}) {
  const { governorRequestRender } = services.render;
  const { resolveGroundFloorCellsBounded } = services.ground;

  /**
   * Commit a status/error transition and buy the one frame it needs.
   *
   * With the render governor idle — Contacts has released its hold and nothing
   * else animates — no frame would otherwise arrive to re-read this, so a load
   * that fails after the scene went quiet would leave the last healthy readout on
   * screen indefinitely.
   * @param {string} status @param {?string} error
   */

  function setInstallationStatus(status, error = null) {
    if (layerState.status === status && layerState.error === error) return;
    layerState.status = status;
    layerState.error = error;
    governorRequestRender('installations-status');
  }

  async function loadInstallations({ searchPlaces = false } = {}) {
    if (!layerState.enabled || !layerState.viewer) return;
    const { box, coverage } = parts.viewport.loadArea(layerState.viewer);
    // Guidance, not a fault: the layer chose not to query because the view is
    // unbounded (a global view, or Cockpit looking at the horizon). Keep it out
    // of `error` — the manager derives refresh failures and the global status
    // chip derives LOAD FAILED from that field, and a "zoom in" prompt turned
    // every Cockpit refresh into a reported failure. The row and toast read the
    // prompt from `statusMessage` (installationFeedback) instead.
    if (!box) {
      layerState.abort?.abort();
      layerState.abort = null;
      layerState.loading = false;
      parts.viewport.clearUnavailableRetry();
      setInstallationStatus('zoom-in');
      return;
    }
    layerState.abort?.abort();
    const requestAbort = new AbortController();
    const keyOwner = (layerState.cameraLoadOwner ??= {});
    layerState.abort = requestAbort;
    layerState.loading = true;
    parts.viewport.clearUnavailableRetry({ resetBackoff: false });
    // The previous attempt's failure is not the outcome of this new attempt.
    setInstallationStatus('loading');
    try {
      const fetchInstallations = (exact) =>
        source.getMappedSites(box, { exact, signal: requestAbort.signal });

      let payload = await fetchInstallations(false);
      // A SATURATED snapped tile was truncated upstream, so features from the
      // snap's extra ring may have crowded out sites actually on screen. Re-ask
      // for the exact viewport (separately keyed and cached) before rendering.
      let saturated = payload.saturated === true;
      if (saturated && !payload.tileSource) {
        payload = await fetchInstallations(true);
        saturated = payload.saturated === true;
      }
      // The proxy answers a bbox at least as large as the viewport; keep only what
      // was actually asked for so nothing off-screen reaches the map or the
      // "current viewport only" context claim.
      const records = payload.records.filter(
        (record) => payload.wide || installationWithinViewport(record, box),
      );
      let placesError = null;
      if (
        searchPlaces === true &&
        coverage.kind === 'viewport' &&
        !layerState.contextAnchor &&
        layerState.enabled &&
        !requestAbort.signal.aborted &&
        layerState.abort === requestAbort &&
        layerState.cameraLoadOwner === keyOwner
      ) {
        // A view across 180° has west > east; its width runs through 180°.
        const lonSpan = box.east - box.west + (box.east < box.west ? 360 : 0);
        const latitude = (box.south + box.north) / 2;
        let longitude = box.west + lonSpan / 2;
        if (longitude > 180) longitude -= 360;
        const radiusM = Math.min(
          50000,
          Math.max(
            1000,
            Math.round(Math.max(box.north - box.south, lonSpan) * 55_000),
          ),
        );
        try {
          const placesPayload = await source.searchNearby(
            { latitude, longitude, radiusM },
            { signal: requestAbort.signal },
          );
          const seen = new Set(
            records.flatMap((record) => {
              const at = `|${record.latitude.toFixed(3)}|${record.longitude.toFixed(3)}`;
              return [
                record.name,
                record.originalName,
                ...Object.values(record.localNames || {}),
              ]
                .filter(Boolean)
                .map((name) => String(name).toLowerCase() + at);
            }),
          );
          for (const place of Array.isArray(placesPayload?.places)
            ? placesPayload.places
            : []) {
            if (
              !place?.id ||
              !place?.name ||
              !Number.isFinite(place.latitude) ||
              !Number.isFinite(place.longitude)
            )
              continue;
            const placeClass = classifyGoogleMilitaryPlace(place);
            const signature = `${String(place.name).toLowerCase()}|${place.latitude.toFixed(3)}|${place.longitude.toFixed(3)}`;
            if (seen.has(signature)) continue;
            seen.add(signature);
            const retrievedAt = new Date().toISOString();
            records.push({
              id: `google:${place.id}`,
              kind:
                placeClass === 'military_land'
                  ? 'installation'
                  : 'place_candidate',
              class: placeClass,
              name: String(place.name).trim(),
              latitude: place.latitude,
              longitude: place.longitude,
              footprint: null,
              primaryType: place.primaryType || null,
              placeTypes: Array.isArray(place.types) ? place.types : [],
              sources: [
                { name: 'Google Maps Places', id: place.id, retrievedAt },
              ],
              validation: 'unreviewed',
              retrievedAt,
            });
          }
        } catch (error) {
          if (
            requestAbort.signal.aborted ||
            layerState.abort !== requestAbort ||
            !layerState.enabled ||
            error?.name === 'AbortError'
          )
            return;
          placesError =
            'Google Places search unavailable; showing mapped sites';
        }
      }
      let floorTimer;
      await Promise.race([
        resolveGroundFloorCellsBounded(
          records
            .filter((record) => !record.pointOnly)
            .map((record) => ({
              lat: record.latitude,
              lon: record.longitude,
            })),
        ),
        new Promise((resolve) => {
          floorTimer = setTimeout(resolve, 120);
        }),
      ]).finally(() => clearTimeout(floorTimer));
      if (
        requestAbort.signal.aborted ||
        layerState.abort !== requestAbort ||
        !layerState.enabled
      )
        return;
      const publish = (payload, records) => {
        if (
          requestAbort.signal.aborted ||
          layerState.abort !== requestAbort ||
          !layerState.enabled
        )
          return;
        if (!payload.wide)
          records = retainNamedHandoff(layerState.records, records, box);
        // The selected site keeps its footprint through a view that has none.
        records = parts.selection?.retainSelected(records, box) ?? records;
        layerState.namedInView =
          payload.namedInView ?? records.filter((r) => r.namedArea).length;
        layerState.wide = Boolean(payload.wide);
        layerState.records = records;
        // Installations loaded this session, Places results excepted, for the nearest beyond the
        // view once a closer view holds few (capped, oldest out first).
        // What another source taught it goes with that source.
        if (layerState.seenRevision !== source.revision) {
          layerState.seen = null;
          layerState.seenRevision = source.revision;
        }
        layerState.seen ??= new Map();
        for (const record of records) {
          const key = rememberedKey(record.id || record.name);
          // Google Maps content is used live only, never kept (DATA_SOURCES.md).
          if (key == null || String(record.id ?? '').startsWith('google:'))
            continue;
          // A polygon that took over a named point (or its members) replaces them.
          for (const alias of record.aliasIds || [])
            layerState.seen.delete(rememberedKey(alias));
          for (const member of record.namedMembers || [])
            layerState.seen.delete(rememberedKey(member?.id));
          layerState.seen.delete(key);
          // Only what getSeenRecords lists: no footprint, outline or sources.
          layerState.seen.set(key, {
            id: record.id,
            name: record.name,
            originalName: record.originalName,
            localNames: record.localNames,
            class: record.class,
            kind: record.kind,
            latitude: record.latitude,
            longitude: record.longitude,
          });
        }
        while (layerState.seen.size > 5000)
          layerState.seen.delete(layerState.seen.keys().next().value);
        layerState.recordById = new Map(
          layerState.records.map((record) => [record.id, record]),
        );
        layerState.lastUpdate = Date.now();
        layerState.coverage = coverage;
        layerState.stale = payload.status === 'stale';
        // Even the exact-viewport retry can saturate in a dense area. Say so rather
        // than implying the view is completely surveyed.
        layerState.saturated = saturated;
        layerState.failureReason = null;
        parts.viewport.clearUnavailableRetry();
        setInstallationStatus(
          layerState.records.length
            ? layerState.stale
              ? 'stale'
              : 'ready'
            : 'empty',
          payload.status === 'stale'
            ? `Serving cached mapped context · ${payload.records[0]?.retrievedAt || 'date unknown'}`
            : saturated
              ? msg('Too many mapped sites in view to list them all')
              : placesError,
        );
        parts.rendering.renderRecords();
        parts.rendering.warmInstallationFloors(
          layerState.records.filter((r) => !r.pointOnly),
        );
      };
      publish(payload, records);
      payload.enrichment?.then((enriched) => {
        if (
          requestAbort.signal.aborted ||
          layerState.abort !== requestAbort ||
          !layerState.enabled
        )
          return;
        if (!enriched) {
          // The names pack could not be read: nothing will name these
          // polygons, so their own points are their markers after all.
          publish(
            payload,
            records.map((record) =>
              record.markerPending
                ? { ...record, markerPending: false }
                : record,
            ),
          );
          return;
        }
        const named = enriched.records.filter((record) =>
          installationWithinViewport(record, box),
        );
        publish(enriched, [
          ...named,
          ...records.filter((record) => record.id.startsWith('google:')),
        ]);
      });
    } catch (error) {
      if (
        requestAbort.signal.aborted ||
        layerState.abort !== requestAbort ||
        !layerState.enabled ||
        error?.name === 'AbortError'
      )
        return;
      layerState.failureReason = error?.failureReason || 'unavailable';
      setInstallationStatus(
        'unavailable',
        error?.message || msg('Installation context unavailable'),
      );
      if (!isUnavailableCapability(error))
        parts.viewport.scheduleUnavailableRetry(error?.retryAfterMs);
    } finally {
      // An older aborted request must not clear a newer request's busy state.
      if (layerState.abort === requestAbort) {
        if (
          requestAbort.signal.aborted &&
          layerState.cameraLoadOwner === keyOwner
        )
          layerState.cameraLoadKey = null;
        // Keep ownership until superseded so late names cannot enrich an old view.
        layerState.loading = false;
      }
    }
  }
  const methods = {
    update() {
      return loadInstallations();
    },
  };

  return { setInstallationStatus, loadInstallations, methods };
}
