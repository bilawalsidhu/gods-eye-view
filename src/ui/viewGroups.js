import { t } from '../i18n/index.js';
import { overheadRangeKm } from './contextRadius.js';
import {
  CONTEXT_EXEMPT,
  layerKindOf,
  MISSIONS_LAYER,
} from './layerRowState.js';
import { LIST_BEYOND_ROWS, LIST_ROWS } from './stores/entityCard.js';
import { WEATHER_PANEL_LAYER_IDS } from './contextLists.js';
import { formatScaleRange } from './unitLabels.js';

/** An observed weather overlay (radar, satellite) with no frame at the chosen time: Inspect says No imagery. */
export function frameMissing(id, module) {
  if (
    !WEATHER_PANEL_LAYER_IDS.includes(id) ||
    layerKindOf(module) !== 'overlay'
  )
    return false;
  const summary = module?.getRowControls?.()?.summary;
  return Boolean(
    summary && Object.hasOwn(summary, 'shownTime') && !summary.shownTime,
  );
}

/** A weather layer's colour scale as Inspect labels it; null without a graded legend. */
export function layerColorScale(id, module) {
  if (!WEATHER_PANEL_LAYER_IDS.includes(id)) return null;
  const controls = module?.getRowControls?.();
  const stops = controls?.legend ?? [];
  if (stops.length < 2 || controls.legendCategorical) return null;
  return {
    colors: stops.map(({ color }) => color),
    // The quantity drawn: the Wind row's field may be pressure or temperature.
    label: controls.summary?.label || '',
    range: formatScaleRange(
      stops[0].label,
      stops.at(-1).label,
      controls.summary?.units,
      controls.summary?.unitsVerbatim === true,
    ),
  };
}

/** What an overlay says of itself in Inspect beyond "On the map": its status, or zoom in to see its marks. */
export function overlayStatus(module, heightM) {
  const status = module?.getRowControls?.()?.summary?.status;
  if (status) return status;
  return module?.zoomHint && Number(heightM) > module.zoomHintAboveM
    ? t(module.zoomHint)
    : '';
}

/**
 * The layers Inspect's view lists leave out: exempt layers, CCTV, layers
 * without items (`nonItems`, else read from their modules), Satellites while
 * browsing a view (read apart), and Space Missions while its list is on.
 */
export function viewExcluded(
  store,
  live,
  { query = '', globe = false, missionsOn = false, nonItems = null } = {},
) {
  const excluded = new Set([...CONTEXT_EXEMPT, 'cctv']);
  for (const id of nonItems ??
    live
      .map((row) => row.id)
      .filter((id) => layerKindOf(store.layerModule(id)) !== 'items'))
    excluded.add(id);
  if (!query && !globe) excluded.add('satellites');
  if (missionsOn) excluded.add(MISSIONS_LAYER);
  return excluded;
}

/**
 * Inspect's view lists: under a search what the viewport holds; otherwise
 * each layer's local scope, with Satellites read around the view centre
 * (`satellitesApart`).
 */
export function readViewGroups(
  store,
  {
    query = '',
    globe = false,
    missionsOn = false,
    live = [],
    nonItems = null,
    where = null,
    overheadRadius,
    satellitesApart = true,
  },
) {
  const excludeLayers = viewExcluded(store, live, {
    query,
    globe,
    missionsOn,
    nonItems,
  });
  if (query)
    return store.inView({
      perLayer: 12,
      query,
      breakdown: true,
      includeEmpty: true,
      includeDrawnCoverage: true,
      viewport: true,
      excludeLayers,
    });
  const ids = live.map(({ id }) => id).filter((id) => !excludeLayers.has(id));
  const groups = store.inspectorGroups(ids, { list: true, overheadRadius });
  // A sky-only view has no ground footprint: satellites are read around the
  // view centre instead.
  const satellites =
    satellitesApart &&
    !globe &&
    where?.center &&
    live.some(({ id }) => id === 'satellites')
      ? store.nearbyLayers(where.center.lat, where.center.lon, {
          onlyLayers: ['satellites'],
          overheadRange: true,
          footprint: where.groundFootprint === false ? null : where,
          radiusKm: overheadRangeKm.value,
          breakdown: true,
          limit: LIST_ROWS,
          beyond: LIST_BEYOND_ROWS,
        })
      : [];
  return [...groups, ...satellites];
}
