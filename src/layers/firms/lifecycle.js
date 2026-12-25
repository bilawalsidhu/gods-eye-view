import { FIRMS_OVERLAY_SOURCE_ID } from '../../data/firmsLabels.js';
import {
  clearSpotlightLayerCount,
  isSpotlightActive,
  layerMatchesSpotlightTarget,
  subscribeSpotlight,
} from '../../data/spotlight.js';

export function createLifecycle({
  layerState,
  services,
  components,
  config,
  feed,
}) {
  const { registerPickOwner, unregisterPickOwner } = services.picking;
  const { clearSelectedEntityContextForLayer } = services.context;
  const { id, overlayHost } = config;
  const spotlightLayerId = 'firms';
  let spotlightTargeted = false;

  const methods = {
    /**
     * Shell services: `imageryHost()` resolves where draped imagery goes on
     * the active map stack (globe or 3D tiles, src/maps/imageryHost.js). The
     * heatmap moves with it; without a host it drapes on viewer.imageryLayers.
     * @param {{imageryHost?: () => {collection: ?Object, kind: string}}|null} services
     */
    attachShellServices(services) {
      layerState._imageryHost =
        typeof services?.imageryHost === 'function'
          ? services.imageryHost
          : null;
      layerState._heatImagery?.rehome();
    },

    init(viewer, { panel = null } = {}) {
      if (layerState._destroyed) return;
      layerState._viewer = viewer;
      layerState._panel = panel ?? layerState._panel;
      layerState._initialized = true;
    },

    async enable(viewer) {
      if (layerState._destroyed) return;
      layerState._enabled = true;
      layerState._viewer = viewer;
      if (!layerState._initialized) this.init(viewer);
      layerState._visibility.show = true;
      // The GPU culls the far side each frame, so retained rows are right
      // for wherever the camera went while the layer was off.
      if (layerState._icons) layerState._icons.show = !layerState._standIn;
      overlayHost.setVisible(FIRMS_OVERLAY_SOURCE_ID, true);
      // A filter can leave an old raster cached while the current set is empty.
      layerState._heatImagery?.setShow(
        layerState._fires.length > 0 && !layerState._standIn,
      );
      // The camera can have crossed the hand-off while the layer was off.
      components.rendering.applyHandoffFade(true);
      components.viewport.installLodWatcher();
      components.viewport.installMoveEndWatcher();
      components.selection.installClickHandler();
      if (!layerState._spotlightUnsub) {
        spotlightTargeted =
          isSpotlightActive() && layerMatchesSpotlightTarget(spotlightLayerId);
        layerState._spotlightUnsub = subscribeSpotlight(() => {
          if (!layerState._enabled || layerState._destroyed) return;
          const targetsNow =
            isSpotlightActive() &&
            layerMatchesSpotlightTarget(spotlightLayerId);
          if (!targetsNow && !spotlightTargeted) return;
          spotlightTargeted = targetsNow;
          layerState._cellCacheByGrid.clear();
          components.rendering.renderCurrentLod?.(true);
        });
      }
      registerPickOwner(id, (pickedId) =>
        layerState._pickIndexById.has(pickedId),
      );
      if (!layerState._fires.length && !layerState._loading)
        await components.ingestion.loadHeatmap();
      else if (layerState._fires.length > 0)
        components.rendering.renderCurrentLod?.(true);
    },

    /**
     * Let an application draw the detections in place of the layer's
     * markers. While a stand-in is set, the glows, the heatmap and the
     * ambient cards are hidden and everything else works as before: a click
     * on a fire the stand-in draws (`standIn.hitTest(screenPosition)`, which
     * answers a detection record from the same source, or null) selects it
     * and moves the camera to it as a click on its marker does, the selected
     * fire's card shows, and a click on empty space clears the selection.
     * Its optional `focusRangeM(record)` gives how far, in metres, the camera
     * stands from a fire it draws when moving to it, for fires drawn larger
     * than a marker; without one, or for null, the usual fire framing holds.
     * `null` brings the markers back. The selection is kept either way.
     * @param {?{hitTest: (screenPosition: {x: number, y: number}) => ?Object, focusRangeM?: (record: Object) => ?number}} standIn
     */
    setMarkerStandIn(standIn) {
      layerState._standIn =
        typeof standIn?.hitTest === 'function' ? standIn : null;
      layerState._heatImagery?.setShow(
        layerState._enabled &&
          layerState._fires.length > 0 &&
          !layerState._standIn,
      );
      components.rendering.applyHandoffFade(true);
      components.cards.rebuildAmbientLabels();
    },

    disable() {
      layerState.request?.abort();
      layerState.request = null;
      layerState._loading = false;
      layerState._enabled = false;
      // The detection walk lets go of its fires and their floor pins.
      components.queries?.resetCaches?.();
      if (layerState._spotlightUnsub) {
        layerState._spotlightUnsub();
        layerState._spotlightUnsub = null;
      }
      spotlightTargeted = false;
      clearSpotlightLayerCount(spotlightLayerId);
      components.selection.clearFireSelection();
      layerState._visibility.show = false;
      if (layerState._icons) layerState._icons.show = false;
      layerState._heatImagery?.setShow(false);
      overlayHost.clearSource(FIRMS_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(FIRMS_OVERLAY_SOURCE_ID, false);
      clearSelectedEntityContextForLayer(id);
      components.selection.removeClickHandler();
      components.viewport.removeMoveEndWatcher();
      unregisterPickOwner(id);
      components.viewport.removeLodWatcher();
      components.rendering.announceFires();
    },

    /**
     * Reclaim cached FIRMS detections, grid cell caches, GPU icon sets, and
     * heatmap imagery while the layer is disabled so constrained/mobile devices
     * release RAM/VRAM on Smart Layers retirement while remaining re-enableable.
     */
    releaseMemory(viewer = layerState._viewer) {
      if (layerState._enabled || layerState._destroyed) return false;
      components.rendering.removeDetectionCollections(viewer);
      components.selection.clearContextRegistrations?.();
      components.queries.resetCaches?.();
      components.rendering.resetCaches?.();
      layerState._allFires = [];
      layerState._allFiresPayload = null;
      layerState._allFiresByFrp = [];
      layerState._fires = [];
      layerState._firesByFrp = [];
      layerState._heldFires = [];
      layerState._revealedKey = null;
      layerState._count = 0;
      layerState._totalCount = 0;
      layerState._cellCount = 0;
      layerState._lastUpdate = null;
      layerState._at = null;
      layerState._currentLodIndex = -1;
      layerState._lastViewRect = null;
      layerState._handoffHeat = -1;
      layerState._camSnapValid = false;
      layerState._cellCacheByGrid.clear();
      clearTimeout(layerState._heatRebuildTimer);
      layerState._heatRebuildTimer = null;
      layerState._heatImagery?.destroy();
      layerState._heatImagery = null;
      layerState._heatRaster = null;
      layerState._labelCandidates = [];
      layerState._pickIndexById.clear();
      layerState._fireByCardId.clear();
      components.rendering.announceFires();
      return true;
    },

    destroy(viewer = layerState._viewer) {
      layerState.request?.abort();
      layerState.request = null;
      layerState._loading = false;
      if (layerState._destroyed) return;
      layerState._destroyed = true;
      layerState._enabled = false;
      // The detection walk lets go of its fires and their floor pins.
      components.queries?.resetCaches?.();
      if (layerState._spotlightUnsub) {
        layerState._spotlightUnsub();
        layerState._spotlightUnsub = null;
      }
      spotlightTargeted = false;
      clearSpotlightLayerCount(spotlightLayerId);
      components.viewport.removeLodWatcher();
      components.viewport.removeMoveEndWatcher();
      components.selection.removeClickHandler();
      unregisterPickOwner(id);
      layerState._initialized = false;
      layerState._visibility.show = false;
      components.rendering.removeDetectionCollections(viewer);
      components.selection.clearContextRegistrations();
      clearSelectedEntityContextForLayer(id);
      layerState._allFires = [];
      layerState._allFiresPayload = null;
      layerState._allFiresByFrp = [];
      layerState._fires = [];
      layerState._firesByFrp = [];
      layerState._cellCacheByGrid.clear();
      clearTimeout(layerState._heatRebuildTimer);
      layerState._heatRebuildTimer = null;
      layerState._heatImagery?.destroy();
      layerState._heatImagery = null;
      layerState._heatRaster = null;
      layerState._imageryHost = null;
      layerState._panel = null;
      overlayHost.clearSource(FIRMS_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(FIRMS_OVERLAY_SOURCE_ID, false);
      layerState._selectedFire = null;
      layerState._standIn = null;
      layerState._labelCandidates = [];
      layerState._pickIndexById.clear();
      layerState._fireByCardId.clear();
      components.rendering.announceFires();
    },
  };

  return { methods };
}
