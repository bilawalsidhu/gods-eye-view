/**
 * @module render/cesium/flooredItems
 * @description Clamped points and icons given a `floor` (the application's
 * ground floor under them, `Placed.floor` in `contract/draw.d.ts`): drawn
 * at that floor while the eye is far from them, clamped as their `height`
 * says once it is near.
 *
 * A clamped item is kept on the ground by Cesium reading the scene under it
 * (`Scene#getHeight`) when it is placed, and again each time a tile loads
 * there (`Scene#updateHeight`); over 3D tiles each read copies tile geometry
 * back from the GPU and waits for it. Seen from afar the floor is within a
 * few pixels of the drawn surface and reads nothing; up close it can be off
 * the surface by tens of metres, so there the item clamps.
 *
 * Near and far are told by each item's distance from the eye, with a band
 * between so an item does not switch back and forth at one distance: an
 * item comes near within `FLOOR_NEAR_M` of the eye and goes far again past
 * `FLOOR_FAR_M`. Distances are looked at in the frames the eye has moved,
 * and when an item is written. A hidden item (`show: false`) stays on its
 * floor, reading nothing.
 *
 * Every floored item reaches its set as an unclamped item (`absolute`) at
 * the height chosen here: at its floor while far, and while near where
 * Cesium's clamp would put it, by the same reads (one when it comes near or
 * is placed near, then one each time a tile loads under it). So a switch
 * only moves the item where it is drawn, on the primitive that draws it,
 * shown throughout: no frame lacks it. Coming near reads once for each item
 * that does; going far reads nothing. Where a read finds no ground the item
 * stays at its floor.
 */
import * as Cesium from 'cesium';
import { surfaceHeight } from './internals.js';

/** Metres from the eye within which a floored item clamps. */
export const FLOOR_NEAR_M = 2_000;
/** Metres from the eye past which a clamped one stands on its floor again. */
export const FLOOR_FAR_M = 2_500;

const NEAR_SQUARED = FLOOR_NEAR_M * FLOOR_NEAR_M;
const FAR_SQUARED = FLOOR_FAR_M * FLOOR_FAR_M;

/** Whether an item stands on its floor while the eye is far. */
const floored = (item) =>
  (item?.height === 'clampGround' || item?.height === 'relativeGround') &&
  Number.isFinite(item.floor) &&
  item.pos != null;

const positionScratch = new Cesium.Cartesian3();
const cartographicScratch = new Cesium.Cartographic();

/** Where an item stands: its longitude, latitude and own height; or null. */
function placeOf(pos) {
  if (!('x' in pos))
    return Number.isFinite(pos.lon) && Number.isFinite(pos.lat)
      ? { lon: pos.lon, lat: pos.lat, height: pos.height ?? 0 }
      : null;
  const cartographic = Cesium.Cartographic.fromCartesian(
    Cesium.Cartesian3.fromElements(pos.x, pos.y, pos.z, positionScratch),
    Cesium.Ellipsoid.WGS84,
    cartographicScratch,
  );
  if (!cartographic) return null;
  return {
    lon: Cesium.Math.toDegrees(cartographic.longitude),
    lat: Cesium.Math.toDegrees(cartographic.latitude),
    height: cartographic.height,
  };
}

/**
 * The floored items of a draw port's point and icon sets, over `scene`.
 * `wrap` takes a set's handle and hands its floored items on unclamped;
 * `beforeRender` runs each frame before it draws: it tells which items are
 * near and moves those that changed.
 * @param {{scene: object}} options
 */
