import { cockpitHoldsCamera } from '../../data/inputOwnership.js';
import { inputFor } from '../../input/dispatcher.js';
import {
  clickCard,
  isUnderOtherCard,
  registerClickClaim,
  unregisterClickClaim,
} from '../../data/pickRegistry.js';
import { militaryOsmKey } from '../../data/militaryNames.js';
import { LAYER_ID } from './policy.js';
import { rememberedKey } from './ingestion.js';
import { installationWithinViewport } from './model.js';
import { installationHasGeometry } from './rendering.js';

/** Every OSM element key a record stands for: its own, its aliases', members' and sources'. */
function siteKeys(record) {
  const keys = new Set([rememberedKey(record.id)]);
  // An unnamed tile site's id carries its tile feature key.
  const feature = /^ofm:installation:(.+)$/.exec(record.id);
  if (feature) keys.add(feature[1]);
  for (const id of record.aliasIds || []) keys.add(rememberedKey(id));
  for (const member of record.namedMembers || [])
    keys.add(rememberedKey(member.id));
  for (const source of record.sources || []) {
    const key = militaryOsmKey(source.id);
    if (key) keys.add(key);
  }
  return keys;
}

/**
 * The record of `matches` that is the selected site once the names pack has
 * settled it: the one with its id, else the one named for its own element,
 * else the only one there is. Null when several could be it.
 */
function settledRecord(kept, matches) {
  const feature = /^ofm:installation:(.+)$/.exec(kept.id);
  const own = feature ? militaryOsmKey(feature[1]) : rememberedKey(kept.id);
  return (
    matches.find((record) => record.id === kept.id) ??
    matches.find((record) => rememberedKey(record.id) === own) ??
    (matches.length === 1 ? matches[0] : null)
  );
}

/** Whether a record's anchor or footprint is in a view box, across 180° too. */
function inView(record, box) {
  if (box.east >= box.west) return installationWithinViewport(record, box);
  return (
    record.latitude >= box.south &&
    record.latitude <= box.north &&
    (record.longitude >= box.west || record.longitude <= box.east)
  );
}

