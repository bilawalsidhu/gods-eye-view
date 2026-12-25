/**
 * A ground floor (the application's `groundFloor` shape: `cachedGroundFloor`,
 * `resolveGroundFloorCells`) for tests of pins standing on it. Its cells are
 * warm once `warm` holds; its floor at a place is 1,000 m plus the latitude,
 * so each pin's height says where it was read. `resolveGroundFloorCells`
 * records the points asked for in `resolves` and waits for `release()`, then
 * warms them, unless made to fail (`fails`: the terrain service down).
 * @param {{warm?: boolean, fails?: boolean}} [options]
 */
export function fakeGroundFloor({ warm = true, fails = false } = {}) {
  let release = () => {};
  const floor = {
    warm,
    resolves: [],
    heightAt: (lat) => 1_000 + lat,
    cachedGroundFloor: (lat) => (floor.warm ? floor.heightAt(lat) : null),
    resolveGroundFloorCells: (points) => {
      floor.resolves.push(points);
      return new Promise((resolve) => {
        release = () => {
          if (!fails) floor.warm = true;
          resolve();
        };
      });
    },
    release: () => release(),
  };
  return floor;
}

/** Let promise chains run: a floor read's answer and the redraw after it. */
export async function settleFloors() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}
