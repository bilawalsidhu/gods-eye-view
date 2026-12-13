/**
 * TOOLS ▸ Directions as a switch like Draw, with its settings in a card at
 * the top of Context ▸ Inspect. The layer's own row leaves the TOOLS list;
 * the card is presented from the layer's snapshot on every change it reports,
 * and its buttons come back here as the layer's params.
 */
import { onLocaleChange } from '../i18n/index.js';
import { directionsCardView } from '../ui/directionsCard.js';

const DIRECTIONS_ID = 'directions';

/**
 * @param {{
 *   dataManager: {layers: Map<string, {module: object}>, setEnabled: Function},
 *   presentation: ?{setRowHidden?: Function},
 *   publish: (view: ?object) => void,
 *   connect: (actions: object) => () => void,
 * }} deps
 * @returns {?{destroy: () => void}} null without a Directions layer.
 */
export function installDirectionsTool({
  dataManager,
  presentation,
  publish,
  connect,
}) {
  const layer = dataManager.layers.get(DIRECTIONS_ID)?.module;
  if (typeof layer?.subscribe !== 'function') return null;
  const present = () => publish(directionsCardView(layer.getSnapshot()));
  const stop = layer.subscribe(present);
  const stopLocale = onLocaleChange(present);
  presentation?.setRowHidden?.(DIRECTIONS_ID, true);
  const disconnect = connect({
    async toggleDirections() {
      const on = !layer.getSnapshot().enabled;
      await dataManager.setEnabled(DIRECTIONS_ID, on, { origin: 'user' });
      // The card opens on "click the globe" for the start, as the mockup
      // agreed; a start already placed waits for nothing.
      const now = layer.getSnapshot();
      if (on && now.enabled && !now.a && !now.armed)
        layer.setParams({ arm: 'a' });
    },
    setDirectionsParams: (params) => layer.setParams(params),
  });
  present();
  return {
    destroy() {
      stop();
      stopLocale();
      disconnect();
      publish(undefined);
      presentation?.setRowHidden?.(DIRECTIONS_ID, false);
    },
  };
}
