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
import { installationAnchorBox } from './source.js';

/** Every OSM element key a record stands for: its own, its aliases', members' and sources'. */
function siteKeys(record) {
  const keys = new Set([rememberedKey(record.id)]);
  for (const id of record.aliasIds || []) keys.add(rememberedKey(id));
  for (const member of record.namedMembers || [])
    keys.add(rememberedKey(member.id));
  for (const source of record.sources || []) {
    const key = militaryOsmKey(source.id);
    if (key) keys.add(key);
  }
  return keys;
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
    layerState.selectedId = next;
    parts.rendering.renderRecords();
    if (next && layerState.selectedId === next) resolveFootprint(next);
  }

  /**
   * A refresh's records with the selected site's kept geometry put back
   * where the refresh brought the site as a bare point or left it out: past
   * the tile cap a view holds bundled name points only, and its footprint
   * fill and outline would go with the record. A record that brings its own
   * geometry stands, and so does the list once the site is out of `box`.
   * @param {Array<object>} records The refresh's records.
   * @param {object} [box] The view box the refresh covers; none checks no view.
   * @returns {Array<object>} The same list, or one holding the kept record.
   */
  function retainSelected(records, box = null) {
    layerState.retained = null;
    const kept = layerState.selectedGeometry;
    if (!kept || kept.id !== layerState.selectedId) return records;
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
      if (installationHasGeometry(record)) return records;
      replaced.add(record);
    }
    // What the kept record stands in for, put back when it is deselected
    // (rendering.js `releaseRetained`).
    layerState.retained = { record: kept, replaced: [...replaced] };
    // Tiles of a close view clip a footprint to that view: read it whole.
    if (box) resolveFootprint(kept.id, kept);
    return [...records.filter((record) => !replaced.has(record)), kept];
  }

  /**
   * Whether a selected record still lacks its footprint: a bare point, or a
   * kept record whose geometry came from the tiles of a closer view, which
   * hold only what that view covered.
   */
  function lacksFootprint(record) {
    return (
      !installationHasGeometry(record) ||
      (layerState.retained?.record === record &&
        record.tileZoom != null &&
        !record.wholeFootprint)
    );
  }

  /**
   * Read the selected site's footprint from the tile window around it, and
   * draw it: for a site selected as a bare point (from a view past the tile
   * cap), and for a kept footprint a closer view's tiles clipped. One lookup
   * at a time; `syncSelectedGeometry` aborts it when the selection moves on.
   * @param {string} id The selected record's id.
   * @param {object} [record] The record, where it is not yet in the loaded
   *   records.
   */
  function resolveFootprint(id, record = layerState.recordById.get(id)) {
    if (
      !record ||
      !lacksFootprint(record) ||
      layerState.footprintLookup?.id === id
    )
      return;
    const around = installationAnchorBox(record);
    if (!around) return;
    const { radiusM: _radiusM, ...box } = around;
    const abort = new AbortController();
    layerState.footprintLookup?.abort.abort();
    const keys = siteKeys(record);
    const apply = (payload) => {
      // A refresh may have replaced the record, or brought its geometry.
      const selected = layerState.recordById.get(id);
      if (
        !layerState.enabled ||
        abort.signal.aborted ||
        layerState.selectedId !== id ||
        !selected ||
        !lacksFootprint(selected)
      )
        return true;
      const found = (payload?.records || []).find(
        (candidate) =>
          installationHasGeometry(candidate) &&
          [...siteKeys(candidate)].some((key) => keys.has(key)),
      );
      if (!found) return false;
      // The selected record keeps its identity, name and label point.
      const whole = {
        ...selected,
        pointOnly: false,
        footprint: found.footprint ?? null,
        footprints: found.footprints,
        outlineLines: found.outlineLines,
        wholeFootprint: true,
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
      parts.rendering.renderRecords();
      return true;
    };
    const lookup = { id, abort, done: null };
    layerState.footprintLookup = lookup;
    lookup.done = (async () => {
      try {
        const payload = await source.getMappedSites(box, {
          signal: abort.signal,
        });
        // Tiles read before the names loaded name their sites in `enrichment`.
        if (!apply(payload)) apply(await payload.enrichment);
      } catch {
        // The site stays as it is: a failed lookup is not the layer's error.
      }
      if (layerState.footprintLookup === lookup)
        layerState.footprintLookup = null;
    })();
  }

  function selectRecord(id) {
    const record = layerState.recordById.get(id);
    if (!record || !layerState.sets) return false;
    layerState.selectedId = id;
    parts.rendering.renderRecords({ claimSelection: true });
    // renderRecords drops selectedId when the record produced no marker.
    if (layerState.selectedId !== id) return false;
    resolveFootprint(id);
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
        // releases this layer's selection. Clear only our shared context so a
        // sibling click handler's newly selected aircraft/site stays intact.
        layerState.selectedId = null;
        clearSelectedEntityContextForLayer(LAYER_ID);
        parts.rendering.renderRecords();
      }
    });
  }
  return {
    selectRecord,
    retainSelected,
    installInteraction,
    destroy() {
      removeContextListeners?.();
      removeContextListeners = null;
      unregisterClickClaim(LAYER_ID);
    },
  };
}
