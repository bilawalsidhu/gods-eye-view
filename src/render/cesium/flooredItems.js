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
 * An item's distance changes by no more than the eye moves, so each item
 * is looked at again only once the eye has moved, summed over its frames,
 * as far as it stood from crossing into the other side of the band; a
 * frame in which no item can cross, writing and blending nothing, does
 * nothing. A frame, and a write of items none of which is floored nor was,
 * allocates nothing.
 *
 * Every floored item reaches its set as an unclamped item (`absolute`) at
 * the height chosen here: at its floor while far, and while near where
 * Cesium's clamp would put it, by the same reads (one when it comes near or
 * is placed near, then one each time a tile loads under it). So a switch
 * only moves the item where it is drawn, on the primitive that draws it,
 * shown throughout: no frame lacks it. Coming near reads once for each item
 * that does; going far reads nothing. Where a read finds no ground the item
 * stays at its floor.
 *
 * A switch is not a step: an item drawn already moves from where it is
 * drawn to its new height over `FLOOR_BLEND_MS` (eased), written each frame
 * on its primitive, then stands where the clamp (or its floor) puts it, so
 * the hand-over moves it no further. The blend reads nothing per frame and
 * allocates nothing; frames are asked for while one runs. `flooredHeight(id)`
 * on the set answers the height an item is drawn at now, blend included,
 * for labels that follow it. The follows are Cesium's own (`Scene#updateHeight`),
 * with what that does: as for its clamped billboards, a scene holding two
 * 3D tilesets of one id keeps only the last's removal of a follow.
 */
import * as Cesium from 'cesium';
import { uncaught } from './common.js';
import { surfaceHeight } from './internals.js';

/** Metres from the eye within which a floored item clamps. */
export const FLOOR_NEAR_M = 2_000;
/** Metres from the eye past which a clamped one stands on its floor again. */
export const FLOOR_FAR_M = 2_500;

/** How long a switch between floor and clamp moves an item, ms. */
export const FLOOR_BLEND_MS = 400;

const NEAR_SQUARED = FLOOR_NEAR_M * FLOOR_NEAR_M;
const FAR_SQUARED = FLOOR_FAR_M * FLOOR_FAR_M;
/**
 * Metres taken off how far an item stands from crossing the band, for the
 * rounding of distances told from squares: it is looked at a little early,
 * never late.
 */
const DUE_SLACK_M = 0.01;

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
 * @param {{scene: object, report?: (error: unknown) => void, now?: () => number, requestRender?: () => void, blendMs?: number}} options
 *   `report` hears a ground read that threw (the item stays on its floor);
 *   `now` is the clock blends run on, ms; `blendMs` how long one runs.
 */
