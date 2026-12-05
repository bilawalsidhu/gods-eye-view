/**
 * @module data/followed
 * @description What the camera follows, for the code that reads it.
 *
 * A layer follows through the camera port with a FollowTarget that also
 * carries what the app shows about it (key, display position, sprite, label).
 * A layer that keeps its target as a holder of its own (an entity record)
 * follows through the port with `entityFollowTarget`, whose presentation
 * fields read that record. Readers ask this module, never the renderer.
 *
 * Its readers (the tracked card, Cockpit, the share link's thing view,
 * north-up) read where the target is shown (`followedPosition`): its
 * `displayPosition`, else its own `position` at scene time.
 */
import { findCamera, findFrame } from '../render/rendererOf.js';
import { readEntityRecord } from './entityRecords.js';

/**
 * @typedef {object} Followed
 * @property {string|null} key Stable id, e.g. `'flights:a1b2c3'`.
 * @property {string} [name] Display name, when the target has one.
 * @property {() => object|null} [displayPosition] Where the follow camera
 *   frames the target this frame (the layer's display cache).
 * @property {() => object|null} [visualPosition] Where the target is drawn.
 * @property {object} [sprite] Size of the drawn billboard.
 * @property {object} [labelModel]
 * @property {string} [selectionOrigin]
 * @property {object} [entity] The holder whose entity record the
 *   presentation fields read (`entityFollowTarget`).
 */

/** @type {WeakMap<object, Followed>} */
const entityViews = new WeakMap();

function entityView(entity) {
  let view = entityViews.get(entity);
  if (!view) {
    const id = String(entity.id ?? '').trim();
    view = {
      entity,
      get key() {
        const explicit = String(readEntityRecord(entity)?.trackedId ?? '');
        return explicit.trim() || (id ? `entity:${id}` : null);
      },
      get name() {
        return entity.name;
      },
      get displayPosition() {
        return readEntityRecord(entity)?.displayPosition;
      },
      get visualPosition() {
        return readEntityRecord(entity)?.visualPosition;
      },
      get sprite() {
        return readEntityRecord(entity)?.sprite;
      },
      get labelModel() {
        return readEntityRecord(entity)?.labelModel;
      },
      get selectionOrigin() {
        return readEntityRecord(entity)?.selectionOrigin;
      },
    };
    entityViews.set(entity, view);
  }
  return view;
}

/**
 * What `viewer`'s camera follows, or null. The same object comes back for
 * as long as the same thing is followed.
 * @param {object|null|undefined} viewer
 * @returns {Followed|null}
 */
export function followedOf(viewer) {
  if (!viewer) return null;
  return findCamera(viewer)?.followed ?? null;
}

/** The item (`{layerId, id}`) a follow's key (`layer:id`) names, or null. */
export function followKeyItem(key) {
  const text = String(key || '');
  const at = text.indexOf(':');
  return at > 0 ? { layerId: text.slice(0, at), id: text.slice(at + 1) } : null;
}

/** Whether `viewer`'s camera follows anything. */
export function isFollowing(viewer) {
  return followedOf(viewer) !== null;
}

/**
 * Run `cb` whenever what `viewer`'s camera follows changes.
 * @param {object} viewer
 * @param {(followed: Followed|null) => void} cb
 * @returns {() => void} Off.
 */
export function onFollowChanged(viewer, cb) {
  let last = followedOf(viewer);
  let port = null;
  let offPort = null;
  // The port is looked up again on every change: a renderer bound after
  // this subscribed replaces the one it listened to.
  const listenToPort = () => {
    const current = findCamera(viewer);
    if (current === port) return;
    offPort?.();
    port = current;
    offPort = port?.on('followChanged', check) ?? null;
  };
  function check() {
    listenToPort();
    const now = followedOf(viewer);
    if (now === last) return;
    last = now;
    cb(now);
  }
  listenToPort();
  return () => {
    offPort?.();
    offPort = null;
  };
}

/** Stop the camera following anything. */
export function stopFollowing(viewer) {
  if (!viewer) return;
  const camera = findCamera(viewer);
  if (camera?.followed) camera.follow(null);
}

/**
 * A FollowTarget for a layer that draws its target as an entity of its own:
 * the camera fields given (`position`, `viewFrom`, `frame`, `minRange`, ...)
 * plus what the app shows about it, read live from the entity's record, so the
 * layer keeps writing that record as before. `entity` is the drawn entity.
 * @param {object} entity
 * @param {object} camera The FollowTarget's camera fields.
 * @returns {Followed & object}
 */