export function createSelection({
  state: layerState,
  services,
  parts,
  source,
}) {
  const { clearSelectedEntityContextForLayer } = services.context;

  let removeContextListeners = null;

  function syncContextSelection(event) {
    if (!layerState.enabled) return;
    // Tracking layers publish this event before replacing the shared context.
    const selected =
      event?.type === 'gev:awareness-subject-selected'
        ? event.detail
        : services.context.getSelectedEntityContext();
    const next =
      selected?.layerId === LAYER_ID && layerState.recordById.has(selected.id)
        ? selected.id
        : null;
    if (next === layerState.selectedId) return;
    if (!next && layerState.selectedId)
      parts.namedMarkers?.endSelection?.(layerState.selectedId);
    layerState.selectedId = next;
    if (next) {
      parts.namedMarkers?.beginSelection?.(next);
      resolveFootprint(next);
    }
    parts.rendering.renderRecords();
  }

  /**
   * A refresh's records with the selected site's kept geometry put back
   * where the refresh brought the site as a bare point or left it out: past
   * the tile cap a view holds bundled name points only, and its footprint
   * fill and outline would go with the record. A record that brings its own
   * geometry stands, unless the kept one came from the site's own read
   * (`siteFootprint`): a view's tiles hold only the part in view, and never
   * replace it.
   * A site selected ahead of the names pack (`markerPending`) takes its name
   * and point from the record the pack settled, on the kept geometry.
   * The list stands as it is once the site is out of `box`.
   * @param {Array<object>} records The refresh's records.
   * @param {object} [box] The view box the refresh covers; none checks no view.
   * @returns {Array<object>} The same list, or one holding the kept record.
   */
  function retainSelected(records, box = null) {
    layerState.retained = null;
    let kept = layerState.selectedGeometry;
    const selectedId = layerState.selectedId;
    // A read that failed, or lost a tile, is tried again with each refresh:
    // for a site still a bare point too, which has nothing kept.
    if (box && selectedId)
      resolveFootprint(
        selectedId,
        kept?.id === selectedId ? kept : layerState.recordById.get(selectedId),
      );
    if (!kept || kept.id !== selectedId) return records;
    if (box && !inView(kept, box)) return records;
    const keys = siteKeys(kept);
    const replaced = new Set();
    for (const record of records) {
      if (record === kept) return records;
      let same = record.id === kept.id;
      if (!same)
        for (const key of siteKeys(record))
          if (keys.has(key)) {
            same = true;
            break;
          }
      if (!same) continue;
      if (!kept.siteFootprint && installationHasGeometry(record))
        return records;
      replaced.add(record);
    }
    if (kept.markerPending) {
      const settled = settledRecord(
        kept,
        [...replaced].filter((record) => !record.markerPending),
      );
      if (settled) {
        // Members the name brought may lie outside what was read before.
        const grown = [...siteKeys(settled)].some((key) => !keys.has(key));
        kept = {
          ...settled,
          id: kept.id,
          pointOnly: kept.pointOnly,
          footprint: kept.footprint,
          footprints: kept.footprints,
          outlineLines: kept.outlineLines,
          tileZoom: kept.tileZoom,
          siteFootprint: kept.siteFootprint,
          wholeFootprint: kept.wholeFootprint && !grown,
        };
        layerState.selectedGeometry = kept;
        // Its extent is known only now: a footprint read before stopped at
        // the view's part of it, or at the one element known then.
        if (lacksFootprint(kept)) {
          if (layerState.footprintLookup?.id === kept.id)
            layerState.footprintLookup.state = 'failed';
          resolveFootprint(kept.id, kept);
        }
      }
    }
    // What the kept record stands in for, put back when it is deselected
    // (rendering.js `releaseRetained`).
    layerState.retained = { record: kept, replaced: [...replaced] };
    return [...records.filter((record) => !replaced.has(record)), kept];
  }

  /**
   * Whether a selected record still lacks its whole footprint: a bare point,
   * or geometry from a view's tiles, which hold only what that view covered.
   */
  function lacksFootprint(record) {
    return (
      !installationHasGeometry(record) ||
      (record.tileZoom != null && !record.wholeFootprint)
    );
  }

  /** A box the site is known to cover: its named members', else its geometry's. */
  function siteBox(record) {
    const box = {
      west: Infinity,
      south: Infinity,
      east: -Infinity,
      north: -Infinity,
    };
    const grow = (west, south, east, north) => {
      box.west = Math.min(box.west, west);
      box.south = Math.min(box.south, south);
      box.east = Math.max(box.east, east);
      box.north = Math.max(box.north, north);
    };
    for (const named of record.namedMembers || [record])
      if (named.bbox?.every?.(Number.isFinite)) grow(...named.bbox);
    for (const rings of record.footprints || [])
      for (const [lon, lat] of rings[0] || []) grow(lon, lat, lon, lat);
    if (Number.isFinite(record.longitude + record.latitude))
      grow(
        record.longitude,
        record.latitude,
        record.longitude,
        record.latitude,
      );
    return Number.isFinite(box.west + box.south + box.east + box.north)
      ? box
      : null;
  }

  /**
   * Read the selected site's whole footprint (`getSiteFootprint`: the site's
   * own tiles, never a view's) and draw it in place of what the view gave: a
   * bare point from a view past the tile cap, or the part of the footprint a
   * closer view's tiles held. Started with the selection, so the whole
   * footprint is there before the view changes. From then on the record is
   * the selection's for as long as it lasts: its geometry, name, member
   * lines and label point no longer follow the view's refreshes. One read at
   * a time; `syncSelectedGeometry` aborts it when the selection moves on.
   * @param {string} id The selected record's id.
   * @param {object} [record] The record, where it is not yet in the loaded
   *   records.
   */
  function resolveFootprint(id, record = layerState.recordById.get(id)) {
    const earlier = layerState.footprintLookup;
    if (
      !record ||
      !lacksFootprint(record) ||
      typeof source?.getSiteFootprint !== 'function' ||
      (earlier?.id === id && earlier.state !== 'failed')
    )
      return;
    const box = siteBox(record);
    if (!box) return;
    const abort = new AbortController();
    earlier?.abort.abort();
    // The elements the site is as selected: the read follows these alone.
    const keys = siteKeys(record);
    const lookup = {
      id,
      abort,
      state: 'pending',
      done: null,
      // The fill waits for a selection's first read only, not a repeat.
      first: earlier?.id !== id,
    };
    layerState.footprintLookup = lookup;
    const apply = (found) => {
      // A refresh may have replaced the record since.
      const selected = layerState.recordById.get(id);
      if (
        !layerState.enabled ||
        abort.signal.aborted ||
        layerState.selectedId !== id ||
        !selected ||
        !lacksFootprint(selected)
      )
        return;
      const whole = {
        ...selected,
        pointOnly: false,
        footprint: found.footprints[0][0],
        footprints: found.footprints,
        outlineLines: found.outlineLines,
        tileZoom: found.tileZoom,
        // From the site's own read, so no view's tiles replace it; whole
        // only once its outline closed, so a read that lost a tile is
        // repaired by the next.
        siteFootprint: true,
        wholeFootprint: found.closed === true,
      };
      const retained = layerState.retained;
      layerState.selectedGeometry = whole;
      layerState.retained = {
        record: whole,
        replaced:
          retained?.record === selected ? retained.replaced : [selected],
      };
      layerState.records = [
        ...layerState.records.filter((entry) => entry !== selected),
        whole,
      ];
      layerState.recordById = new Map(
        layerState.records.map((entry) => [entry.id, entry]),
      );
    };
    lookup.done = (async () => {
      try {
        const found = await source.getSiteFootprint(
          { keys, box },
          { signal: abort.signal },
        );
        // `open`: the tile cap left an edge open, and would again.
        lookup.state = !found
          ? 'missing'
          : found.closed
            ? 'found'
            : found.partial
              ? 'failed'
              : 'open';
        if (found) apply(found);
      } catch {
        // The site stays as it is: a failed read is not the layer's error.
        lookup.state = 'failed';
      }
      // The fill waited for this read (rendering.js `syncSelectionFill`).
      if (
        layerState.footprintLookup === lookup &&
        layerState.enabled &&
        layerState.sets &&
        !abort.signal.aborted
      )
        parts.rendering.renderRecords();
    })();
  }

  function selectRecord(id) {
    const record = layerState.recordById.get(id);
    if (!record || !layerState.sets) return false;
    const phase = parts.namedMarkers?.selectionPhase?.(id);
    if (
      layerState.selectedId === id &&
      (phase === 'collapsing' || phase === 'blooming')
    )
      return true;
    layerState.selectedId = id;
    parts.namedMarkers?.beginSelection?.(id);
    // Before the paint: the fill waits for the whole footprint.
    resolveFootprint(id);
    parts.rendering.renderRecords({ claimSelection: true });
    // renderRecords drops selectedId when the record produced no marker.
    return layerState.selectedId === id;
  }

  /**
   * Let the selected site go: its badge, label and footprint return to their
   * resting look. Clears only this layer's shared context, so another layer's
   * newly selected aircraft or site stays selected.
   * @returns {boolean} Whether a site was selected.
   */
  function clearSelection() {
    if (!layerState.selectedId) return false;
    const prevId = layerState.selectedId;
    layerState.selectedId = null;
    parts.namedMarkers?.endSelection?.(prevId);
    clearSelectedEntityContextForLayer(LAYER_ID);
    parts.rendering.renderRecords();
    return true;
  }

  /** Whether a draw hit is one of this layer's: a dot, outline, fill or named marker. */
  function ownsHit(hit) {
    return Boolean(
      hit &&
      (hit.set === parts.namedMarkers?.setId ||
        parts.rendering.ownsSet(hit.set)),
    );
  }

  /**
   * A site's label box as the card on top of a click, for every layer's
   * clickCard (the pick registry's click claim). Only where nothing another
   * layer draws is under the click: an aircraft or vessel drawn under a
   * base's label keeps its own click, while a label over the map, or over
   * this layer's own dots and fills, takes it. Runs only where no card or
   * label that takes clicks is painted on top.
   * @param {object} event The shared dispatcher click.
   * @returns {{sourceId: string, entryId: string}|null}
   */
  function labelClickCard(event) {
    if (!layerState.enabled || !event) return null;
    if (event.topHit && !ownsHit(event.drawHit)) return null;
    const id =
      parts.namedMarkers?.labelAt?.(event.screenPosition ?? event.position) ??
      null;
    return id && layerState.recordById.has(id)
      ? { sourceId: LAYER_ID, entryId: id }
      : null;
  }

  function installInteraction(viewer) {
    if (layerState.clickSubscription) return;
    registerClickClaim(LAYER_ID, labelClickCard);
    const events = [
      'gev:entity-selected',
      'gev:entity-selection-cleared',
      'gev:awareness-subject-selected',
    ];
    for (const event of events)
      globalThis.window?.addEventListener?.(event, syncContextSelection);
    removeContextListeners = () => {
      for (const event of events)
        globalThis.window?.removeEventListener?.(event, syncContextSelection);
    };
    const input = inputFor(viewer);
    layerState.clickSubscription = input.onClick((event) => {
      if (!layerState.enabled || cockpitHoldsCamera()) return;
      // Another layer's card or label painted on top takes the click: the item
      // under it does not act, and the click is not empty space either. A
      // site's own label box is this layer's.
      if (isUnderOtherCard(event, [LAYER_ID])) return;
      // The site whose label box is at the click takes it where nothing
      // another layer draws is under it (labelClickCard): from far out the
      // click lands on the label, not the 7 px dot. Else a site's dot,
      // outline or fill, or a named marker: each draw item names its
      // installation in its `meta`.
      const card = clickCard(event);
      const hit = event.drawHit;
      const id =
        (card?.sourceId === LAYER_ID ? card.entryId : null) ??
        (ownsHit(hit) ? hit.meta?.installationId : null) ??
        null;
      if (id && layerState.recordById.has(id) && id !== layerState.selectedId) {
        selectRecord(id);
      } else if (layerState.selectedId) {
        // Clicking the selected site again, empty map, or another contact
        // releases this layer's selection.
        clearSelection();
      }
    });
  }
  return {
    selectRecord,
    retainSelected,
    clearSelection,
    installInteraction,
    destroy() {
      removeContextListeners?.();
      removeContextListeners = null;
      unregisterClickClaim(LAYER_ID);
    },
  };
}
