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
  drawMarkGeometry,
} from '../annotations/drawMarks.js';
import { entityKind } from '../data/entityContext.js';
import { CORE_WORKFLOWS } from '../workflows/coreWorkflows.js';
import { createRunArtifacts } from '../workflows/artifacts.js';
import { createWorkflowRegistry } from '../workflows/registry.js';
import { createRuns } from '../workflows/runs.js';
import { sharedLocation } from '../ui/panelContext.js';
import { useEntityCardStore } from '../ui/stores/entityCard.js';
import { useRunsStore } from '../ui/stores/runs.js';

/**
 * Draw a run's overlay on the annotation board: a marker as a pin, an
 * outline as an area. The marks belong to the workflow, not to the person:
 * they are placed as given (no lookup, no merging with a mark already
 * there), stay out of Draw, the board's mark limit, clear and undo, and
 * never move the camera. Each run removes exactly the marks it placed.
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
          : null;
    if (!spec || !annotations?.annotate) return null;
    const controller = new AbortController();
    const ids = Promise.resolve(
      annotations.annotate([spec], {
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

/** The newest pin or shape drawn by hand as an `aoi` scope, or null. */
export function drawnScope(marks = []) {
  for (let i = marks.length - 1; i >= 0; i -= 1) {
    const mark = marks[i];
    if (mark?.manual !== true || mark.hidden || mark.owner) continue;
    const name = mark.name || drawMarkFallbackName(mark);
    if (mark.type === 'pin') {
      const { lat, lon } = mark.anchor ?? {};
      if (Number.isFinite(lat) && Number.isFinite(lon))
        return {
          kind: 'aoi',
          geometry: 'point',
          positions: [{ lat, lon }],
          name,
          drawn: true,
        };
      continue;
    }
    const geometry = drawMarkGeometry(mark);
    if (!geometry) continue;
    const toPoint = ([lon, lat]) => ({ lat, lon });
    if (geometry.type === 'LineString')
      return {
        kind: 'aoi',
        geometry: 'line',
        positions: geometry.coordinates.map(toPoint),
        name,
        drawn: true,
      };
    const rings =
      geometry.type === 'Polygon'
        ? [geometry.coordinates[0]]
        : geometry.coordinates.map((polygon) => polygon[0]);
    // A ring repeats its first point at the end.
    const positions = rings.flatMap((ring) => ring.slice(0, -1).map(toPoint));
    if (positions.length >= 3)
      return { kind: 'aoi', geometry: 'polygon', positions, name, drawn: true };
  }
  return null;
}

/**
 * Where a run can start now, best first: the selected item with a
 * position, the newest drawn pin or shape, the view. A moving item (an
 * aircraft, a ship, a satellite) is marked `moving`; a view with no ground
 * in it is no place.
 * @param {{card?: object, view?: object, marks?: object[]}} now
 * @returns {{key: string, label: string, scope: object}[]}
 */
export function runScopes({ card, view, marks } = {}) {
  const scopes = [];
  const identity = card?.identity;
  const lat = identity?.lat ?? card?.lat;
  const lon = identity?.lon ?? card?.lon;
  if (
    identity?.layerId &&
    identity.id != null &&
    Number.isFinite(lat) &&
    Number.isFinite(lon)
  ) {
    const name = card.title || identity.label || String(identity.id);
    scopes.push({
      key: 'selected',
      label: t('Selected: {name}', { name }),
      scope: {
        kind: 'entity',
        layer: identity.layerId,
        id: String(identity.id),
        position: { lat, lon },
        name,
        ...(entityKind(identity.layerId).moving ? { moving: true } : {}),
      },
    });
  }
  const drawn = drawnScope(marks);
  if (drawn)
    scopes.push({
      key: 'drawn',
      label: t('Drawn: {name}', { name: drawn.name }),
      scope: drawn,
    });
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
    flyTo: ({ lat, lon }) =>
      run('fly_to_location', {
        latitude: lat,
        longitude: lon,
        viewMode: 'overview',
        rangeM: 3000,
      }),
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
