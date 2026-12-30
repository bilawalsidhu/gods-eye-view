/**
 * Analysis workflows in the application: the registry with Core's own
 * workflows, the session's runs, their map overlays on the annotation board,
 * and where a run can start. A host registers its own workflows on the
 * returned registry.
 */
import { watch } from 'vue';
import { t } from '../i18n/index.js';
import {
  drawMarkFallbackName,
  drawMarkMeasure,
  drawMarkGeometry,
} from '../annotations/drawMarks.js';
import { entityKind } from '../data/entityContext.js';
import { wrapLon } from '../geoDistance.js';
import { formatCoordinateLabel } from '../search/coordinateParser.js';
import {
  CORE_WORKFLOWS,
  pathFrame,
  scopeBox,
  scopePoint,
} from '../workflows/coreWorkflows.js';
import { createRunArtifacts } from '../workflows/artifacts.js';
import { cardMarkId, isShownDrawing } from '../workflows/placeScope.js';
import { createWorkflowRegistry } from '../workflows/registry.js';
import { createRuns } from '../workflows/runs.js';
import { sharedLocation } from '../ui/panelContext.js';
import { useEntityCardStore } from '../ui/stores/entityCard.js';
import { useRunsStore } from '../ui/stores/runs.js';

/**
 * Draw a run's overlay on the annotation board: a marker as a pin, an
 * outline as an area, a track (a satellite's path) as a line, with its
 * `band` (the ground its sensor covers beside it) as amber areas and any
 * marks `pathMarks(artifact)` gives for it (a host's: board specs). The marks
 * belong to the workflow, not to the person: they are placed as given (no
 * lookup, no merging with a mark already there), stay out of Draw, the
 * board's mark limit, clear and undo, and never move the camera. Each run
 * removes exactly the marks it placed.
 * @param {object} annotations The board (src/annotations/index.js).
 * @returns {(artifact: object) => ?(() => void)}
 */
export function annotationOverlay(
  annotations,
  { color = 'cyan', pathMarks = null } = {},
) {
  return (artifact) => {
    const spec =
      artifact?.kind === 'marker'
        ? {
            type: 'pin',
            manual: true,
            latitude: artifact.position.lat,
            longitude: artifact.position.lon,
            label: artifact.label || '',
            color,
          }
        : artifact?.kind === 'outline'
          ? {
              type: 'area',
              manual: true,
              ring: artifact.positions.map((p) => [p.lon, p.lat]),
              label: artifact.label || '',
              color,
              // A run's buffer: drawn dashed, as the board draws an
              // approximate area, with no size on it.
              ...(artifact.dashed ? { approximate: true, measure: false } : {}),
            }
          : artifact?.kind === 'track'
            ? {
                type: 'route',
                manual: true,
                // A pass's track runs past ±180° to stay continuous; the
                // board takes only [-180, 180] and draws the short way.
                path: artifact.positions.map((p) => [wrapLon(p.lon), p.lat]),
                label: artifact.label || '',
                color: 'amber',
              }
            : null;
    if (!spec || !annotations?.annotate) return null;
    const bands =
      artifact.kind === 'track' && Array.isArray(artifact.band)
        ? artifact.band
            .filter((ring) => Array.isArray(ring) && ring.length >= 4)
            .map((ring) => ({
              type: 'area',
              manual: true,
              ring: ring.map((p) => [p.lon, p.lat]),
              label: '',
              // No size on it: the band's area says nothing.
              measure: false,
              color: 'amber',
            }))
        : [];
    const controller = new AbortController();
    const ids = Promise.resolve(
      annotations.annotate([...bands, spec, ...marksFor(pathMarks, artifact)], {
        persist: true,
        flyTo: false,
        owner: 'workflow',
        signal: controller.signal,
      }),
    ).then(
      (result) =>
        (result?.results ?? [])
          .filter((entry) => entry?.ok && !entry.duplicate && entry.id)
          .map((entry) => entry.id),
      () => [],
    );
    return () => {
      controller.abort();
      void ids.then((list) => list.forEach((id) => annotations.remove(id)));
    };
  };
}

