import { createTransitSource } from './source.js';
import { createTrails } from './trails.js';
import { createActivity } from './activity.js';
import { createState } from './state.js';
import { createHeight } from './height.js';
import { createRendering } from './rendering.js';
import { createSelection } from './selection.js';
import { createIngestion } from './ingestion.js';
import { createViewport } from './viewport.js';
import { createQueries } from './queries.js';
import { createLifecycle } from './lifecycle.js';
import { createTesting } from './testing.js';
import { createTransitCockpitSubject } from './cockpitSubject.js';
import { createControls } from './controls.js';
import { MAX_VEHICLES_TOTAL, TRANSIT_POLL_MS } from './policy.js';

/**
 * Construct one Transit layer with its own scene state and supplied services.
 *
 * Nothing here is module-global: the viewer, the point collection, the vehicle
 * and height maps, the in-flight requests, the manager handle and the overlay
 * host all live on the instance this returns, and `destroy()` releases every
 * shared registration it took (sprite collection, pick owner, render hold,
 * camera listener).
 *
 * @param {{services: object}} options
 * @returns {object} The data-layer module the manager registers.
 */
export function createTransitLayer({
  services,
  source = createTransitSource(),
}) {
  if (!services?.overlays || !services?.render || !services?.sprites) {
    throw new TypeError(
      'A transit layer needs overlay, render and sprite services',
    );
  }
  if (
    typeof source?.requestSnapshot !== 'function' ||
    typeof source?.getHistory !== 'function'
  ) {
    throw new TypeError(
      'A transit source needs snapshot and history operations',
    );
  }
  const state = createState({ services });
  const parts = {};
  const context = { state, services, parts, source };
  parts.activity = createActivity(context);
  parts.trails = createTrails(context);
  parts.height = createHeight(context);
  parts.selection = createSelection(context);
  parts.rendering = createRendering(context);
  parts.ingestion = createIngestion(context);
  parts.viewport = createViewport(context);
  parts.queries = createQueries(context);
  parts.lifecycle = createLifecycle(context);
  parts.testing = createTesting(context);
  parts.cockpit = createTransitCockpitSubject(context);
  parts.controls = createControls(context);

  const layer = Object.assign(
    { updateInterval: TRANSIT_POLL_MS },
    parts.lifecycle.methods,
    parts.queries.methods,
    parts.cockpit.methods,
    parts.controls.methods,
    {
      /**
       * Select a vehicle by the id its card has, as a click on it does.
       * @param {string} id
       * @param {{center?: boolean}} [options]
       * @returns {boolean} False for a vehicle of a hidden category.
       */
      pickById(id, options) {
        const entry = state._vehicles.get(parts.selection.vehicleKeyFor(id));
        if (entry && !parts.rendering.categoryShown(entry)) return false;
        return parts.selection.pickVehicle(id, options);
      },
      /**
       * Follow the vehicle a card names with the camera (its card's
       * Follow): selected as a click selects it, then followed where it is
       * drawn. The one already followed stays followed.
       * @param {string} id
       * @returns {boolean} Whether the camera follows it; false for a
       *   vehicle of a hidden category.
       */
      trackById(id) {
        const entry = state._vehicles.get(parts.selection.vehicleKeyFor(id));
        if (entry && !parts.rendering.categoryShown(entry)) return false;
        return parts.selection.trackVehicle(id);
      },
      /** Whether the camera follows the selected vehicle now. */
      isFollowed() {
        return parts.selection.isSelectedFollowed();
      },
      /** Whether the vehicle a card names is the one selected. */
      isSelected(id) {
        const key = parts.selection.vehicleKeyFor(id);
        return key !== null && key === state._selectedKey;
      },
      /** Deselect the selected vehicle, as a click on the map does. */
      clearSelection() {
        parts.selection.clearSelection();
        services.render.governorRequestRender('transit-selection');
        return true;
      },
      /**
       * Warm the server feed catalog without enabling the layer or starting
       * snapshots, timers, proximity checks or viewer work.
       * @param {{ signal?: AbortSignal | null }} [options]
       * @returns {Promise<ReadonlyArray<object> | undefined>}
       */
      prepareCoverage(options) {
        return parts.viewport.prepareCoverage(options);
      },
    },
  );
  if (parts.activity) {
    // Only a source that serves compact viewports can start at country scale.
    layer.prepareActivity = parts.activity.prepare;
    layer.presentActivity = parts.activity.present;
    layer.refineActivity = parts.activity.refine;
    layer.presentingActivity = parts.activity.presenting;
    layer.activityMode = parts.activity.mode;
    layer.activityCoverage = (cap = state._volumeCap) => {
      const bytes = source.placementBytesPerVehicle;
      const count = Math.min(
        cap?.summaryOnly
          ? state._vehicles.size
          : (cap?.maxVehicles ?? MAX_VEHICLES_TOTAL),
        MAX_VEHICLES_TOTAL,
      );
      return {
        overview: parts.activity.active || parts.activity.presenting(),
        detailFeedIds: new Set(state._activeFeeds.keys()),
        placementBytesPerVehicle:
          Number.isFinite(bytes) && bytes > 0 ? bytes : 0,
        placementMb:
          Number.isFinite(bytes) && bytes > 0
            ? Math.ceil((count * bytes) / 1_000_000)
            : 0,
      };
    };
    layer.setActivityTier = parts.activity.setTier;
    layer.hasRetainedAutoPresentation = () => parts.activity.released;
    layer.setAutoManaged = (value, options) =>
      parts.activity.managed(value, options?.promote);
    layer.setLayerOpacity = parts.activity.opacity;
  }
  Object.defineProperty(layer, 'testing', { value: parts.testing });
  return layer;
}
