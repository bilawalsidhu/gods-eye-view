/**
 * A position rewritten from item to item as a read goes. `point` names the
 * item it is at. It has no `x`, `y`, `z`: a distance measure that finds them
 * takes them for the position's unit vector (`footprintGroundDistance`).
 */
class LightPoint {
  constructor() {
    this.lat = 0;
    this.lon = 0;
    this.point = null;
  }
}

/**
 * A layer's `getNearbyRecords` over records it already holds: a snapshot of
 * where each item is, read without building its record. Nearby measures all
 * of them whenever the open item moves and lists a few, so only those few
 * have their record built (`source.recordForPoint`).
 *
 * Every step of `points` gives the same object, `source.reused`, moved to the
 * next item: a reader copies the ones it keeps, and finishes one read before
 * it starts another. A read stops after `maxCount` items, as
 * `getAnalystRecords` does.
 * @param {object} reader
 * @param {() => Iterable<unknown>} reader.ids What names each item, in the
 *   order the layer lists them; empty while it lists none.
 * @param {(id: unknown, point: LightPoint) => boolean} reader.place Write
 *   an item's `lat` and `lon`; false leaves it out.
 * @param {(id: unknown) => object} reader.record An item's whole record, as
 *   the layer's `getAnalystRecords` gives it.
 * @returns {(maxCount?: number) => {source: {reused: LightPoint,
 *   recordForPoint: (point: LightPoint) => object},
 *   points: Iterable<LightPoint>}}
 */
export function createLightPoints({ ids, place, record }) {
  const reused = new LightPoint();
  const step = { done: false, value: reused };
  const end = { done: true, value: undefined };
  let walk = null;
  let limit = Infinity;
  let left = 0;
  const steps = {
    next() {
      if (left <= 0) return end;
      for (let at = walk.next(); !at.done; at = walk.next()) {
        if (!place(at.value, reused)) continue;
        reused.point = at.value;
        left--;
        return step;
      }
      return end;
    },
  };
  const snapshot = {
    source: { reused, recordForPoint: (point) => record(point.point) },
    points: {
      [Symbol.iterator]() {
        walk = ids()[Symbol.iterator]();
        left = limit;
        return steps;
      },
    },
  };
  return (maxCount = Infinity) => {
    limit = maxCount;
    return snapshot;
  };
}
