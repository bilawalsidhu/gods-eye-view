import { adaptFirmsRecords } from '../../data/firmsAdapt.js';
import { fireDetectionKey } from '../../data/firmsLabels.js';
import {
  filterFires,
  firePassesFilter,
  isDefaultFireFilter,
} from '../../data/firmsIntensity.js';
import { msg } from '../../i18n/index.js';
import { isSnapshotEnd } from './windowLabel.js';

export function createIngestion({
  layerState,
  services,
  components,
  config,
  feed,
}) {
  const { clearSelectedEntityContextForLayer } = services.context;
  const { id } = config;
  // The load in flight, and the update asked for while it reads (`update`).
  let loading = null,
    queued = null;

  /** Replace a validated snapshot while preserving source freshness and selection identity. */

  function loadHeatmap() {
    const load = readSnapshot();
    loading = load;
    const settled = () => {
      if (loading === load) loading = null;
    };
    void load.then(settled, settled);
    return load;
  }

  async function readSnapshot() {
    if (!layerState._initialized || !layerState._enabled) return;
    layerState.request?.abort();
    const request = new AbortController();
    layerState.request = request;
    layerState._loading = true;
    // The time a feed that follows a timeline reads now (`feed.timeline.wanted()`).
    const time = feed.timeline?.wanted?.();
    let announce = false;

    try {
      const payload = await feed.getSnapshot({ signal: request.signal });
      if (
        request.signal.aborted ||
        layerState.request !== request ||
        !layerState._enabled
      )
        return;
      // A queued read will fetch the new time. Never publish the obsolete
      // snapshot or let its provider status overwrite the current one.
      if (queued && feed.timeline?.wanted?.() !== time) return;
      if (payload.keyRequired) {
        layerState._keyRequired = true;
        layerState._at = null;
        layerState._error = null;
        layerState._stale = false;
        announce = true;
        return;
      }
      // The fires change in several steps below; listeners hear once, after.
      components.rendering.holdFireNews?.(true);
      layerState._keyRequired = false;
      layerState._sources = Array.isArray(payload.sources)
        ? payload.sources
        : [];
      const failed = layerState._sources.filter((s) => s.ok === false);
      // i18n-ignore: English status data; statusText translates it at paint.
      layerState._error = failed.length
        ? `PARTIAL · ${failed.map((s) => s.source).join(', ')} unavailable`
        : null;
      layerState._sourceLabel = payload.sourceLabel || config.source;
      layerState._stale = Boolean(payload?.stale);
      // A snapshot of the 24 hours to a set time names it; one of the
      // trailing 24 hours to now does not.
      layerState._at = isSnapshotEnd(payload?.at) ? payload.at : null;
      const previousSelection = layerState._selectedFire;
      layerState._allFires = adaptFirmsRecords(payload?.fires);
      // The snapshot these came from, handed to a stand-in with them.
      layerState._allFiresPayload = payload;
      // Sorted once per payload; applyFilter only filters, so a slider drag
      // over 200k detections never re-sorts.
      layerState._allFiresByFrp = [...layerState._allFires].sort(
        (a, b) => b.frp - a.frp,
      );
      // The selection before stays drawn past the filter: applyFilter finds
      // its key in the new payload.
      applyFilter();
      layerState._selectedFire = null;
      // Data age, not response age: a stale proxy payload truthfully reads old.
      layerState._lastUpdate = Number.isFinite(payload?.fetchedAt)
        ? payload.fetchedAt
        : Date.now();
      // Settle the previous selection BEFORE the LOD rebuild. renderCurrentLod
      // runs refreshContextRegistrations(), which deletes every context record
      // not in the new top-N — including the one the store still points at.
      // Clearing after that deletion fails the ownership guard inside
      // clearSelectedEntityContextForLayer and emits nothing at all, so an
      // eviction-aware readout never hears that its subject is gone.
      const previousKey =
        previousSelection && fireDetectionKey(previousSelection);
      const reselected =
        (previousKey &&
          layerState._heldFires.find(
            (fire) => fireDetectionKey(fire) === previousKey,
          )) ||
        null;
      if (!reselected && previousSelection) {
        // The selected detection is not in the new payload: it left the feed
        // rather than being deselected. Eviction-aware readouts hold their
        // last-known values for this instead of tearing down.
        clearSelectedEntityContextForLayer(id, { evicted: true });
      }
      components.rendering.renderCurrentLod(true);
      if (reselected) components.selection.selectFire(reselected, false);
      announce = true;
      layerState._panel?.invalidate();
    } catch (error) {
      if (
        request.signal.aborted ||
        layerState.request !== request ||
        !layerState._enabled
      )
        return;
      console.warn(`[Data:${id}] FIRMS live load failed:`, error);
      // The timeline moved on while this read was in flight: its time is no
      // longer the one asked for, so its failure is not the layer's.
      if (feed.timeline && feed.timeline.wanted?.() !== time) return;
      // English data (stats reach the voice tools); the panel translates it.
      layerState._error = msg('live feed unavailable');
    } finally {
      if (layerState.request === request) {
        layerState.request = null;
        layerState._loading = false;
        components.rendering.holdFireNews?.(false);
        if (announce) components.rendering.announceFires?.();
      }
    }
  }

  /** The loaded fires with these detection keys; only fires at a key's position are keyed. */
  function firesWithKeys(keys) {
    const found = new Set();
    if (!keys.size) return found;
    const wanted = [...keys].map((key) => {
      const [, lat, lon] = key.split(':', 3);
      return { key, lat: Number(lat), lon: Number(lon) };
    });
    const resolved = new Set();
    for (const fire of layerState._allFires) {
      for (const { key, lat, lon } of wanted)
        if (
          !(Math.abs(fire.lat - lat) > 0.0001) &&
          !(Math.abs(fire.lon - lon) > 0.0001) &&
          fireDetectionKey(fire) === key
        ) {
          found.add(fire);
          resolved.add(key);
        }
      if (resolved.size === wanted.length) break;
    }
    return found;
  }

  /**
   * Run the intensity filter over the loaded payload. This is the ONE place
   * the shown set is derived: `_fires` / `_firesByFrp` feed markers, cards,
   * the heatmap, the context store, the top-fires query and the analyst
   * records, so none of them can disagree about which fires exist. Cells and
   * the heat raster are built per shown set, so their caches go with it.
   */

  /**
   * The keys of the fires held past the filter: a fire picked from Context's
   * "outside the filter" list and the selected one (during a refresh, the one
   * selected before).
   */
  function heldKeys() {
    return new Set(
      [
        layerState._revealedKey,
        layerState._selectedFire
          ? fireDetectionKey(layerState._selectedFire)
          : null,
      ].filter(Boolean),
    );
  }

  function applyFilter() {
    const filter = layerState._filter;
    layerState._cellCacheByGrid.clear();
    layerState._heatRaster = null;
    // The held fires stay drawn past the filter.
    const held = firesWithKeys(heldKeys());
    layerState._heldFires = [...held];
    const shows =
      held.size && !isDefaultFireFilter(filter)
        ? (fire) => held.has(fire) || firePassesFilter(fire, filter)
        : null;
    layerState._fires = shows
      ? layerState._allFires.filter(shows)
      : filterFires(layerState._allFires, filter);
    layerState._firesByFrp = shows
      ? layerState._allFiresByFrp.filter(shows)
      : filterFires(layerState._allFiresByFrp, filter);
    layerState._count = layerState._fires.length;
    layerState._totalCount = layerState._allFires.length;
    components.rendering.announceFires?.();
  }

  /**
   * Re-derive the fires held past the filter after the selection changed.
   * Re-filters only when that changes the shown set (a held fire the filter
   * hides came or went), so a click keeps the cell cache and heat raster.
   * @returns {boolean} Whether it re-filtered.
   */
  function syncHeld() {
    const held = firesWithKeys(heldKeys());
    const filter = layerState._filter;
    const hidden = (fire) => !firePassesFilter(fire, filter);
    const changesShown =
      !isDefaultFireFilter(filter) &&
      ([...held].some(
        (fire) => hidden(fire) && !layerState._heldFires.includes(fire),
      ) ||
        layerState._heldFires.some((fire) => hidden(fire) && !held.has(fire)));
    if (changesShown) applyFilter();
    else layerState._heldFires = [...held];
    return changesShown;
  }
  /** Wait until no load is in flight. */
  async function loadsDone() {
    while (loading) await loading;
  }

  const methods = {
    async update() {
      if (layerState._destroyed || !layerState._enabled) return;
      // An update asked for while a load reads is made once that load ends,
      // and waits for it: a feed that follows a timeline may want another
      // time by then. Asks during one load share one read.
      if (loading) {
        queued ??= loadsDone().then(
          () => {
            queued = null;
            return methods.update();
          },
          (error) => {
            queued = null;
            throw error;
          },
        );
        return queued;
      }
      // Scheduled 10-minute poll (and the manager's immediate first update):
      // refetch live fires through the proxy and re-render. Viewport-driven
      // re-renders between polls are handled by the LOD watcher.
      await loadHeatmap();
    },
  };

  return { loadHeatmap, firesWithKeys, applyFilter, syncHeld, methods };
}