/**
 * A host's own marks for a path (a track artifact), drawn over it and
 * removed with it; none for anything else, and none when the host fails.
 */
function marksFor(pathMarks, artifact) {
  if (artifact.kind !== 'track' || typeof pathMarks !== 'function') return [];
  try {
    const marks = pathMarks(artifact);
    return Array.isArray(marks) ? marks.filter(Boolean) : [];
  } catch {
    return [];
  }
}

/**
 * A pin or shape drawn by hand as an `aoi` scope, or null for a voice mark,
 * a run's own mark, a hidden one, or one with no usable geometry. The scope
 * keeps the mark's id and its GeoJSON `outline` ([lon, lat], each polygon's
 * rings apart), which `positions` flattens.
 */
export function drawnScopeOf(mark) {
  if (!isShownDrawing(mark)) return null;
  const name = mark.name || drawMarkFallbackName(mark);
  const own = (scope) => ({
    ...scope,
    name,
    drawn: true,
    // The Areas tab finds a run's area by this (areaList.js).
    ...(typeof mark.id === 'string'
      ? { markId: mark.id, areaId: `drawn:${mark.id}` }
      : {}),
    // The id resolve_area gave the area it drew, for run_workflow's areaId.
    ...(typeof mark.areaId === 'string' && mark.areaId
      ? { resolvedAreaId: mark.areaId }
      : {}),
  });
  if (mark.type === 'pin') {
    const { lat, lon } = mark.anchor ?? {};
    return Number.isFinite(lat) && Number.isFinite(lon)
      ? own({
          kind: 'aoi',
          geometry: 'point',
          positions: [{ lat, lon }],
          outline: { type: 'Point', coordinates: [lon, lat] },
        })
      : null;
  }
  const geometry = drawMarkGeometry(mark);
  if (!geometry) return null;
  const toPoint = ([lon, lat]) => ({ lat, lon });
  if (geometry.type === 'LineString')
    return own({
      kind: 'aoi',
      geometry: 'line',
      positions: geometry.coordinates.map(toPoint),
      outline: geometry,
    });
  const rings =
    geometry.type === 'Polygon'
      ? [geometry.coordinates[0]]
      : geometry.coordinates.map((polygon) => polygon[0]);
  // A ring repeats its first point at the end.
  const positions = rings.flatMap((ring) => ring.slice(0, -1).map(toPoint));
  return positions.length >= 3
    ? own({ kind: 'aoi', geometry: 'polygon', positions, outline: geometry })
    : null;
}

/** Every pin and shape drawn by hand as a scope, newest first, with its mark. */
export function drawnScopes(marks = []) {
  const found = [];
  for (let i = marks.length - 1; i >= 0; i -= 1) {
    const scope = drawnScopeOf(marks[i]);
    if (scope) found.push({ mark: marks[i], scope });
  }
  return found;
}

/** The newest pin or shape drawn by hand as an `aoi` scope, or null. */
export function drawnScope(marks = []) {
  return drawnScopes(marks)[0]?.scope ?? null;
}

/**
 * Where a run can start now, best first: the selected item with a
 * position, the drawn pins and shapes (newest first), the view, then the
 * outlines resolve_area drew. A moving item (an
 * aircraft, a ship, a satellite) is marked `moving`; a view with no ground
 * in it is no place.
 * @param {{card?: object, view?: object, marks?: object[],
 *   selectedMarkId?: string|null}} now `selectedMarkId`: the mark picked on
 *   the map or in Areas, before a drawn shape's open card.
 * @returns {{key: string, label: string, detail?: string, markId?: string,
 *   selected?: boolean, scope: object}[]}
 */