export function createFlooredItems({ scene }) {
  /** The sets holding floored items. */
  const live = new Set();
  /** Where the eye was when distances were last looked at. */
  const lookedFrom = new Cesium.Cartesian3(NaN, NaN, NaN);

  const eyeOf = () => {
    const eye = scene?.camera?.positionWC;
    return eye &&
      Number.isFinite(eye.x) &&
      Number.isFinite(eye.y) &&
      Number.isFinite(eye.z)
      ? eye
      : null;
  };

  /** Whether an entry is near the eye, from where it was. */
  function nearOf(entry, eye) {
    // A hidden item is not drawn: it reads nothing.
    if (entry.item.show === false) return false;
    if (!eye) return entry.near;
    const squared = Cesium.Cartesian3.distanceSquared(eye, entry.at);
    return entry.near ? !(squared > FAR_SQUARED) : squared < NEAR_SQUARED;
  }

  /**
   * A set's handle, its floored items handed on unclamped at the height
   * chosen for them. `referenceOf(height)` is Cesium's height reference for
   * an item's `height`, by what the set clamps to now. Returns the items as
   * they were given (`given`, by id: what rows made from columns start
   * from), `columns(columns)`, told of icon columns written on the GPU, and
   * `drop()`, for a write that moves the items past the handle (icons moved
   * on the GPU).
   * @param {object} handle The set's handle (changed in place).
   * @param {(height: string) => number} referenceOf
   * @returns {{given: Map<string, object>, drop: () => void}}
   */
  function wrap(handle, referenceOf) {
    const inner = {
      set: handle.set,
      upsert: handle.upsert,
      remove: handle.remove,
      clear: handle.clear,
      setOptions: handle.setOptions,
      dispose: handle.dispose,
    };
    /** Each floored item by id. */
    let entries = new Map();
    /** Every item as it was given, by id. */
    const given = new Map();
    /** Entries to write again before the next frame draws. */
    const moved = new Set();

    /** The item as it is handed on: unclamped, at the height chosen. */
    function drawn(entry) {
      const { floor, ...item } = entry.item;
      const base =
        entry.near && Number.isFinite(entry.ground)
          ? entry.ground
          : entry.floor;
      item.pos = {
        lon: entry.lon,
        lat: entry.lat,
        height: base + (entry.relative ? entry.above : 0),
      };
      item.height = 'absolute';
      return item;
    }

    /** Clamp an entry as Cesium clamps a billboard: read now, and follow. */
    function follow(entry) {
      if (entry.remove) return;
      const cartographic = Cesium.Cartographic.fromDegrees(
        entry.lon,
        entry.lat,
        entry.floor,
        entry.cartographic ?? undefined,
      );
      entry.cartographic = cartographic;
      const ground = surfaceHeight(scene, cartographic, entry.reference);
      entry.ground = Number.isFinite(ground) ? ground : undefined;
      let remove = null;
      const stop = () => remove?.();
      entry.remove = stop;
      if (typeof scene.updateHeight === 'function')
        remove = scene.updateHeight(
          cartographic,
          (clamped) => {
            if (entry.remove !== stop) return;
            if (!Number.isFinite(clamped?.height)) return;
            entry.ground = clamped.height;
            moved.add(entry);
            scene.requestRender?.();
          },
          entry.reference,
        );
    }

    /** No longer clamped (far), and nothing left to write for it. */
    function unfollow(entry) {
      const stop = entry.remove;
      entry.remove = null;
      entry.near = false;
      entry.ground = undefined;
      moved.delete(entry);
      stop?.();
    }

    /**
     * A floored item's entry: `was` (the entry its id had) if it stands
     * where that stood, else a new one, `was` let go.
     */
    function entryOf(item, was) {
      const at = placeOf(item.pos);
      if (!at) {
        if (was) unfollow(was);
        return null;
      }
      const relative = item.height === 'relativeGround';
      const reference = referenceOf(item.height);
      if (
        was &&
        was.lon === at.lon &&
        was.lat === at.lat &&
        was.floor === item.floor &&
        was.relative === relative &&
        was.reference === reference
      ) {
        was.item = item;
        if (relative && was.above !== at.height) {
          was.above = at.height;
          Cesium.Cartesian3.fromDegrees(
            at.lon,
            at.lat,
            item.floor + at.height,
            undefined,
            was.at,
          );
        }
        // Raised or lowered across the band, shown or hidden: it switches
        // now.
        const near = nearOf(was, eyeOf());
        if (near !== was.near) {
          was.near = near;
          if (near) follow(was);
          else unfollow(was);
        }
        return was;
      }
      if (was) unfollow(was);
      const entry = {
        item,
        lon: at.lon,
        lat: at.lat,
        above: at.height,
        floor: item.floor,
        relative,
        reference,
        // Where it stands while far: its distance from the eye is told from
        // there.
        at: Cesium.Cartesian3.fromDegrees(
          at.lon,
          at.lat,
          item.floor + (relative ? at.height : 0),
        ),
        near: false,
        cartographic: null,
        ground: undefined,
        remove: null,
      };
      entry.near = nearOf(entry, eyeOf());
      if (entry.near) follow(entry);
      return entry;
    }

    function track() {
      if (entries.size) live.add(api);
      else live.delete(api);
    }

    const api = {
      /**
       * A frame: with `eye` (it has moved), each item that came near
       * clamps and each that went far stands on its floor again; those, and
       * those a follow moved, are written where they are.
       */
      frame(eye) {
        if (eye)
          for (const entry of entries.values()) {
            const near = nearOf(entry, eye);
            if (near === entry.near) continue;
            entry.near = near;
            if (near) follow(entry);
            else unfollow(entry);
            moved.add(entry);
          }
        if (!moved.size) return;
        const list = [];
        for (const entry of moved) list.push(drawn(entry));
        moved.clear();
        inner.upsert(list);
      },
      drop() {
        for (const entry of entries.values()) unfollow(entry);
        entries = new Map();
        moved.clear();
        given.clear();
        track();
      },
      /**
       * Icon columns written on the GPU: the rows they keep take what the
       * columns give them. One given a position, or left out, is floored
       * no more; the rest keep their floors.
       */
      columns(columns) {
        const ids = new Set(columns.ids.map(String));
        for (const [id, entry] of entries)
          if (!ids.has(id) || columns.positions) {
            unfollow(entry);
            entries.delete(id);
          }
        for (const id of given.keys()) if (!ids.has(id)) given.delete(id);
        track();
      },
    };

    /**
     * Run a write; if the set refuses it (throws), the entries, their
     * follows and the items given are put back as they were.
     */
    function transact(run) {
      const before = new Map(entries);
      const was = new Map();
      for (const entry of before.values())
        was.set(entry, {
          near: entry.near,
          item: entry.item,
          above: entry.above,
        });
      const givenBefore = new Map(given);
      try {
        return run();
      } catch (error) {
        for (const entry of entries.values())
          if (!was.has(entry)) unfollow(entry);
        for (const [entry, state] of was) {
          entry.item = state.item;
          if (entry.above !== state.above) {
            entry.above = state.above;
            Cesium.Cartesian3.fromDegrees(
              entry.lon,
              entry.lat,
              entry.floor + (entry.relative ? entry.above : 0),
              undefined,
              entry.at,
            );
          }
          if (state.near && !entry.remove) {
            entry.near = true;
            follow(entry);
          } else if (!state.near && entry.remove) unfollow(entry);
          moved.delete(entry);
        }
        entries = before;
        given.clear();
        for (const [id, item] of givenBefore) given.set(id, item);
        track();
        throw error;
      }
    }

    /**
     * An item written: its entry in `into` (the one its id had there, else
     * in `from`), or none; the item handed on.
     */
    function write(item, into, from) {
      given.set(item.id, item);
      const was = into.get(item.id) ?? from.get(item.id);
      const entry = floored(item) ? entryOf(item, was) : null;
      if (!entry) {
        if (was) unfollow(was);
        into.delete(item.id);
        return item;
      }
      into.set(item.id, entry);
      moved.delete(entry);
      return drawn(entry);
    }

    handle.set = (list) =>
      transact(() => {
        const next = new Map();
        given.clear();
        // One sent twice: the last is drawn, the first let go (`write`).
        const out = list.map((item) => write(item, next, entries));
        for (const [id, entry] of entries)
          if (next.get(id) !== entry) unfollow(entry);
        entries = next;
        track();
        return inner.set(out);
      });
    handle.upsert = (list, options) =>
      transact(() => {
        const out = list.map((item) => write(item, entries, entries));
        track();
        return inner.upsert(out, options);
      });
    handle.remove = (ids) => {
      for (const id of ids) {
        given.delete(id);
        const was = entries.get(id);
        if (!was) continue;
        unfollow(was);
        entries.delete(id);
      }
      track();
      return inner.remove(ids);
    };
    handle.clear = () => {
      api.drop();
      return inner.clear();
    };
    handle.setOptions = (options) => {
      const result = inner.setOptions(options);
      // What the items clamp to: each near one follows the ground it now
      // clamps to.
      if (options && Object.hasOwn(options, 'clampTo'))
        for (const entry of entries.values()) {
          const reference = referenceOf(entry.item.height);
          if (reference === entry.reference) continue;
          const near = entry.near;
          unfollow(entry);
          entry.reference = reference;
          if (near) {
            entry.near = true;
            follow(entry);
            moved.add(entry);
          }
        }
      return result;
    };
    handle.dispose = () => {
      api.drop();
      return inner.dispose();
    };
    return { given, drop: api.drop, columns: api.columns };
  }

  return {
    wrap,
    /** Each frame, before it draws. */
    beforeRender() {
      if (!live.size) return;
      const eye = eyeOf();
      const looked =
        eye && !Cesium.Cartesian3.equals(eye, lookedFrom)
          ? Cesium.Cartesian3.clone(eye, lookedFrom)
          : null;
      for (const set of live) set.frame(looked);
    },
    /** Every follow stops. */
    dispose() {
      for (const set of [...live]) set.drop();
    },
  };
}