export function entityFollowTarget(entity, camera) {
  const target = Object.create(entityView(entity));
  // Defined, not assigned: the record's fields are getters, and a camera
  // field of the same name (`key`, say) takes their place.
  for (const [name, value] of Object.entries(camera))
    Object.defineProperty(target, name, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  return target;
}

/**
 * The follow camera for a layer's selected vehicle, where the layer draws it,
 * as a vessel's Follow has (src/layers/vessels/selection.js): framed `rangeM`
 * out, south of and above it (east-north-up), never closer than `minRange`.
 * The target reads `positionOf(id)` every frame, so the eye stays on the icon
 * as the layer moves it between reports; while that answers null the camera
 * holds.
 * @param {object} options
 * @param {string} options.layerId The layer; a target's key is `layer:id`.
 * @param {() => object|null} options.viewerOf The viewer the layer draws on.
 * @param {(id: string) => ({x: number, y: number, z: number}|null)} options.positionOf
 *   Where the layer draws `id` now (ECEF), or null.
 * @param {(id: string) => string} [options.nameOf]
 * @param {number} options.rangeM How far out the follow starts, metres.
 * @param {number} options.minRange
 * @returns {{follow: (id: string) => boolean, isFollowed: () => boolean,
 *   retarget: (id: string) => boolean,
 *   owns: (followed: object|null) => boolean, release: () => void}}
 *   `follow` has the camera follow `id`; `retarget` moves a follow going on
 *   to another id without a new framing; `owns` says whether a follow is
 *   this one; `release` stops the camera following it, leaving a follow of
 *   anything else alone.
 */
export function createVehicleFollow({
  layerId,
  viewerOf,
  positionOf,
  nameOf = (id) => id,
  rangeM,
  minRange,
}) {
  let target = null;
  let targetId = null;
  /** Points the current target's position at another id. */
  let pointAt = null;

  function targetFor(id) {
    let readId = id;
    const at = () => {
      const p = positionOf(readId);
      return p &&
        Number.isFinite(p.x) &&
        Number.isFinite(p.y) &&
        Number.isFinite(p.z) &&
        p.x * p.x + p.y * p.y + p.z * p.z > 0
        ? { x: p.x, y: p.y, z: p.z }
        : null;
    };
    return {
      target: {
        key: `${layerId}:${id}`,
        name: nameOf(id),
        position: at,
        displayPosition: at,
        frame: 'enu',
        viewFrom: { x: 0, y: -rangeM * 0.8, z: rangeM * 0.55 },
        minRange,
      },
      pointAt: (next) => {
        readId = next;
      },
    };
  }

  const isFollowed = () => Boolean(target) && followedOf(viewerOf()) === target;

  return {
    follow(id) {
      const camera = findCamera(viewerOf());
      if (id === null || id === undefined || !camera) return false;
      // A follow moved to another copy keeps its first key while it goes on;
      // started again, it takes the key of the id it follows now.
      if (
        targetId !== id ||
        (!isFollowed() && target?.key !== `${layerId}:${id}`)
      ) {
        ({ target, pointAt } = targetFor(id));
        targetId = id;
      }
      if (isFollowed()) return true;
      camera.cancelFlight?.();
      camera.follow(target);
      return isFollowed();
    },
    isFollowed,
    /**
     * Move a follow going on to `id` without framing it again: the camera
     * keeps its target, its key and its name, and reads where `id` is
     * drawn from now on. False, changing nothing, when this follow is not
     * the camera's.
     */
    retarget(id) {
      if (id === null || id === undefined || !isFollowed()) return false;
      if (targetId !== id) {
        pointAt(id);
        targetId = id;
      }
      return true;
    },
    owns: (followed) => Boolean(followed) && followed === target,
    release() {
      if (isFollowed()) stopFollowing(viewerOf());
      target = null;
      targetId = null;
      pointAt = null;
    },
  };
}

/**
 * Follow `followed` again after `stopFollowing`, through the camera port.
 * @param {object} viewer
 * @param {Followed|null} followed What `followedOf` gave.
 */
export function resumeFollowing(viewer, followed) {
  if (!viewer || !followed) return;
  findCamera(viewer)?.follow(followed);
}

/**
 * Where `followed` is shown this frame: the layer's display cache, else the
 * target's own position at the frame port's scene time; null when neither
 * answers.
 * @param {object} viewer
 * @param {Followed|null} followed
 */
export function followedPosition(viewer, followed) {
  const display = followed?.displayPosition;
  const shown = typeof display === 'function' ? display() : null;
  if (shown) return shown;
  if (typeof followed?.position !== 'function') return null;
  const time = findFrame(viewer)?.time?.();
  return followed.position(Number.isFinite(time) ? time : Date.now()) || null;
}