export function runScopes({ card, view, marks, selectedMarkId: picked } = {}) {
  const scopes = [];
  const identity = card?.identity;
  const lat = identity?.lat ?? card?.lat;
  const lon = identity?.lon ?? card?.lon;
  // A drawn shape's own card: the shape is the place, listed first below, not
  // a point at its centre.
  const shapeOfCard = cardMarkId(card);
  const selectedMarkId = picked ?? shapeOfCard;
  if (
    !shapeOfCard &&
    identity?.layerId &&
    identity.id != null &&
    Number.isFinite(lat) &&
    Number.isFinite(lon)
  ) {
    const name = card.title || identity.label || String(identity.id);
    // A site's outline as its degrees box (src/data/entityContext.js).
    const box = card.outline;
    const bounds =
      box && [box.west, box.south, box.east, box.north].every(Number.isFinite)
        ? { west: box.west, south: box.south, east: box.east, north: box.north }
        : null;
    scopes.push({
      key: 'selected',
      label: t('Selected: {name}', { name }),
      scope: {
        kind: 'entity',
        layer: identity.layerId,
        id: String(identity.id),
        position: { lat, lon },
        name,
        ...(bounds ? { bounds } : {}),
        ...(entityKind(identity.layerId).moving ? { moving: true } : {}),
      },
    });
  }
  // Every drawn shape, the newest under its own key `drawn`: the one whose
  // card is open first, marked `selected`, then newest first; each carries
  // its size, or a pin where it is, for Setup to show.
  const option = ({ mark, scope }, key) => ({
    key,
    label: t('Drawn: {name}', { name: scope.name }),
    detail:
      scope.geometry === 'point'
        ? formatCoordinateLabel(scope.positions[0].lat, scope.positions[0].lon)
        : drawMarkMeasure(mark),
    markId: mark.id,
    ...(mark.id === selectedMarkId ? { selected: true } : {}),
    scope,
  });
  // An outline resolve_area drew (`origin: 'area'`) is not the person's
  // shape: it never takes the `drawn` key or "here", and comes after the
  // view, where run_workflow's areaId still finds it.
  const found = drawnScopes(marks);
  const drawn = found
    .filter(({ mark }) => mark.origin !== 'area')
    .map((each, index) =>
      option(each, index === 0 ? 'drawn' : `drawn:${each.mark.id}`),
    );
  const resolved = found
    .filter(({ mark }) => mark.origin === 'area')
    .map((each) => option(each, `area:${each.mark.id}`));
  scopes.push(
    ...[...drawn, ...resolved].filter((each) => each.selected),
    ...drawn.filter((each) => !each.selected),
  );
  const rect = view?.rect;
  if (
    rect &&
    view.groundFootprint !== false &&
    [rect.west, rect.south, rect.east, rect.north].every(Number.isFinite)
  )
    scopes.push({
      key: 'view',
      label: t('This view'),
      scope: {
        kind: 'scene',
        bounds: {
          west: rect.west,
          south: rect.south,
          east: rect.east,
          north: rect.north,
        },
        name: t('This view'),
      },
    });
  scopes.push(...resolved.filter((each) => !each.selected));
  return scopes;
}

/**
 * A "south,west|north,east" box (src/voice/viewBounds.js) as a view for
 * runScopes, or null.
 */
export function viewOf(bounds) {
  if (typeof bounds !== 'string') return null;
  const [south, west, north, east] = bounds.split(/[,|]/).map(Number);
  return [south, west, north, east].every(Number.isFinite)
    ? { rect: { west, south, east, north } }
    : null;
}

const KM_PER_DEG = 111.32;
/** How far the camera stands from a place for each kind of framing. */
const ORBIT_RANGE_M = 3_500_000;
const PLACE_MIN_RANGE_M = 2_000;
const RANGE_CEILING_M = 20_000_000;

/**
 * Where the camera looks when a run opens from the list, by its workflow's
 * `frame`: `place` fits the run's box (or stands over its point),
 * `district` frames the point at the run's own radius (`radiusKm`),
 * `orbit` looks from high above, as a pass's track needs. `{lat, lon,
 * rangeM}`, or null for `item`, `none`, no frame or no place.
 * @param {?string} frame
 * @param {{resolvedInput: {scope: object, params?: object}}} record
 */