export function createFlooredItems({
  scene,
  report = uncaught,
  now = () => performance.now(),
  requestRender = () => scene.requestRender?.(),
  blendMs = FLOOR_BLEND_MS,
}) {
  /** The sets holding floored items. */
  const live = new Set();
  /**
   * The sets with entries to write again, each once (its `queued`), and how
   * many; and the list a frame takes them from, swapped with it. Kept
   * arrays whose places are written over, never emptied (`length = 0`
   * would let their storage go): a frame allocates
   * nothing for them.
   */
  let pending = [];
  let pendingCount = 0;
  let running = [];
  /** A set to write again next frame. */
  function queueSet(set) {
    if (set.queued) return;
    set.queued = true;
    pending[pendingCount++] = set;
  }
  /** Take the sets queued, for this frame: those it queues go to the next. */
  function takeQueued() {
    const taken = pending;
    const count = pendingCount;
    pending = running;
    pendingCount = 0;
    running = taken;
    for (let i = 0; i < count; i++) taken[i].queued = false;
    return count;
  }
  /** Ground read errors thrown since the last frame, to report. */
  const failed = [];
  /** The messages of read errors reported (each once), at most `REPORTED_MAX`. */
  const reported = new Set();
  const REPORTED_MAX = 16;
  /**
   * A ground read threw: the item stays on its floor, wanted near, and is
   * tried again in the next frame the eye has moved in, or when written;
   * each error is reported once.
   */
  function readFailed(error) {
    const message = String(error?.message ?? error);
    if (reported.has(message) || reported.size >= REPORTED_MAX) return;
    reported.add(message);
    failed.push(error);
  }
  /**
   * Where the eye was when distances were last looked at, where it stands
   * as an item is written (`eyeNow`), and where a frame finds it: x, y, z.
   */
  const lookedFrom = new Float64Array([NaN, NaN, NaN]);
  const writtenFrom = new Float64Array(3);
  const seenFrom = new Float64Array(3);
  /**
   * How far the eye has moved, metres, summed over the frames it moved in:
   * an entry is looked at again once this reaches its `due`. Numbers kept
   * across frames are kept in typed arrays: a number in a closure's
   * variable is boxed anew each time it changes.
   */
  const travelled = new Float64Array(1);

  /**
   * Where the eye stands, into `out` (x, y, z); false where it is not
   * known. Copied as numbers: a number read off the camera and handed on
   * would be boxed.
   */
  function eyeInto(out) {
    const eye = scene?.camera?.positionWC;
    if (!eye) return false;
    out[0] = eye.x;
    out[1] = eye.y;
    out[2] = eye.z;
    // Finite: x - x is 0 for each, NaN for an infinity or NaN.
    return (
      out[0] - out[0] === 0 && out[1] - out[1] === 0 && out[2] - out[2] === 0
    );
  }

  /** Where the eye stands now (`writtenFrom`), or null. */
  const eyeNow = () => (eyeInto(writtenFrom) ? writtenFrom : null);

  /**
   * Whether an entry is near the eye, from where it was; the entry takes it
   * as its own (its `near`, set by the caller) and is due to be looked at
   * again once the eye could have carried it across the band. `eye` is
   * where distances were looked at this frame (`lookedFrom`), or where the
   * eye stands as an item is written.
   */
  function nearOf(entry, eye) {
    // A hidden item is not drawn: it reads nothing, until it is written.
    if (entry.item.show === false) {
      entry.due = Infinity;
      return false;
    }
    if (!eye) {
      entry.due = -Infinity;
      return entry.near;
    }
    // Worked on numbers: a vector helper's call boxes the number it returns.
    const at = entry.at;
    const dx = eye[0] - at.x;
    const dy = eye[1] - at.y;
    const dz = eye[2] - at.z;
    const squared = dx * dx + dy * dy + dz * dz;
    const near = entry.near ? !(squared > FAR_SQUARED) : squared < NEAR_SQUARED;
    // How far the eye must move before the item can cross: its distance
    // changes by no more than the eye moves. Told from where distances were
    // last looked at, as `travelled` is summed from there.
    const distance = squared ** 0.5;
    let room =
      (near ? FLOOR_FAR_M - distance : distance - FLOOR_NEAR_M) - DUE_SLACK_M;
    if (eye !== lookedFrom) {
      const ox = eye[0] - lookedFrom[0];
      const oy = eye[1] - lookedFrom[1];
      const oz = eye[2] - lookedFrom[2];
      room -= (ox * ox + oy * oy + oz * oz) ** 0.5;
    }
    entry.due = room > 0 ? travelled[0] + room : -Infinity;
    return near;
  }

  /**
   * A set's handle, its floored items handed on unclamped at the height
   * chosen for them. `referenceOf(height)` is Cesium's height reference for
   * an item's `height`, by what the set clamps to now. Returns `itemOf(id)`
   * (a floored item as it was given, for rows made from columns),
   * `holds()` (whether the set holds any floored item), `columns(columns,
   * runs, rowOf)`, told of icon columns written on the GPU (`runs`: the
   * index runs written; `rowOf(id)`: the row the set now holds), and
   * `movedOnGpu(id)`, told of an icon moved on the GPU. A set holding no
   * floored item, written none, costs nothing more per write.
   * @param {object} handle The set's handle (changed in place).
   * @param {(height: string) => number} referenceOf
   * @param {boolean} [tellsHeight] Whether the handle tells `flooredHeight` (`flooredItems`).
   * @returns {{itemOf: (id: string) => object|undefined, holds: () => boolean, columns: Function, movedOnGpu: (id: string) => void}}
   */
  function wrap(handle, referenceOf, tellsHeight = true) {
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
    /**
     * The write under way (`transact`), journaled so a refusal puts back
     * what it changed: its number and whether one runs, the entries it
     * made, those it touched (each as it was before it, on the entry:
     * `save`), and for each id whose entry it changed in `entries`, the
     * entry the id had (flat: id, entry). Kept, so a write journals without
     * allocating.
     */
    let writeNo = 0;
    let writing = false;
    const created = [];
    const touched = [];
    const idsChanged = [];

    /** Keep how an entry stands before the write under way first touches it. */
    function save(entry) {
      if (!writing || entry.savedIn === writeNo) return;
      entry.savedIn = writeNo;
      entry.savedNear = entry.near;
      entry.savedItem = entry.item;
      entry.savedAbove = entry.above;
      entry.savedGround = entry.ground;
      entry.savedQueued = moved.has(entry);
      entry.savedShown = entry.shown;
      entry.savedTold = entry.told;
      entry.savedOut = entry.out;
      entry.savedFrom = entry.from;
      entry.savedSince = entry.since;
      touched.push(entry);
    }
    /** An entry to write again before the next frame draws. */
    const queue = (entry) => {
      moved.add(entry);
      queueSet(api);
    };
    const entriesMoved = (id) => api.movedOnGpu(id);
    /** Entries to write again before the next frame draws. */
    const moved = new Set();

    /** The entries moving between floor and clamp. */
    const blending = new Set();
    /** The items a frame writes, and their entries (kept, so a frame
     *  allocates nothing). */
    const frameList = [];
    const frameEntries = [];
    /** How many a frame writes (kept arrays, written over, shortened in
     *  place to what is written, never emptied). */
    let frameCount = 0;
    /** Whether a frame was asked for to write a refused frame again. */
    let retried = false;
    /**
     * The least `due` of the entries, or less (`[0]`): until the eye's
     * travel reaches it, no entry can have crossed the band. `[1]`: the
     * least met by a frame's walk of the entries; `[2]`: the frame's time;
     * `[3]`: the height `heightInto` tells; `[4]`: the time `heightAt`
     * tells it at.
     */
    const frameNumbers = new Float64Array([-Infinity, Infinity, 0, 0, 0]);
    /** Where a frame looks from (`frame`). */
    let frameEye = null;

    /** `nearOf`, the set's first due kept. */
    function look(entry, eye) {
      const near = nearOf(entry, eye);
      if (entry.due < frameNumbers[0]) frameNumbers[0] = entry.due;
      return near;
    }

    /** Looked at again on the next frame the eye moves in. */
    function dueNow(entry) {
      entry.due = -Infinity;
      frameNumbers[0] = -Infinity;
    }

    /** A frame's walk: an entry looked at if due, the least due kept. */
    function lookIfDue(entry) {
      if (!(travelled[0] < entry.due)) lookAgain(entry, frameEye);
      if (entry.due < frameNumbers[1]) frameNumbers[1] = entry.due;
    }

    /** A frame writes an entry anew (its look or place changed). */
    function writeMoved(entry) {
      frameList[frameCount] = drawn(entry, false);
      frameEntries[frameCount++] = entry;
    }

    /** A frame moves a blending entry on its way. */
    function writeBlending(entry) {
      if (moved.has(entry) || !entry.out) return;
      heightInto(entry, 2);
      entry.out.pos.height = frameNumbers[3];
      frameList[frameCount] = entry.out;
      frameEntries[frameCount++] = entry;
    }

    /** Where the entry stands once settled: its ground near, else its floor. */
    function settledHeight(entry) {
      const base =
        entry.near && Number.isFinite(entry.ground)
          ? entry.ground
          : entry.floor;
      return base + (entry.relative ? entry.above : 0);
    }

    /**
     * Where it is drawn at the time in `frameNumbers[at]`: on its way while
     * blending, else settled (`settledHeight`); into `frameNumbers[3]`, as
     * a number handed through a call is boxed.
     */
    function heightInto(entry, at) {
      const t = frameNumbers[at];
      const to =
        (entry.near && Number.isFinite(entry.ground)
          ? entry.ground
          : entry.floor) + (entry.relative ? entry.above : 0);
      if (Number.isNaN(entry.since)) {
        frameNumbers[3] = to;
        return;
      }
      // A blend to start in the first frame drawn (after a refused one):
      // from where the item is drawn, now.
      if (entry.since === -Infinity) {
        entry.from = entry.shown;
        entry.since = t;
      }
      const k = blendMs > 0 ? (t - entry.since) / blendMs : 1;
      if (!(k < 1)) {
        entry.since = NaN;
        blending.delete(entry);
        frameNumbers[3] = to;
        return;
      }
      const eased = k <= 0 ? 0 : k * k * (3 - 2 * k);
      frameNumbers[3] = entry.from + (to - entry.from) * eased;
    }

    /** Where it is drawn at `t`: on its way while blending, else settled. */
    function heightAt(entry, t) {
      frameNumbers[4] = t;
      heightInto(entry, 4);
      return frameNumbers[3];
    }

    /**
     * It switched (or its ground first came): an item drawn already moves
     * from where it is drawn to where it now stands, over FLOOR_BLEND_MS.
     */
    function blend(entry) {
      // Not drawn yet, or hidden: written where it now stands.
      if (
        !entry.out ||
        !Number.isFinite(entry.shown) ||
        entry.item.show === false
      ) {
        entry.since = NaN;
        blending.delete(entry);
        queue(entry);
        return;
      }
      entry.from = entry.shown;
      entry.since = now();
      blending.add(entry);
      // Moved on its drawn item each frame: nothing new is made for it.
      queueSet(api);
    }

    /** The item as it is handed on: unclamped, at the height chosen. */
    function drawn(entry, told = true) {
      const { floor, ...item } = entry.item;
      const height = heightAt(entry, now());
      item.pos = { lon: entry.lon, lat: entry.lat, height };
      item.height = 'absolute';
      // A frame tells where it is drawn once its write is taken.
      if (told) {
        entry.shown = height;
        entry.told = item.pos.height;
      }
      entry.out = item;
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
      let ground;
      try {
        ground = surfaceHeight(scene, cartographic, entry.reference);
      } catch (error) {
        // Near but not followed: on its floor, tried again when the eye
        // moves or it is written.
        entry.ground = undefined;
        dueNow(entry);
        readFailed(error);
        return;
      }
      entry.ground = Number.isFinite(ground) ? ground : undefined;
      let remove = null;
      const stop = () => remove?.();
      entry.remove = stop;
      if (typeof scene.updateHeight === 'function')
        try {
          remove = scene.updateHeight(
            cartographic,
            (clamped) => {
              if (entry.remove !== stop) return;
              if (!Number.isFinite(clamped?.height)) return;
              // The same ground again (tiles streaming in): nothing to move.
              if (clamped.height === entry.ground) return;
              entry.ground = clamped.height;
              // Glides there from where it is drawn: a first ground (a tile
              // loaded under it after it came near) or one moved mid-blend
              // is no step.
              blend(entry);
              scene.requestRender?.();
            },
            entry.reference,
          );
        } catch (error) {
          // Not followed: on its floor, as with a read that threw.
          entry.remove = null;
          entry.ground = undefined;
          dueNow(entry);
          readFailed(error);
        }
    }

    /**
     * A frame the eye moved in, an entry it could have carried across the
     * band: one that came near clamps, one that went far stands on its
     * floor again, each moving there.
     */
    function lookAgain(entry, eye) {
      const near = nearOf(entry, eye);
      // Unchanged, but for a near one whose read threw: tried again.
      if (near === entry.near && (!near || entry.remove)) return;
      entry.near = near;
      if (near) {
        follow(entry);
        // Its read threw again: on its floor, tried as the eye moves.
        if (!entry.remove) return;
      } else unfollow(entry);
      blend(entry);
    }

    /** Let go of for good (removed, replaced): no follow, no blend. */
    function release(entry) {
      unfollow(entry);
      entry.since = NaN;
      blending.delete(entry);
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
        if (was) release(was);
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
        // Hidden: written where it stands, its blend let go.
        if (item.show === false && blending.has(was)) {
          was.since = NaN;
          blending.delete(was);
        }
        if (relative && was.above !== at.height) {
          was.above = at.height;
          Cesium.Cartesian3.fromDegrees(
            at.lon,
            at.lat,
            item.floor + at.height,
            undefined,
            was.at,
          );
          // Raised or lowered above its ground: it glides there.
          blend(was);
        }
        // Raised or lowered across the band, shown or hidden: it switches
        // now.
        // (A near one whose read threw is read again.)
        const near = look(was, eyeNow());
        if (near !== was.near || (near && !was.remove)) {
          const ground = was.ground;
          was.near = near;
          if (near) follow(was);
          else unfollow(was);
          if (was.ground !== ground || near !== true) blend(was);
        }
        return was;
      }
      // Its band as it was: a new floor or place keeps near what was near.
      const wasNear = was?.near === true;
      if (was) release(was);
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
        // Where it was last drawn, and the blend it is on (none: NaN).
        shown: NaN,
        from: NaN,
        since: NaN,
        out: null,
        // The eye's travel at which it is looked at again (`nearOf`).
        due: -Infinity,
        // `shown` as it was written to the set, for `flooredHeight` (null
        // before any).
        told: null,
        // The write that journaled it last (`save`), and what it was then.
        savedIn: 0,
        savedNear: false,
        savedItem: null,
        savedAbove: 0,
        savedGround: undefined,
        savedQueued: false,
        savedShown: NaN,
        savedTold: null,
        savedOut: null,
        savedFrom: NaN,
        savedSince: NaN,
      };
      // Raised or lowered in place (a new floor): it moves there, not jumps.
      if (
        was &&
        Math.abs(was.lon - at.lon) < 1e-9 &&
        Math.abs(was.lat - at.lat) < 1e-9
      ) {
        entry.shown = was.shown;
        entry.told = was.told;
        entry.out = was.out;
      }
      if (writing) {
        // Made by this write: let go, not put back, if it is refused.
        entry.savedIn = writeNo;
        created.push(entry);
      }
      entry.near = wasNear;
      entry.near = look(entry, eyeNow());
      if (entry.near) follow(entry);
      if (Number.isFinite(entry.shown) && entry.shown !== settledHeight(entry))
        blend(entry);
      return entry;
    }

    function track() {
      if (entries.size) live.add(api);
      else {
        live.delete(api);
        // Nothing left to write: a later refusal asks for its frame again.
        retried = false;
      }
    }

    const api = {
      /** Whether it is queued for the next frame (`queueSet`). */
      queued: false,
      /**
       * A frame: with `eye` (it has moved), each item that came near
       * clamps and each that went far stands on its floor again; those, and
       * those a follow moved, are written where they are.
       */
      frame(eye) {
        // Only the entries the eye could have carried across the band are
        // looked at; none, while its travel is short of the first due.
        if (eye && !(travelled[0] < frameNumbers[0])) {
          frameEye = eye;
          frameNumbers[1] = Infinity;
          entries.forEach(lookIfDue);
          frameEye = null;
          frameNumbers[0] = frameNumbers[1];
        }
        if (!moved.size && !blending.size) return false;
        // Written anew (looks or places changed), and moved on their way.
        frameNumbers[2] = now();
        frameCount = 0;
        moved.forEach(writeMoved);
        const movedCount = frameCount;
        blending.forEach(writeBlending);
        const count = frameCount;
        // As long as what is written: shortened in place.
        if (frameList.length !== count) {
          frameList.length = count;
          frameEntries.length = count;
        }
        let refused = false;
        try {
          inner.upsert(frameList);
          if (moved.size) moved.clear();
          retried = false;
          // Drawn where they were written.
          for (let i = 0; i < count; i++) {
            const height = frameList[i].pos.height;
            frameEntries[i].shown = height;
            frameEntries[i].told = height;
          }
        } catch (error) {
          // Refused, and reported once. Each item is written again: one
          // written anew as it was, one on its way glides on from where it
          // is drawn (a blend that ended in it too), so a later frame moves
          // it no step. One frame is asked for, the first time; a set that
          // keeps refusing is tried again on frames drawn anyway.
          for (let i = 0; i < count; i++) {
            const entry = frameEntries[i];
            if (i < movedCount) moved.add(entry);
            // Not where it should stand: it glides there from where it is
            // drawn, starting in the frame the write is taken (whenever).
            if (
              entry.item.show !== false &&
              Number.isFinite(entry.shown) &&
              entry.shown !== settledHeight(entry)
            ) {
              entry.since = -Infinity;
              blending.add(entry);
            }
          }
          queueSet(api);
          readFailed(error);
          refused = !retried;
          retried = true;
        }
        // Let go of, their places kept for the next frame.
        for (let i = 0; i < count; i++) {
          frameList[i] = null;
          frameEntries[i] = null;
        }
        if (refused) return true;
        if (retried) return false;
        // Still on their way: the next frame moves them on.
        if (!blending.size) return false;
        queueSet(api);
        return true;
      },
      drop() {
        for (const entry of entries.values()) release(entry);
        entries = new Map();
        blending.clear();
        retried = false;
        moved.clear();
        track();
      },
      /**
       * Icon columns written on the GPU: a row they place, or leave out,
       * is floored no more; a row they restyle keeps its floor, with what
       * they wrote (`rowOf(id)`: the row as the set holds it now).
       */
      columns(columns, runs, rowOf) {
        if (!entries.size) return;
        const ids = columns.ids;
        const listed = new Set();
        for (const id of ids) listed.add(String(id));
        const placed = new Set();
        if (columns.positions)
          for (const { start, end } of runs ?? [
            { start: 0, end: ids.length - 1 },
          ])
            for (let i = start; i <= end; i++) placed.add(String(ids[i]));
        for (const [id, entry] of entries) {
          if (!listed.has(id) || placed.has(id)) {
            release(entry);
            entries.delete(id);
            continue;
          }
          const row = rowOf(id);
          if (row) {
            entry.item = {
              ...row,
              pos: entry.item.pos,
              height: entry.item.height,
              floor: entry.item.floor,
            };
            // Its look written with it from now on (a blend under way too);
            // hidden by them, it stops moving.
            if (row.show === false && blending.has(entry)) {
              entry.since = NaN;
              blending.delete(entry);
            }
            queue(entry);
          }
          // Hidden or shown by them: it switches now.
          const near = look(entry, eyeNow());
          if (near !== entry.near) {
            if (near) {
              entry.near = true;
              follow(entry);
            } else unfollow(entry);
            blend(entry);
          }
        }
        track();
      },
      /** An icon moved on the GPU (by id): floored no more. */
      movedOnGpu(id) {
        const entry = entries.get(id);
        if (!entry) return;
        release(entry);
        entries.delete(id);
        track();
      },
    };

    /**
     * Run a write; if the set refuses it (throws), the floored entries and
     * their follows are put back as they were (a ground a follow brought
     * meanwhile is still written). Only the entries the write touched are
     * looked at again.
     */
    function transact(run) {
      // Within a write under way: part of it.
      if (writing) return run();
      writing = true;
      writeNo += 1;
      const prior = entries;
      ordered = null;
      try {
        return run();
      } catch (error) {
        // Made by this write, kept or not yet: let go.
        for (const entry of created) release(entry);
        // A set replaces the map whole; an upsert that let an id go put
        // back as it was ordered; one that only changed ids, undone.
        if (entries !== prior) entries = prior;
        else if (ordered) entries = ordered;
        else
          for (let i = idsChanged.length - 2; i >= 0; i -= 2) {
            const had = idsChanged[i + 1];
            if (had) entries.set(idsChanged[i], had);
            else entries.delete(idsChanged[i]);
          }
        // Each entry as it was, in its order: one the write touched put
        // back; any other near one whose read threw is read again, as a
        // follow lost to the refusal would be.
        for (const entry of entries.values())
          if (entry.savedIn === writeNo) restore(entry);
          else retryFollow(entry);
        track();
        throw error;
      } finally {
        writing = false;
        ordered = null;
        // What they were is not held past the write.
        for (const entry of touched) {
          entry.savedItem = null;
          entry.savedOut = null;
        }
        created.length = 0;
        touched.length = 0;
        idsChanged.length = 0;
      }
    }

    /**
     * The set's map as it was before an upsert that lets an id go from it
     * (`upsertFloored`): Map order is the order ground reads are taken in,
     * and an id let go and put back would go last. Null otherwise.
     */
    let ordered = null;

    /**
     * An entry a refused write left as it was: on a blend, it moves on in
     * the next frame; near with no follow (its read threw), it is read
     * again and written; near with no ground, written again.
     */
    function retryFollow(entry) {
      if (!Number.isNaN(entry.since)) {
        blending.add(entry);
        queueSet(api);
      }
      if (entry.near && !entry.remove) {
        follow(entry);
        queue(entry);
      } else if (entry.near && entry.ground === undefined) queue(entry);
    }

    /** A write refused outside a transaction (`untouched`): its entries as `transact` leaves them. */
    function refusedUntouched(error) {
      for (const entry of entries.values()) retryFollow(entry);
      throw error;
    }

    /** An entry touched by a refused write, put back as it was (`save`). */
    function restore(entry) {
      const near = entry.savedNear;
      const ground = entry.savedGround;
      const queued = entry.savedQueued;
      entry.item = entry.savedItem;
      // Drawn where it was, on the blend it was on.
      entry.shown = entry.savedShown;
      entry.told = entry.savedTold;
      entry.out = entry.savedOut;
      entry.from = entry.savedFrom;
      entry.since = entry.savedSince;
      if (Number.isNaN(entry.since)) blending.delete(entry);
      else {
        blending.add(entry);
        queueSet(api);
      }
      if (entry.above !== entry.savedAbove) {
        entry.above = entry.savedAbove;
        Cesium.Cartesian3.fromDegrees(
          entry.lon,
          entry.lat,
          entry.floor + (entry.relative ? entry.above : 0),
          undefined,
          entry.at,
        );
      }
      if (near && !entry.remove) {
        entry.near = true;
        // Followed again, at the ground it had (a queued one included).
        follow(entry);
        if (ground !== undefined) entry.ground = ground;
        queue(entry);
      } else if (!near && (entry.remove || entry.near)) unfollow(entry);
      // Still followed: its queued ground stays queued; one followed by the
      // write after a read that threw is written at its ground.
      else if (queued || (near && ground === undefined)) {
        if (near && ground !== undefined) entry.ground = ground;
        queue(entry);
      }
      // Far as it was, a queued write (a switch to far) stays queued.
      if (!near && queued) queue(entry);
      // Where it stands from the eye is looked at again.
      dueNow(entry);
    }

    /**
     * An item written: its entry in `into` (the one its id had there, else
     * in `from`), or none; the item handed on.
     */
    function write(item, into, from) {
      const was = into.get(item.id) ?? from.get(item.id);
      if (was) save(was);
      const entry = floored(item) ? entryOf(item, was) : null;
      // An id whose entry changes in the set's own map, journaled.
      if (writing && into === entries && (was || entry))
        idsChanged.push(item.id, was);
      if (!entry) {
        if (was) release(was);
        into.delete(item.id);
        return item;
      }
      // A ground still queued for it stays queued: written again next frame
      // if this write is refused.
      into.set(item.id, entry);
      return drawn(entry);
    }

    /** Whether an upsert of `list` lets an id of a floored entry go. */
    function letsIdGo(list) {
      for (let i = 0; i < list.length; i++)
        if (
          entries.has(list[i]?.id) &&
          // Unfloored, or floored at no place it can stand: let go.
          (!floored(list[i]) || placeOf(list[i].pos) === null)
        )
          return true;
      return false;
    }

    /** Whether a write of `list` leaves every floored entry as it is. */
    function untouched(list) {
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (floored(item)) return false;
        if (entries.size && entries.has(item?.id)) return false;
      }
      return true;
    }

    /** A set of items some of which are floored, or were. */
    function setFloored(list) {
      return transact(() => {
        // Every item replaced: a refusal of the new ones asks anew.
        retried = false;
        const next = new Map();
        // One sent twice: the last is drawn, the first let go (`write`).
        const out = list.map((item) => write(item, next, entries));
        for (const [id, entry] of entries)
          if (next.get(id) !== entry) {
            save(entry);
            release(entry);
          }
        entries = next;
        track();
        return inner.set(out);
      });
    }
    /** An upsert of items some of which are floored, or were. */
    function upsertFloored(list, options) {
      // An item floored before and not now lets its id go: the map as it
      // is ordered is kept, to be put back if the write is refused.
      const lets = letsIdGo(list);
      return transact(() => {
        if (lets) ordered = new Map(entries);
        const out = list.map((item) => write(item, entries, entries));
        track();
        return inner.upsert(out, options);
      });
    }
    // The writes passed on as they are make no closure: a function whose
    // closures hold its arguments is given a context on every call.
    handle.set = (list) =>
      // Nothing floored, before or now: as the set takes it.
      !entries.size && !list.some(floored) ? inner.set(list) : setFloored(list);
    handle.upsert = (list, options) =>
      // Nothing floored, before or now, among them (a pulse rewriting other
      // items of the set on every frame): as the set takes it.
      untouched(list)
        ? upsertUntouched(list, options)
        : upsertFloored(list, options);
    /** An upsert of none of the floored items, refused as a transaction is. */
    function upsertUntouched(list, options) {
      try {
        return inner.upsert(list, options);
      } catch (error) {
        return refusedUntouched(error);
      }
    }
    handle.remove = (ids) => {
      if (!entries.size) return inner.remove(ids);
      for (const id of ids) {
        const was = entries.get(id);
        if (!was) continue;
        release(was);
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
          }
          // Written as it now stands (a switch queued meanwhile included).
          queue(entry);
        }
      return result;
    };
    handle.dispose = () => {
      api.drop();
      return inner.dispose();
    };
    // The height an item is drawn at now (between floor and clamp while it
    // switches), for what follows it: null for one not floored.
    if (tellsHeight)
      handle.flooredHeight = (id) => {
        const entry = entries.get(id);
        // Its height as written to the set (`told`), not read off `shown`:
        // read on every frame by what follows the item, a number read off
        // a field of numbers is made anew per read.
        if (!entry || !Number.isFinite(entry.told)) return null;
        return entry.told;
      };
    return {
      itemOf: (id) => entries.get(id)?.item,
      /** Whether the set holds any floored item. */
      holds: () => entries.size > 0,
      columns: api.columns,
      // Bound once: handed to every GPU move.
      movedOnGpu: entriesMoved,
    };
  }

  /** Whether a frame left items on their way (`beforeRender`). */
  let moving = false;
  const frameLooked = (set) => {
    if (set.frame(lookedFrom)) moving = true;
  };
  const frameStill = (set) => {
    if (set.frame(null)) moving = true;
  };

  return {
    wrap,
    /** Each frame, before it draws. */
    beforeRender() {
      if (!live.size) {
        if (pendingCount) {
          const count = takeQueued();
          for (let i = 0; i < count; i++) running[i] = null;
        }
        return;
      }
      let looked = false;
      if (
        eyeInto(seenFrom) &&
        (seenFrom[0] !== lookedFrom[0] ||
          seenFrom[1] !== lookedFrom[1] ||
          seenFrom[2] !== lookedFrom[2])
      ) {
        // Summed as it moves: the first look (from nowhere, NaN) adds
        // nothing, every entry written before it being due already.
        const dx = seenFrom[0] - lookedFrom[0];
        const dy = seenFrom[1] - lookedFrom[1];
        const dz = seenFrom[2] - lookedFrom[2];
        // A power, not Math.sqrt: until it is optimized, a call boxes the
        // number it is given and the one it returns.
        const step = (dx * dx + dy * dy + dz * dz) ** 0.5;
        if (step === step) travelled[0] += step;
        lookedFrom[0] = seenFrom[0];
        lookedFrom[1] = seenFrom[1];
        lookedFrom[2] = seenFrom[2];
        looked = true;
      }
      // A still eye: only the sets with writes queued (a set whose write is
      // refused queues itself again).
      const count = pendingCount ? takeQueued() : 0;
      moving = false;
      if (looked) live.forEach(frameLooked);
      else for (let i = 0; i < count; i++) frameStill(running[i]);
      for (let i = 0; i < count; i++) running[i] = null;
      // Items on their way between floor and clamp: drawn on next frame too.
      if (moving) requestRender();
      // Reads that threw: each error reported once.
      if (failed.length) {
        for (const error of failed) report(error);
        failed.length = 0;
      }
    },
    /** Every follow stops. */
    dispose() {
      for (const set of [...live]) set.drop();
    },
  };
}
