/**
 * @module render/cesium/drawPoints
 * @description The Cesium draw port's `points` sets: an unclamped point is
 * a point primitive on the set's collection, a clamped one a dot billboard
 * (point primitives cannot follow the ground). Upserts change the points
 * in place where they can (`patchPoints`); otherwise the set is rebuilt
 * (`buildPoints`). What the set shares with the rest of the draw port
 * (picking, placing, set alpha, hosts and dots) is passed in.
 */
import * as Cesium from 'cesium';
import { toCartesian } from './common.js';
import { shadowAmount, shadowPoints } from './earthShadow.js';

/** What `patchPoints` did: points added too, or only changed in place. */
export const POINTS_ADDED = 'added';
const POINTS_KEPT = 'kept';

/**
 * The point-set drawing of a Cesium draw port, over the port's own helpers.
 */
export function createPointSets({
  scene,
  toColor,
  heightReferenceOf,
  pointBlendOf,
  displayable,
  displayConditionOf,
  nearFarOf,
  plainCopy,
  pickId,
  place,
  shownNow,
  setAlphaOf,
  applySetAlpha,
  replaceHost,
  addDot,
  dotLook,
  toCartesianInto,
}) {
  /** A set's empty point collection. */
  function makePoints(record) {
    const points = new Cesium.PointPrimitiveCollection({
      blendOption: pointBlendOf(record.spec.blend),
    });
    return record.spec.earthShadow
      ? shadowPoints(points, () => shadowAmount(scene))
      : points;
  }

  function buildPoints(record) {
    let points = null;
    let dots = null;
    for (const item of record.items.values()) {
      const position = toCartesian(item.pos);
      const heightReference = heightReferenceOf(
        item.height,
        record.spec.clampTo,
      );
      if (heightReference === Cesium.HeightReference.NONE) {
        points ??= makePoints(record);
        addPoint(record, points, item, position);
        continue;
      }
      // Point primitives cannot follow the ground.
      dots ??= new Cesium.BillboardCollection({ scene });
      // An empty range shows it nowhere.
      const show = item.show !== false && displayable(item.displayRange);
      const primitive = addDot(dots, item, {
        position,
        heightReference,
        show,
        distanceDisplayCondition: displayConditionOf(item.displayRange),
        id: pickId(record, item),
      });
      record.patchable ??= new Map();
      record.patchable.set(item.id, {
        primitive,
        placed: place(record, primitive, position, show),
        at: placeOf(item),
        dot: dotLook(item).key,
        heightReference,
      });
    }
    // With no clamped dots, its points are drawn by one collection that
    // takes points added later where it is.
    if (!dots) points ??= makePoints(record);
    record.patchable ??= new Map();
    record.pointHost = dots ? null : points;
    let host = points ?? dots;
    if (points && dots) {
      host = new Cesium.PrimitiveCollection();
      host.add(points);
      host.add(dots);
    }
    replaceHost(record, host);
    if (setAlphaOf(record) < 1) applySetAlpha(record);
  }

  /** Draw an unclamped point item on `points`, the set's collection. */
  function addPoint(record, points, item, position) {
    const primitive = points.add({
      position,
      ...pointLook(item, setAlphaOf(record)),
      id: pickId(record, item),
    });
    const placed = place(record, primitive, position, true);
    syncPointShown(record, placed, item);
    record.patchable ??= new Map();
    record.patchable.set(item.id, {
      primitive,
      placed,
      at: placeOf(item),
      look: pointLookOf(item),
    });
  }

  // Cesium packs visibility into a separate vertex attribute. Restoring only
  // the colours after both alphas reached zero can leave that attribute hidden.
  function syncPointShown(record, placed, item) {
    const point = placed.primitive;
    placed.shown =
      item.show !== false &&
      displayable(item.displayRange) &&
      (point.color.alpha !== 0 || point.outlineColor.alpha !== 0);
    point.show = shownNow(record, placed);
  }

  /** How a point primitive draws an unclamped point item. */
  function pointLook(item, setAlpha = 1) {
    return {
      pixelSize: item.pixelSize,
      color: toColor(item.color, setAlpha),
      outlineColor: toColor(item.outlineColor ?? [0, 0, 0, 0], setAlpha),
      outlineWidth: item.outlineWidth ?? 0,
      disableDepthTestDistance: item.disableDepthTest ?? 0,
      scaleByDistance: nearFarOf(item.scaleByDistance),
      translucencyByDistance: nearFarOf(item.fadeByDistance),
      distanceDisplayCondition: displayConditionOf(item.displayRange),
    };
  }

  // An unclamped point's look, by the item's members each primitive member
  // is drawn from: an upsert sets only the members whose values changed,
  // so a set moving every point each frame makes nothing new for the look.
  const LOOK = [
    ['pixelSize', (item) => item.pixelSize],
    ['color', (item, setAlpha) => toColor(item.color, setAlpha)],
    [
      'outlineColor',
      (item, setAlpha) => toColor(item.outlineColor ?? [0, 0, 0, 0], setAlpha),
    ],
    ['outlineWidth', (item) => item.outlineWidth ?? 0],
    ['disableDepthTestDistance', (item) => item.disableDepthTest ?? 0],
    ['scaleByDistance', (item) => nearFarOf(item.scaleByDistance)],
    ['translucencyByDistance', (item) => nearFarOf(item.fadeByDistance)],
    [
      'distanceDisplayCondition',
      (item) => displayConditionOf(item.displayRange),
    ],
  ];
  const LOOK_FROM = [
    'pixelSize',
    'color',
    'outlineColor',
    'outlineWidth',
    'disableDepthTest',
    'scaleByDistance',
    'fadeByDistance',
    'displayRange',
  ];

  /**
   * What a point's look keeps of an item member: a frozen value of plain
   * members (a frozen colour or curve) as it is, since it cannot change and
   * is then told unchanged by identity; anything else as a `plainCopy`.
   */
  function lookCopy(value) {
    if (!value || typeof value !== 'object' || !Object.isFrozen(value))
      return plainCopy(value);
    // Only plain data cannot change: no getters, nothing inherited.
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== Array.prototype)
      return plainCopy(value);
    for (const key of Reflect.ownKeys(value)) {
      const member = Object.getOwnPropertyDescriptor(value, key);
      if (
        !('value' in member) ||
        (member.value !== null && typeof member.value === 'object')
      )
        return plainCopy(value);
    }
    return value;
  }

  /** A copy of the item members a point's look is drawn from. */
  const pointLookOf = (item) => LOOK_FROM.map((key) => lookCopy(item[key]));

  /**
   * Whether `value` holds what `kept` (a `plainCopy` of a colour, curve or
   * range) holds, read without allocating: points moved every frame
   * compare their looks every frame.
   */
  function sameLookValue(kept, value) {
    if (Object.is(kept, value)) return true;
    if (
      !kept ||
      !value ||
      typeof kept !== 'object' ||
      typeof value !== 'object'
    )
      return false;
    if (Array.isArray(kept) !== Array.isArray(value)) return false;
    if (Array.isArray(value)) {
      // Colours, read by index: a `for...in` over an array is far slower.
      if (kept.length !== value.length) return false;
      for (let i = 0; i < value.length; i++)
        if (!Object.is(kept[i], value[i])) return false;
      return true;
    }
    let count = 0;
    for (const key in value) {
      if (value[key] === undefined) continue;
      count += 1;
      if (!Object.is(kept[key], value[key])) return false;
    }
    for (const key in kept) if (kept[key] !== undefined) count -= 1;
    return count === 0;
  }

  /** Set the members of a point's look whose item values changed. */
  function patchLook(was, item, setAlpha = 1) {
    for (let i = 0; i < LOOK.length; i++) {
      const value = item[LOOK_FROM[i]];
      if (sameLookValue(was.look[i], value)) continue;
      was.primitive[LOOK[i][0]] = LOOK[i][1](item, setAlpha);
      was.look[i] = lookCopy(value);
    }
  }

  /**
   * Where an item is, as its values when drawn: a caller may change the
   * position object it passes and send the same one again.
   */
  const placeOf = (item) => {
    const pos = item.pos;
    return [
      pos?.x,
      pos?.y,
      pos?.z,
      pos?.lon,
      pos?.lat,
      pos?.height,
      item.height,
    ];
  };

  /**
   * Whether an item is somewhere else than `at`; if so, `at` takes it. Read
   * member by member, by name: points moved every frame are compared every
   * frame.
   */
  function movedFrom(at, item) {
    const pos = item.pos;
    const x = pos?.x;
    const y = pos?.y;
    const z = pos?.z;
    const lon = pos?.lon;
    const lat = pos?.lat;
    const height = pos?.height;
    if (
      Object.is(x, at[0]) &&
      Object.is(y, at[1]) &&
      Object.is(z, at[2]) &&
      Object.is(lon, at[3]) &&
      Object.is(lat, at[4]) &&
      Object.is(height, at[5]) &&
      Object.is(item.height, at[6])
    )
      return false;
    at[0] = x;
    at[1] = y;
    at[2] = z;
    at[3] = lon;
    at[4] = lat;
    at[5] = height;
    at[6] = item.height;
    return true;
  }

  /**
   * Upsert points in place, without a rebuild, when every item is one the
   * set draws now, in the same LOD group, and stays drawn the same way: an
   * unclamped point stays unclamped (then how it looks changes on the point
   * it has, member by member), a clamped dot clamps the same way and keeps
   * its look (the dot image it is drawn with). Where it is, its `meta`, its
   * display range and whether it shows change in place; a dot moved follows
   * the ground where it now is. A new unclamped item joins a set drawn by
   * one point collection where it is. `POINTS_ADDED` when items were
   * added, `POINTS_KEPT` when all were changed in place; false, changing
   * nothing, otherwise.
   */
  function patchPoints(record, list) {
    const patchable = record.patchable;
    if (record.kind !== 'points' || !patchable) return false;
    // New ids, to tell one sent twice (a rebuild keeps the last).
    let added = null;
    for (const item of list) {
      const was = patchable.get(item.id);
      const heightReference = heightReferenceOf(
        item.height,
        record.spec.clampTo,
      );
      if (!was) {
        // Only an unclamped point joins, on the set's one collection.
        if (
          !record.pointHost ||
          record.host !== record.pointHost ||
          record.pointHost.isDestroyed?.() ||
          heightReference !== Cesium.HeightReference.NONE ||
          added?.has(item.id)
        )
          return false;
        (added ??= new Set()).add(item.id);
        continue;
      }
      if (was.dot === undefined) {
        if (heightReference !== Cesium.HeightReference.NONE) return false;
      } else if (
        heightReference !== was.heightReference ||
        dotLook(item).key !== was.dot
      )
        return false;
    }
    for (const item of list) {
      const was = patchable.get(item.id);
      if (!was) {
        const position = toCartesian(item.pos);
        addPoint(record, record.pointHost, item, position);
        continue;
      }
      if (movedFrom(was.at, item)) {
        // The cull's own copy of where it is; the primitive copies it.
        toCartesianInto(item.pos, was.placed.position);
        was.primitive.position = was.placed.position;
      }
      if (was.dot === undefined) {
        patchLook(was, item, setAlphaOf(record));
        syncPointShown(record, was.placed, item);
      } else {
        was.primitive.distanceDisplayCondition = displayConditionOf(
          item.displayRange,
        );
        was.primitive.disableDepthTestDistance = item.disableDepthTest ?? 0;
        was.placed.shown =
          item.show !== false && displayable(item.displayRange);
        was.primitive.show = shownNow(record, was.placed);
      }
      was.primitive.id.meta = item.meta;
    }
    return added ? POINTS_ADDED : POINTS_KEPT;
  }

  /**
   * Remove points from a set drawn by one point collection where they are,
   * as the items that stay keep drawing. False, changing nothing, for a set
   * drawn otherwise.
   */
  function removePoints(record, ids) {
    if (
      record.kind !== 'points' ||
      !record.pointHost ||
      record.host !== record.pointHost ||
      record.pointHost.isDestroyed?.()
    )
      return false;
    const gone = new Set();
    for (const id of ids) {
      const was = record.patchable.get(id);
      if (!was) continue;
      record.patchable.delete(id);
      record.pointHost.remove(was.primitive);
      gone.add(was.primitive);
    }
    if (gone.size) {
      record.pickIds = record.pickIds.filter((pick) =>
        record.patchable.has(pick.id),
      );
      record.placed = record.placed.filter(
        (placed) => !gone.has(placed.primitive),
      );
    }
    return true;
  }

  /** Draw a points set's points at the set's alpha, `setAlpha`. */
  function setPointsAlpha(record, setAlpha) {
    for (const [id, entry] of record.patchable) {
      const item = record.items.get(id);
      if (!item) continue;
      if (entry.dot === undefined) {
        entry.primitive.color = toColor(item.color, setAlpha);
        entry.primitive.outlineColor = toColor(
          item.outlineColor ?? [0, 0, 0, 0],
          setAlpha,
        );
        syncPointShown(record, entry.placed, item);
      } else {
        entry.primitive.color = Cesium.Color.WHITE.withAlpha(setAlpha);
      }
    }
  }

  return {
    buildPoints,
    syncPointShown,
    patchPoints,
    removePoints,
    setPointsAlpha,
  };
}