export function runFrame(frame, record) {
  if (frame !== 'place' && frame !== 'district' && frame !== 'orbit')
    return null;
  const scope = areaOfRun(record);
  if (!scope) return null;
  const box =
    scopeBox(scope) ??
    (scope.kind === 'entity' ? (scope.bounds ?? null) : null);
  let lat;
  let lon;
  let spanKm = 0;
  if (
    box &&
    [box.west, box.south, box.east, box.north].every(Number.isFinite)
  ) {
    const width =
      box.west > box.east ? box.east + 360 - box.west : box.east - box.west;
    lat = (box.south + box.north) / 2;
    lon = wrapLon(box.west + width / 2);
    const cos = Math.max(0.05, Math.cos((lat * Math.PI) / 180));
    spanKm = Math.max(
      (box.north - box.south) * KM_PER_DEG,
      width * KM_PER_DEG * cos,
    );
  } else {
    const at = scopePoint(scope);
    if (!at || !Number.isFinite(at.lat) || !Number.isFinite(at.lon))
      return null;
    ({ lat, lon } = at);
  }
  let rangeM;
  if (frame === 'orbit') rangeM = Math.max(ORBIT_RANGE_M, spanKm * 2_000);
  else if (frame === 'district') {
    const radiusKm = Number(record.resolvedInput.params?.radiusKm);
    rangeM = spanKm
      ? spanKm * 1_600
      : (Number.isFinite(radiusKm) && radiusKm > 0 ? radiusKm : 2) * 3_000;
  } else rangeM = Math.max(PLACE_MIN_RANGE_M, spanKm * 1_600);
  return { lat, lon, rangeM: Math.min(RANGE_CEILING_M, Math.round(rangeM)) };
}

/** The area a run worked on: its buffered area, else its place as given. */
const areaOfRun = (record) =>
  record?.runScope ?? record?.resolvedInput?.scope ?? null;

/**
 * Where Recent Imagery looks for a run's place: a drawn line or shape's box,
 * the view's, or a selected site's outline (`bounds`), or the point it runs
 * on (`lat`, `lon`).
 * @param {?object} scope
 * @returns {?({bounds: object} | {lat: number, lon: number})}
 */
export function imageryPlace(scope) {
  if (!scope) return null;
  const bounds = scopeBox(scope) ?? outlineOf(scope);
  if (bounds) return { bounds };
  const at = scopePoint(scope);
  return at && Number.isFinite(at.lat) && Number.isFinite(at.lon)
    ? { lat: at.lat, lon: at.lon }
    : null;
}

/** A selected site's outline box (runScopes' `bounds`), or null. */
function outlineOf(scope) {
  const box = scope.kind === 'entity' ? scope.bounds : null;
  return box &&
    [box.west, box.south, box.east, box.north].every(Number.isFinite)
    ? { west: box.west, south: box.south, east: box.east, north: box.north }
    : null;
}

/**
 * @param {object} options
 * @param {object} options.pinia
 * @param {?object} options.annotations The annotation board.
 * @param {object|Function} options.catalog The full tool catalog or its
 *   loader (src/standalone/toolCatalog.js `loadWorkflowCatalog`).
 * @param {(name: string, args: object) => Promise<object>} options.run The
 *   app's action runner, for flying the camera and opening an item.
 * @param {?() => ?object} [options.currentView] The camera's view as
 *   runScopes reads it, at the moment of asking (see viewOf); without it,
 *   Context's last view.
 * @param {?(place: object, pick: {satellite: string, day: string},
 *   scope: object, params: {buffer_km?: number}) => Promise<boolean | {run: object}>} [options.showImagery]
 *   Shows a pass's picture in Recent Imagery over the run's place
 *   (`imageryPlace`, its buffered area) or its scope with the run's buffer, `{run}` when a Recent Imagery run shows
 *   it; without it, Image does nothing.
 * @returns {{registry: object, runs: object, scopes: () => object[],
 *   start: (request: object) => {run?: object, error?: Error},
 *   destroy: () => void}} `scopes` and `start` as TOOLS ▸ Workflows uses
 *   them: a started run shows in Context ▸ Runs.
 */
