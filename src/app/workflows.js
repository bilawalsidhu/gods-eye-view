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
import {
  CORE_WORKFLOWS,
  pathFrame,
  scopeBox,
  scopePoint,
} from '../workflows/coreWorkflows.js';
import { createRunArtifacts } from '../workflows/artifacts.js';
import { createWorkflowRegistry } from '../workflows/registry.js';
import { createRuns } from '../workflows/runs.js';
import { sharedLocation } from '../ui/panelContext.js';
import { useEntityCardStore } from '../ui/stores/entityCard.js';
import { useRunsStore } from '../ui/stores/runs.js';

/**
 * Draw a run's overlay on the annotation board: a marker as a pin, an
 * outline as an area, a track (a satellite's path) as a line, with its
 * `band` (the ground its sensor covers beside it) as amber areas. The marks
 * belong to the workflow, not to the person: they are placed as given (no
 * lookup, no merging with a mark already there), stay out of Draw, the
 * board's mark limit, clear and undo, and never move the camera. Each run
 * removes exactly the marks it placed.
 * @param {object} annotations The board (src/annotations/index.js).
 * @returns {(artifact: object) => ?(() => void)}
 */
export function annotationOverlay(annotations, { color = 'cyan' } = {}) {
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
      annotations.annotate([...bands, spec], {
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
 * A pin or shape drawn by hand as an `aoi` scope, or null for a voice mark,
 * a run's own mark, a hidden one, or one with no usable geometry. The scope
 * keeps the mark's id and its GeoJSON `outline` ([lon, lat], each polygon's
 * rings apart), which `positions` flattens.
 */
export function drawnScopeOf(mark) {
  if (mark?.manual !== true || mark.hidden || mark.owner) return null;
  const name = mark.name || drawMarkFallbackName(mark);
  const own = (scope) => ({
    ...scope,
    name,
    drawn: true,
    ...(typeof mark.id === 'string' ? { markId: mark.id } : {}),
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
 * position, the drawn pins and shapes (newest first), the view. A moving item (an
 * aircraft, a ship, a satellite) is marked `moving`; a view with no ground
 * in it is no place.
 * @param {{card?: object, view?: object, marks?: object[]}} now
 * @returns {{key: string, label: string, detail?: string, markId?: string,
 *   selected?: boolean, scope: object}[]}
 */
export function runScopes({ card, view, marks } = {}) {
  const scopes = [];
  const identity = card?.identity;
  const lat = identity?.lat ?? card?.lat;
  const lon = identity?.lon ?? card?.lon;
  // A drawn shape's own card (src/ui/placeCard.js drawnPlaceIdentity): the
  // shape is the place, listed first below, not a point at its centre.
  const selectedMarkId =
    typeof identity?.id === 'string' && identity.id.startsWith('drawn:')
      ? identity.id.slice('drawn:'.length)
      : null;
  if (
    !selectedMarkId &&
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
  // its size for Setup to show.
  const drawn = drawnScopes(marks).map(({ mark, scope }, index) => ({
    key: index === 0 ? 'drawn' : `drawn:${mark.id}`,
    label: t('Drawn: {name}', { name: scope.name }),
    detail: drawMarkMeasure(mark),
    markId: mark.id,
    ...(mark.id === selectedMarkId ? { selected: true } : {}),
    scope,
  }));
  scopes.push(
    ...drawn.filter((option) => option.selected),
    ...drawn.filter((option) => !option.selected),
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
 *   scope: object) => Promise<boolean | {run: object}>} [options.showImagery]
 *   Shows a pass's picture in Recent Imagery over the run's place
 *   (`imageryPlace`) or its scope, `{run}` when a Recent Imagery run shows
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
  const runs = createRuns({
    registry,
    catalog,
    artifacts: createRunArtifacts({ apply: annotationOverlay(annotations) }),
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
        ? pathFrame(record.resolvedInput.scope, record.evidence[index]?.track)
        : null;
    },
    // A pass's picture: its satellite's day over the run's own place.
    showImagery: (runId, index) => {
      const record = runs.get(runId);
      const pick = record?.evidence[index]?.imagery;
      const place = pick ? imageryPlace(record.resolvedInput.scope) : null;
      return place && showImagery
        ? showImagery(place, pick, record.resolvedInput.scope)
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
  });
  // TOOLS ▸ Workflows lists the places as the selection and the drawn
  // shapes change.
  const publish = () => store.publishScopes(scopes());
  const stopCard = watch(() => [cards.card, cards.locationWithheld], publish);
  const offBoard = annotations?.onChange?.(publish);
  return {
    registry,
    runs,
    scopes,
    start: (request) => store.start(request),
    destroy() {
      stopCard();
      offBoard?.();
      store.connect(null);
      for (const record of runs.list()) runs.clear(record.runId);
    },
  };
}
