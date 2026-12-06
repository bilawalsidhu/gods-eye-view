/**
 * Analysis workflows in the application: the registry with Core's own
 * workflows, the session's runs, their map overlays on the annotation board,
 * and where a run can start. A host registers its own workflows on the
 * returned registry.
 */
import { t } from '../i18n/index.js';
import {
  drawMarkFallbackName,
  drawMarkGeometry,
} from '../annotations/drawMarks.js';
import { CORE_WORKFLOWS } from '../workflows/coreWorkflows.js';
import { createRunArtifacts } from '../workflows/artifacts.js';
import { createWorkflowRegistry } from '../workflows/registry.js';
import { createRuns } from '../workflows/runs.js';
import { useEntityCardStore } from '../ui/stores/entityCard.js';
import { useRunsStore } from '../ui/stores/runs.js';

/**
 * Draw a run's overlay on the annotation board: a marker as a pin, an
 * outline as an area. Marks stay until removed (`persist`) and never move
 * the camera of their own accord beyond what the board does for new marks.
 * A pin the board matched to a mark already there is not the run's, so it
 * is left alone on removal.
 * @param {object} annotations The board (src/annotations/index.js).
 * @returns {(artifact: object) => ?(() => void)}
 */
export function annotationOverlay(annotations, { color = 'cyan' } = {}) {
  return (artifact) => {
    const spec =
      artifact?.kind === 'marker'
        ? {
            type: 'pin',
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

/** The newest shape drawn by hand as an `aoi` scope, or null. */
export function drawnScope(marks = []) {
  for (let i = marks.length - 1; i >= 0; i -= 1) {
    const mark = marks[i];
    if (mark?.manual !== true || mark.hidden) continue;
    const geometry = drawMarkGeometry(mark);
    if (!geometry) continue;
    const name = mark.name || drawMarkFallbackName(mark);
    const toPoint = ([lon, lat]) => ({ lat, lon });
    if (geometry.type === 'LineString')
      return {
        kind: 'aoi',
        geometry: 'line',
        positions: geometry.coordinates.map(toPoint),
        name,
      };
    const rings =
      geometry.type === 'Polygon'
        ? [geometry.coordinates[0]]
        : geometry.coordinates.map((polygon) => polygon[0]);
    // A ring repeats its first point at the end.
    const positions = rings.flatMap((ring) => ring.slice(0, -1).map(toPoint));
    if (positions.length >= 3)
      return { kind: 'aoi', geometry: 'polygon', positions, name };
  }
  return null;
}

/**
 * Where a run can start now, best first: the selected item with a
 * position, the newest drawn shape, the view.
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
 * @param {object} options
 * @param {object} options.pinia
 * @param {?object} options.annotations The annotation board.
 * @param {object|Function} options.catalog The full tool catalog or its
 *   loader (src/standalone/toolCatalog.js `loadWorkflowCatalog`).
 * @param {(name: string, args: object) => Promise<object>} options.run The
 *   app's action runner, for flying the camera and opening an item.
 * @returns {{registry: object, runs: object, scopes: () => object[],
 *   start: (request: object) => {run?: object, error?: Error},
 *   destroy: () => void}} `scopes` and `start` as TOOLS ▸ Workflows uses
 *   them: a started run shows in Context ▸ Runs.
 */
export function installWorkflows({ pinia, annotations, catalog, run }) {
  const registry = createWorkflowRegistry();
  for (const def of CORE_WORKFLOWS) registry.register(def);
  const runs = createRuns({
    registry,
    catalog,
    artifacts: createRunArtifacts({ apply: annotationOverlay(annotations) }),
  });
  const cards = useEntityCardStore(pinia);
  const store = useRunsStore(pinia);
  const scopes = () =>
    runScopes({
      card: cards.card,
      view: cards.view,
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
  return {
    registry,
    runs,
    scopes,
    start: (request) => store.start(request),
    destroy() {
      store.connect(null);
      for (const record of runs.list()) runs.clear(record.runId);
    },
  };
}