export function installWorkflows({
  pinia,
  annotations,
  catalog,
  run,
  currentView = null,
  showImagery = null,
}) {
  const registry = createWorkflowRegistry();
  for (const def of CORE_WORKFLOWS) registry.register(def);
  // A host's marks for every path (addPathMarks); one that fails gives none.
  const pathMarkers = new Set();
  const pathMarks = (artifact) =>
    [...pathMarkers].flatMap((marker) => {
      try {
        return marker(artifact) ?? [];
      } catch {
        return [];
      }
    });
  const runs = createRuns({
    registry,
    catalog,
    artifacts: createRunArtifacts({
      apply: annotationOverlay(annotations, { pathMarks }),
    }),
  });
  const cards = useEntityCardStore(pinia);
  const store = useRunsStore(pinia);
  // A position Context withholds or blurs is no place to run from.
  const shareableCard = () => {
    const shared = sharedLocation(cards);
    return shared && !shared.approximateCellCenter ? cards.card : null;
  };
  const scopes = () =>
    runScopes({
      card: shareableCard(),
      view: currentView ? currentView() : cards.view,
      marks: annotations?.list?.() ?? [],
      selectedMarkId: annotations?.getSelectedId?.() ?? null,
    });
  store.connect({
    runs,
    registry,
    flyTo: ({ lat, lon, rangeM = 3000 }) =>
      run('fly_to_location', {
        latitude: lat,
        longitude: lon,
        viewMode: 'overview',
        rangeM,
      }),
    // Where Path looks: the run's place with that pass's track in view.
    framePath: (runId, index) => {
      const record = runs.get(runId);
      return record
        ? pathFrame(areaOfRun(record), record.evidence[index]?.track)
        : null;
    },
    // A pass's picture: its satellite's day over the run's own place.
    showImagery: (runId, index) => {
      const record = runs.get(runId);
      const pick = record?.evidence[index]?.imagery;
      const place = pick ? imageryPlace(areaOfRun(record)) : null;
      const km = record?.resolvedInput.params?.buffer_km;
      return place && showImagery
        ? showImagery(
            place,
            pick,
            record.resolvedInput.scope,
            km ? { buffer_km: km } : {},
          )
        : false;
    },
    open: ({ layerId, id }) => {
      if (layerId === 'cctv')
        return run('control_cctv', {
          action: 'select',
          cameraQuery: String(id),
        });
      return run('track_entity', { query: String(id), layerId });
    },
    scopes,
    // A run opened from the list: the camera frames it as its workflow says.
    frameRun: (runId) => {
      const record = runs.get(runId);
      const frame = record
        ? runFrame(registry.get(record.workflowId)?.frame, record)
        : null;
      if (!frame) return false;
      void run('fly_to_location', {
        latitude: frame.lat,
        longitude: frame.lon,
        viewMode: 'overview',
        rangeM: frame.rangeM,
      });
      return true;
    },
  });
  // TOOLS ▸ Workflows lists the places as the selection and the drawn
  // shapes change; a drawn shape renamed renames its runs' place.
  const renamePlaces = () => {
    for (const { mark, scope } of drawnScopes(annotations?.list?.() ?? []))
      if (typeof mark.id === 'string') runs.renamePlace(mark.id, scope.name);
  };
  const publish = () => {
    renamePlaces();
    store.publishScopes(scopes());
  };
  const stopCard = watch(() => [cards.card, cards.locationWithheld], publish);
  const offBoard = annotations?.onChange?.(publish);
  return {
    registry,
    runs,
    scopes,
    start: (request) => store.start(request),
    /**
     * Draw a host's own marks with every path from now on: `marker(artifact)`
     * gets the track artifact (`positions`, `label`, `band`, and `inView`:
     * the stretch from rise to set, `{positions, from, to}`, with `before`
     * or `after` true where the pass goes on past the window searched) and
     * returns board specs. Returns the removal.
     */
    addPathMarks(marker) {
      if (typeof marker !== 'function')
        throw new TypeError('addPathMarks takes a function');
      pathMarkers.add(marker);
      return () => pathMarkers.delete(marker);
    },
    /** The workflows that can run on the selected item, as it is now. */
    forSelected: () => store.workflowsForSelected(),
    /**
     * Open a workflow's Setup in Context on the selected item; false when
     * no item it can run on is selected or the workflow is unknown.
     */
    openSetup: (workflowId) =>
      store.openSetupOn(workflowId, 'selected') === true,
    destroy() {
      stopCard();
      offBoard?.();
      store.connect(null);
      for (const record of runs.list()) runs.clear(record.runId);
    },
  };
}
