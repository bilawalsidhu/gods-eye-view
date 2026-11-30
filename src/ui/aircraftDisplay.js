import { useDisplayStore } from './stores/display.js';
import { applicationPinia } from './vueRuntime.js';

/** Own the shared aircraft display preference and its controls. */
export class AircraftDisplay {
  constructor({
    elements,
    readDataManager,
    layout,
    store = useDisplayStore(applicationPinia()),
  }) {
    Object.assign(this, elements, {
      readDataManager,
      store,
      _layoutRightPanels: layout,
    });
    // Both aircraft layers default to models enabled in proximity mode.
    this._models3dEnabled = true;
    this._models3dMode = 'proximity';
  }
  get _dataManager() {
    return this.readDataManager();
  }
  _setModels3dParams(params, { origin = 'user' } = {}) {
    this._dataManager?.setLayerParams('flights', params, { origin });
    this._dataManager?.setLayerParams('military', params, { origin });
  }

  _syncModels3dFromLayerState(state) {
    const options = state?.options?.flights;
    if (!options) return;
    this._models3dEnabled = options.models3d === true;
    this._models3dMode = options.models3dMode === 'all' ? 'all' : 'proximity';
    this._publishModels3d();
    this._layoutRightPanels();
  }

  _syncModels3dModeRow() {
    this._publishModels3d();
    this._layoutRightPanels();
  }

  /** Present the 3D aircraft group as its controls show it. */
  _publishModels3d() {
    this.store.publishModels3d({
      pressed: this._models3dEnabled,
      mode: this._models3dMode,
    });
  }

  /**
   * Wires the Display panel's 3D toggle to the flights layer's models3d param.
   * Proximity mode is on by default. Below the altitude ceiling it admits the
   * nearest MODEL_MAX contacts in view, so models cost nothing at globe scale.
   * All is opt-in. Off returns the fleet to flat billboards. Selecting a contact
   * never changes its form.
   * @returns {void}
   */
  _initModels3dToggle() {
    if (!this._models3dBtn) return;
    this._publishModels3d();
    this._syncModels3dModeRow();
  }

  _setModels3dEnabled(enabled) {
    this._models3dEnabled = !!enabled;
    this._setModels3dParams({ models3d: this._models3dEnabled });
    this._publishModels3d();
  }

  _setModels3dMode(mode) {
    const normalized = mode === 'all' ? 'all' : 'proximity';
    this._models3dMode = normalized;
    this._setModels3dParams({ models3dMode: normalized });
    this._publishModels3d();
  }
}
