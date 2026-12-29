/**
 * Low navigation accuracy reported by ADS-B aircraft, binned into H3 cells.
 *
 * Re-exports the pure GNSS model (`./model.js`) and binds the H3 cell
 * helpers directly to `h3-js`. Callers that want to defer loading `h3-js`
 * import `./model.js` and pass a loaded H3 module to `createGnssH3Records`.
 */
import { cellToBoundary, cellToLatLng, latLngToCell } from 'h3-js';
import { createGnssH3Records } from './model.js';

export * from './model.js';

export const { gnssCellKey, accumulateGnssObservations, binGnssCells } =
  createGnssH3Records({
    cellToBoundary,
    cellToLatLng,
    latLngToCell,
  });
