/**
 * Local-only layers are registered like any other but never enter share
 * links or stored layer state: what they hold belongs to this machine (a
 * receiver) or this session (voice search results).
 */
export const LOCAL_ONLY_LAYER_METADATA = Object.freeze([
  Object.freeze({ id: 'local-adsb', disposition: 'local-only' }),
  Object.freeze({ id: 'osm-places', disposition: 'local-only' }),
]);
