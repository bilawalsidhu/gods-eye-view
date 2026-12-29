import { createTerrainHeights } from '../services/terrainHeights.js';
import { createGroundFloor } from '../services/groundFloor.js';
import { createMeshFloorSampler } from '../services/meshFloorSampler.js';
import { createGroundSnap } from '../services/groundSnap.js';
import { createFireAnchors } from '../layers/firms/anchors.js';

/**
 * Own the DEM, coarse floors and mesh samples used by one application.
 * Optional `createTerrainHeights` and `createGroundFloor` factories allow a
 * host to supply alternative terrain-cache or ground-floor implementations
 * with the same interface.
 */
export function createSurfaceServices({
  terrainSource,
  signal,
  eventTarget = globalThis.window,
  createTerrainHeights: terrainHeightsFactory = createTerrainHeights,
  createGroundFloor: groundFloorFactory = createGroundFloor,
}) {
  const terrain = terrainHeightsFactory({ source: terrainSource, signal });
  const groundFloor = groundFloorFactory({ terrain, signal });
  const meshFloor = createMeshFloorSampler({
    groundFloor,
    signal,
    eventTarget,
  });
  return Object.freeze({
    terrain,
    groundFloor,
    meshFloor,
    groundSnap: Object.freeze({
      createGroundSnap: () => createGroundSnap({ groundFloor }),
    }),
    anchors: createFireAnchors(groundFloor),
    controlServices: Object.freeze({
      cachedGroundFloor: groundFloor.cachedGroundFloor,
      cachedMeshFloor: groundFloor.cachedMeshFloor,
      GROUND_FLOOR_LIFT_M: groundFloor.GROUND_FLOOR_LIFT_M,
      meshFloorPreferred: groundFloor.meshFloorPreferred,
      warmGroundFloor: groundFloor.warmGroundFloor,
      resolveGroundFloorCells: groundFloor.resolveGroundFloorCells,
      sampleMeshFloorCells: meshFloor.sampleMeshFloorCells,
    }),
  });
}
