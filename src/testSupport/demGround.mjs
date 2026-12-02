import { createGroundFloor } from '../services/groundFloor.js';

/** A DEM-only ground service whose terrain counts reads; `warm(cell)` picks the `lat,lon` cells that answer. */
export function demGround(warm = () => true) {
  const terrain = {
    reads: 0,
    cachedRealEllipsoidalGround(lat, lon) {
      terrain.reads++;
      const cell = `${lat},${lon}`;
      if (!warm(cell)) return null;
      let hash = 0;
      for (const character of cell)
        hash = (Math.imul(hash, 31) + character.charCodeAt(0)) | 0;
      return (hash % 4000) / 10;
    },
    resolveEllipsoidalGround: async () => {},
  };
  const ground = createGroundFloor({ terrain });
  ground.setMeshFloorPreferred(false);
  return { ground, terrain };
}
