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
  /** The sets with entries to write again. */
  const pending = new Set();
  /** Those of them a frame writes (kept, so a frame allocates nothing). */
  const running = [];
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
   * an item's `height`, by what the set clamps to now. Returns `itemOf(id)`
   * (a floored item as it was given, for rows made from columns),
   * `columns(columns, runs, rowOf)`, told of icon columns written on the GPU
   * (`runs`: the index runs written; `rowOf(id)`: the row the set now holds), and `moved(count, at)`, told
   * of icons moved on the GPU. A set holding no floored item, written none,
   * costs nothing more per write.
   * @param {object} handle The set's handle (changed in place).
   * @param {(height: string) => number} referenceOf
   * @param {boolean} [tellsHeight] Whether the handle tells `flooredHeight` (`flooredItems`).
   * @returns {{itemOf: (id: string) => object|undefined, columns: Function, moved: Function}}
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
    /** Entries made by the write under way (`transact`), or null. */
    let created = null;
    /** An entry to write again before the next frame draws. */
    const queue = (entry) => {
      moved.add(entry);
      pending.add(api);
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
    /** Whether a frame was asked for to write a refused frame again. */
    let retried = false;

    /** Where the entry stands once settled: its ground near, else its floor. */
    function settledHeight(entry) {
      const base =
        entry.near && Number.isFinite(entry.ground)
          ? entry.ground
          : entry.floor;
      return base + (entry.relative ? entry.above : 0);
    }

    /** Where it is drawn at `t`: on its way while blending, else settled. */
    function heightAt(entry, t) {
      const to = settledHeight(entry);
      if (Number.isNaN(entry.since)) return to;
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
        return to;
      }
      const eased = k <= 0 ? 0 : k * k * (3 - 2 * k);
      return entry.from + (to - entry.from) * eased;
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
      pending.add(api);
    }

    /** The item as it is handed on: unclamped, at the height chosen. */
    function drawn(entry, told = true) {
      const { floor, ...item } = entry.item;
      const height = heightAt(entry, now());
      item.pos = { lon: entry.lon, lat: entry.lat, height };
      item.height = 'absolute';
      // A frame tells where it is drawn once its write is taken.
      if (told) entry.shown = height;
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
          readFailed(error);
        }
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
        const near = nearOf(was, eyeOf());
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
      };
      // Raised or lowered in place (a new floor): it moves there, not jumps.
      if (
        was &&
        Math.abs(was.lon - at.lon) < 1e-9 &&
        Math.abs(was.lat - at.lat) < 1e-9
      ) {
        entry.shown = was.shown;
        entry.out = was.out;
      }
      created?.push(entry);
      entry.near = wasNear;
      entry.near = nearOf(entry, eyeOf());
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
      /**
       * A frame: with `eye` (it has moved), each item that came near
       * clamps and each that went far stands on its floor again; those, and
       * those a follow moved, are written where they are.
       */
      frame(eye) {
        if (eye)
          for (const entry of entries.values()) {
            const near = nearOf(entry, eye);
            // Unchanged, but for a near one whose read threw: tried again.
            if (near === entry.near && (!near || entry.remove)) continue;
            entry.near = near;
            if (near) {
              follow(entry);
              // Its read threw again: on its floor, tried as the eye moves.
              if (!entry.remove) continue;
            } else unfollow(entry);
            blend(entry);
          }
        if (!moved.size && !blending.size) return false;
        // Written anew (looks or places changed), and moved on their way.
        const t = now();
        for (const entry of moved) {
          frameList.push(drawn(entry, false));
          frameEntries.push(entry);
        }
        const movedCount = frameList.length;
        for (const entry of blending) {
          if (moved.has(entry) || !entry.out) continue;
          entry.out.pos.height = heightAt(entry, t);
          frameList.push(entry.out);
          frameEntries.push(entry);
        }
        let refused = false;
        try {
          inner.upsert(frameList);
          moved.clear();
          retried = false;
          // Drawn where they were written.
          for (let i = 0; i < frameList.length; i++)
            frameEntries[i].shown = frameList[i].pos.height;
        } catch (error) {
          // Refused, and reported once. Each item is written again: one
          // written anew as it was, one on its way glides on from where it
          // is drawn (a blend that ended in it too), so a later frame moves
          // it no step. One frame is asked for, the first time; a set that
          // keeps refusing is tried again on frames drawn anyway.
          for (let i = 0; i < frameEntries.length; i++) {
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
          pending.add(api);
          readFailed(error);
          refused = !retried;
          retried = true;
        }
        frameList.length = 0;
        frameEntries.length = 0;
        if (refused) return true;
        if (retried) return false;
        // Still on their way: the next frame moves them on.
        if (!blending.size) return false;
        pending.add(api);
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
          const near = nearOf(entry, eyeOf());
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
     * meanwhile is still written).
     */
    function transact(run) {
      const before = new Map(entries);
      const was = new Map();
      for (const entry of before.values())
        was.set(entry, {
          near: entry.near,
          item: entry.item,
          above: entry.above,
          ground: entry.ground,
          queued: moved.has(entry),
          shown: entry.shown,
          out: entry.out,
          from: entry.from,
          since: entry.since,
        });
      created = [];
      try {
        return run();
      } catch (error) {
        // Made by this write, kept or not yet: let go.
        for (const entry of created) if (!was.has(entry)) release(entry);
        for (const entry of entries.values())
          if (!was.has(entry)) release(entry);
        for (const [entry, state] of was) {
          entry.item = state.item;
          // Drawn where it was, on the blend it was on.
          entry.shown = state.shown;
          entry.out = state.out;
          entry.from = state.from;
          entry.since = state.since;
          if (Number.isNaN(state.since)) blending.delete(entry);
          else {
            blending.add(entry);
            pending.add(api);
          }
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
            // Followed again, at the ground it had (a queued one included).
            follow(entry);
            if (state.ground !== undefined) entry.ground = state.ground;
            queue(entry);
          } else if (!state.near && (entry.remove || entry.near))
            unfollow(entry);
          // Still followed: its queued ground stays queued; one followed
          // by the write after a read that threw is written at its ground.
          else if (state.queued || (state.near && state.ground === undefined)) {
            if (state.near && state.ground !== undefined)
              entry.ground = state.ground;
            queue(entry);
          }
          // Far as it was, a queued write (a switch to far) stays queued.
          if (!state.near && state.queued) queue(entry);
        }
        entries = before;
        track();
        throw error;
      } finally {
        created = null;
      }
    }

    /**
     * An item written: its entry in `into` (the one its id had there, else
     * in `from`), or none; the item handed on.
     */
    function write(item, into, from) {
      const was = into.get(item.id) ?? from.get(item.id);
      const entry = floored(item) ? entryOf(item, was) : null;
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

    handle.set = (list) => {
      // Nothing floored, before or now: as the set takes it.
      return !entries.size && !list.some(floored)
        ? inner.set(list)
        : transact(() => {
            // Every item replaced: a refusal of the new ones asks anew.
            retried = false;
            const next = new Map();
            // One sent twice: the last is drawn, the first let go (`write`).
            const out = list.map((item) => write(item, next, entries));
            for (const [id, entry] of entries)
              if (next.get(id) !== entry) release(entry);
            entries = next;
            track();
            return inner.set(out);
          });
    };
    handle.upsert = (list, options) => {
      return !entries.size && !list.some(floored)
        ? inner.upsert(list, options)
        : transact(() => {
            const out = list.map((item) => write(item, entries, entries));
            track();
            return inner.upsert(out, options);
          });
    };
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
        const shown = entries.get(id)?.shown;
        return Number.isFinite(shown) ? shown : null;
      };
    return {
      itemOf: (id) => entries.get(id)?.item,
      columns: api.columns,
      // Bound once: handed to every GPU move.
      movedOnGpu: entriesMoved,
    };
  }

  return {
    wrap,
    /** Each frame, before it draws. */
    beforeRender() {
      if (!live.size) {
        if (pending.size) pending.clear();
        return;
      }
      const eye = eyeOf();
      const looked =
        eye && !Cesium.Cartesian3.equals(eye, lookedFrom)
          ? Cesium.Cartesian3.clone(eye, lookedFrom)
          : null;
      // A still eye: only the sets with writes queued (a set whose write is
      // refused queues itself again).
      if (pending.size) {
        for (const set of pending) running.push(set);
        pending.clear();
      }
      let moving = false;
      if (looked) {
        for (const set of live) if (set.frame(looked)) moving = true;
      } else for (const set of running) if (set.frame(null)) moving = true;
      running.length = 0;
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
