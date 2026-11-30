/**
 * @module trailFloorPolicy
 * @description How much floor work a poll does for a tracked aircraft's
 * trail history (see `trailFloor`).
 */

/** @constant {number} Most floor cells of the tracked history a poll offers
 *  the rendered-mesh sampler, and most cold ones it asks the DEM for, newest
 *  first: one sampler call's budget. */

export const TRAIL_FLOOR_MAX_CELLS = 40;

/** @constant {number} Mesh probes a poll keeps for the tracked history, ahead
 *  of the contacts, while it has cells to offer. */

export const TRAIL_FLOOR_PROBE_SHARE = 8;

/** @constant {number} Polls a tracked-history cell waits after a probe that
 *  kept no reading before it is offered again. */

export const TRAIL_FLOOR_RETRY_POLLS = 4;

/** @constant {number} Probes the mesh gate may refuse in a tracked-history
 *  cell before the history stops offering that cell while the flight stays
 *  selected. */

export const TRAIL_FLOOR_MAX_REFUSALS = 3;
