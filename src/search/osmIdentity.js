/** The OpenStreetMap element a place search answer is. */
const OSM_TYPES = Object.freeze({ N: 'node', W: 'way', R: 'relation' });

/**
 * The OpenStreetMap element a result IS, as `{type, id}`, or null.
 *
 * Accepts Photon's one-letter `osm_type` ("R") and the spelled-out form
 * ("relation") a forwarding geocoder may send.
 * @param {*} type - OSM element type.
 * @param {*} id - OSM element id.
 * @returns {?{type:'node'|'way'|'relation', id:number}}
 */
export function osmIdentity(type, id) {
  const name =
    OSM_TYPES[type] || (Object.values(OSM_TYPES).includes(type) ? type : null);
  const number = Number(id);
  if (!name || !Number.isSafeInteger(number) || number <= 0) return null;
  return { type: name, id: number };
}
