import { createTerrainHeights } from '../services/terrainHeights.js';
import { applicationServices } from '../services/application.js';
const terrainHeights = createTerrainHeights({
  source: applicationServices.terrain,
});
export const {
  cacheRevision,
  cachedEllipsoidalGround,
  cachedRealEllipsoidalGround,
  cachedRealEllipsoidalGroundAtCell,
  cellKeyAt,
  realEllipsoidalGroundByKey,
  cachedRealOrthometricGround,
  resolveEllipsoidalGround,
  takeCacheChanges,
  importCacheChanges,
  pinKey,
  unpinKey,
} = terrainHeights;
