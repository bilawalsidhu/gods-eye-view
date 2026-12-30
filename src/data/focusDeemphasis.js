import { findCamera, findQuery } from '../render/rendererOf.js';
import {
  hasLayerSpotlight,
  isSpotlightActive,
  isSpotlightMatch,
  subscribeSpotlight,
} from './spotlight.js';
import { hypot3 } from '../geo/vector.js';

/**
 * Focus-aware sprite treatment shared by the live contact layers.
 *
 * The selected target is protected by changing ambient sprite alpha, never by
 * collection ordering: Cesium's translucent distance sort is not stable for
 * collections with similar bounding volumes. This is a narrow amendment to
 * the normal always-visible contact rule. Ambient contacts remain present and
 * never fall below `dimFloor`; only sprites competing with the tracked target
 * are smoothly de-emphasized.
 *
 * The production consumers sample this service every 80 ms. The default
 * 300 ms attack and 600 ms release deliberately span several consumer
 * quanta, so a contact receives at least four distinct rendered emphasis
 * values during attack instead of crossing the range in one or two ticks.
 */

export const DEFAULT_FOCUS_DEEMPHASIS_PARAMS = Object.freeze({
  paddingPx: 18,
  dimFloor: 0.25,
  nearerBehavior: 'allow',
  hysteresisPx: 6,
  distanceHysteresisRatio: 0.08,
  attackMs: 300,
  releaseMs: 600,
  writeEpsilon: 0.005,
});

let _params = { ...DEFAULT_FOCUS_DEEMPHASIS_PARAMS };
let _focusTarget = null;
const _spriteStates = new WeakMap();

/**
 * Where per-sprite focus state is kept. By default a module WeakMap keyed by
 * the sprite object; a caller may pass its own store, keyed by any value it
 * chooses (an integer, say), to `advanceSpriteFocus` (`input.focusStates`),
 * `spriteFocusAtRest` and `forgetSpriteFocus`. The same key and store must be
 * given to all three for one sprite.
 *
 * - `get(key)` returns the key's state, or `undefined` when it has none. The
 *   state is an object whose five fields (`factor`, `desired`,
 *   `transitionFrom`, `transitionStartMs`, `wasFarther`) the focus code reads and
 *   writes in place. It may be one view reused across keys, valid until the
 *   next `get` or `begin` (a store may write a view's fields back to its own
 *   storage then).
 * - `begin(key)`, optional, starts a state for a key that has none and
 *   returns its writable object (it may be the same reused view). The focus code then
 *   writes the five initial fields, in the order above, and does not call
 *   `set`. A store whose states are views needs `begin`.
 * - `set(key, state)` is called, only when the store has no `begin`, with a
 *   new state object whose fields are already filled. The focus code goes on
 *   writing that same object during the call, so such a store keeps the
 *   object itself (as a `Map` does) and returns it from `get`.
 * - `delete(key)` drops the key's state; it may be called after writing the
 *   state in the same call.
 *
 * No state object is kept past the call that got it.
 * @typedef {object} FocusStateStore
 * @property {(key: any) => object|undefined} get
 * @property {(key: any, state: object) => unknown} set
 * @property {(key: any) => unknown} delete
 * @property {(key: any) => object} [begin]
 */
const _advanceResult = {
  factor: 1,
  changed: false,
  transitioning: false,
  active: false,
  desired: 1,
};

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function resolvedParams(overrides) {
  if (!overrides || overrides === _params) return _params;
  return { ..._params, ...overrides };
}

/**
 * Pure focus decision for one ambient sprite.
 *
 * `previouslyCompeting` is state, not tuning: it expands the exit edge by
 * `hysteresisPx` without moving the entry edge. Farther sprites dim fully;
 * nearer treatment deliberately remains a runtime tuning choice.
 *
 * @param {{x:number,y:number}|null} spriteScreenPosition
 * @param {number} spriteCameraDistance
 * @param {object|null} target
 * @param {typeof DEFAULT_FOCUS_DEEMPHASIS_PARAMS} tuning Full tuning, as getFocusDeemphasisParams() returns.
 * @param {boolean} [previouslyCompeting=false]
 * @param {number} [spriteHalfWidthPx=0] Ambient visual half-width.
 * @param {number} [spriteHalfHeightPx=spriteHalfWidthPx] Ambient visual half-height.
 * @param {boolean} [previouslyFarther=previouslyCompeting] Prior distance-side state.
 * @returns {number} Target emphasis in [dimFloor, 1].
 */
export function focusTargetEmphasis(
  spriteScreenPosition,
  spriteCameraDistance,
  target,
  tuning,
  previouslyCompeting = false,
  spriteHalfWidthPx = 0,
  spriteHalfHeightPx = spriteHalfWidthPx,
  previouslyFarther = previouslyCompeting,
) {
  // Anything not a number reads as NaN: not finite, as Number.isFinite read it.
  _emphasisNumbers[0] =
    typeof spriteCameraDistance === 'number' ? spriteCameraDistance : NaN;
  _emphasisNumbers[1] =
    typeof spriteHalfWidthPx === 'number' ? spriteHalfWidthPx : NaN;
  _emphasisNumbers[2] =
    typeof spriteHalfHeightPx === 'number' ? spriteHalfHeightPx : NaN;
  targetEmphasisOfNumbers(
    spriteScreenPosition,
    target,
    tuning,
    previouslyCompeting,
    previouslyFarther,
  );
  return _emphasisNumbers[3];
}

/**
 * `focusTargetEmphasis`'s numbers, in and out: the sprite's camera distance,
 * half-width and half-height (px), then the emphasis. A call the optimizer
 * does not inline boxes each number passed to it and the one it returns, a
 * new heap number each, and `advanceSpriteFocus` asks for every sprite every
 * pass; through this array none is. Its readers take plain data (the
 * published target, spread tuning, {x, y} positions): a getter there that
 * asked for another sprite's emphasis would overwrite it mid-read.
 */
const _emphasisNumbers = new Float64Array(4);

/**
 * `focusTargetEmphasis` on the numbers in `_emphasisNumbers` (distance,
 * half-width, half-height), its answer written to `_emphasisNumbers[3]`.
 */
function targetEmphasisOfNumbers(
  spriteScreenPosition,
  target,
  tuning,
  previouslyCompeting,
  previouslyFarther,
) {
  // Its numbers read before anything else, its answer written on the way
  // out: nothing read in between (a getter asking for another sprite's
  // emphasis) can change either.
  const spriteCameraDistance = _emphasisNumbers[0];
  const spriteHalfWidthPx = _emphasisNumbers[1];
  const spriteHalfHeightPx = _emphasisNumbers[2];
  if (!target?.screenRect || !spriteScreenPosition) {
    _emphasisNumbers[3] = 1;
    return;
  }
  if (
    !Number.isFinite(spriteScreenPosition.x) ||
    !Number.isFinite(spriteScreenPosition.y)
  ) {
    _emphasisNumbers[3] = 1;
    return;
  }

  // Published rects already contain their publication-time padding. The
  // delta keeps direct pure-function calls and runtime A/B overrides honest.
  // The ambient extent makes overlap mean visual overlap, not center-point
  // containment: a class-sized icon whose edge intrudes into the focus rect
  // yields even when its center remains just outside it.
  const paddingDelta =
    tuning.paddingPx -
    (Number.isFinite(target.paddingPx) ? target.paddingPx : 0);
  const hysteresis = previouslyCompeting ? tuning.hysteresisPx : 0;
  const expansionX =
    paddingDelta +
    hysteresis +
    Math.max(0, Number.isFinite(spriteHalfWidthPx) ? spriteHalfWidthPx : 0);
  const expansionY =
    paddingDelta +
    hysteresis +
    Math.max(0, Number.isFinite(spriteHalfHeightPx) ? spriteHalfHeightPx : 0);
  const rect = target.screenRect;
  const inside =
    spriteScreenPosition.x >= rect.left - expansionX &&
    spriteScreenPosition.x <= rect.right + expansionX &&
    spriteScreenPosition.y >= rect.top - expansionY &&
    spriteScreenPosition.y <= rect.bottom + expansionY;
  if (!inside) {
    _emphasisNumbers[3] = 1;
    return;
  }

  const floor = Math.min(1, Math.max(0.01, tuning.dimFloor));
  if (tuning.nearerBehavior === 'dim') {
    _emphasisNumbers[3] = floor;
    return;
  }

  const distanceBand = Number.isFinite(target.cameraDistance)
    ? Math.max(0, target.cameraDistance * tuning.distanceHysteresisRatio)
    : 0;
  const fartherThreshold = Number.isFinite(target.cameraDistance)
    ? target.cameraDistance + (previouslyFarther ? -distanceBand : distanceBand)
    : Number.NaN;
  const farther =
    !Number.isFinite(spriteCameraDistance) ||
    !Number.isFinite(fartherThreshold) ||
    spriteCameraDistance >= fartherThreshold;
  if (farther) {
    _emphasisNumbers[3] = floor;
    return;
  }
  // The behaviour read before the answer is written.
  const partial = tuning.nearerBehavior === 'partial';
  _emphasisNumbers[3] = partial ? floor + (1 - floor) * 0.5 : 1;
}

/** Slack (CSS px) for a place worked out apart from the renderer's projection. */
const FOCUS_REACH_SLACK_PX = 2;

/**
 * Whether a sprite at full emphasis, drawn around `x`, `y` (CSS px), may
 * compete with `target`: false only where `focusTargetEmphasis` is 1 whatever
 * the sprite's distance, so a layer pass may leave it out without projecting
 * it. The place may be the caller's own reckoning, within a pixel or two of
 * the renderer's.
 * @param {object|null} target
 * @param {number} x
 * @param {number} y
 * @param {number} halfWidthPx Ambient visual half-width.
 * @param {number} halfHeightPx Ambient visual half-height.
 * @returns {boolean}
 */
export function focusTargetMayReach(target, x, y, halfWidthPx, halfHeightPx) {
  const rect = target?.screenRect;
  if (!rect) return false;
  const padding =
    _params.paddingPx -
    (Number.isFinite(target.paddingPx) ? target.paddingPx : 0) +
    FOCUS_REACH_SLACK_PX;
  const reachX = padding + Math.max(0, halfWidthPx);
  const reachY = padding + Math.max(0, halfHeightPx);
  // Anything not a number is not ruled out.
  return !(
    x < rect.left - reachX ||
    x > rect.right + reachX ||
    y < rect.top - reachY ||
    y > rect.bottom + reachY
  );
}

/**
 * Pure time-based easing step. Attack means motion toward de-emphasis;
 * release means restoration toward full emphasis.
 * @param {number} current
 * @param {number} target
 * @param {number} elapsedMs
 * @param {typeof DEFAULT_FOCUS_DEEMPHASIS_PARAMS} tuning Full tuning, as getFocusDeemphasisParams() returns.
 * @returns {number}
 */
export function smoothFocusEmphasis(current, target, elapsedMs, tuning) {
  const from = Math.min(
    1,
    Math.max(tuning.dimFloor, Number.isFinite(current) ? current : 1),
  );
  const to = Math.min(
    1,
    Math.max(tuning.dimFloor, Number.isFinite(target) ? target : 1),
  );
  if (Math.abs(to - from) < Number.EPSILON) return to;
  const duration = to < from ? tuning.attackMs : tuning.releaseMs;
  if (duration <= 0) return to;
  const t = Math.min(
    1,
    Math.max(0, (Number.isFinite(elapsedMs) ? elapsedMs : 0) / duration),
  );
  // Cubic ease-out reaches the exact endpoint at the configured duration and
  // stays continuous when a moving contact reverses direction mid-transition.
  const eased = 1 - (1 - t) ** 3;
  return Math.min(1, Math.max(tuning.dimFloor, from + (to - from) * eased));
}

/**
 * Replace the runtime tuning values used by every focus consumer.
 * Unknown keys are ignored so evidence-harness overrides cannot accidentally
 * grow an undocumented rendering contract.
 * @param {Partial<typeof DEFAULT_FOCUS_DEEMPHASIS_PARAMS>} [patch]
 * @returns {typeof DEFAULT_FOCUS_DEEMPHASIS_PARAMS} Current normalized values.
 */
export function setFocusDeemphasisParams(patch = {}) {
  const next = { ..._params };
  if (Number.isFinite(patch.paddingPx))
    next.paddingPx = Math.max(0, patch.paddingPx);
  if (Number.isFinite(patch.dimFloor))
    next.dimFloor = clamp(patch.dimFloor, 0.01, 1);
  if (['allow', 'dim', 'partial'].includes(patch.nearerBehavior)) {
    next.nearerBehavior = patch.nearerBehavior;
  }
  if (Number.isFinite(patch.hysteresisPx))
    next.hysteresisPx = Math.max(0, patch.hysteresisPx);
  if (Number.isFinite(patch.distanceHysteresisRatio)) {
    next.distanceHysteresisRatio = clamp(patch.distanceHysteresisRatio, 0, 0.5);
  }
  if (Number.isFinite(patch.attackMs))
    next.attackMs = Math.max(0, patch.attackMs);
  if (Number.isFinite(patch.releaseMs))
    next.releaseMs = Math.max(0, patch.releaseMs);
  if (Number.isFinite(patch.writeEpsilon))
    next.writeEpsilon = Math.max(0, patch.writeEpsilon);
  _params = next;
  return { ..._params };
}

/** @returns {typeof DEFAULT_FOCUS_DEEMPHASIS_PARAMS} Current runtime tuning. */
export function getFocusDeemphasisParams() {
  return _params;
}

/**
 * Publish a focus target from the exact world position already cached by its
 * tracking/render path, through the renderer bound to `viewer`: its query
 * port projects the position and its camera's pose gives the distance.
 * Callers must never re-derive a position here: a second
 * propagation/dead-reckoning sample at a different frame phase recreates the
 * tracked-target jitter class this service is designed to avoid.
 *
 * @param {object} input
 * @param {string} input.ownerLayer
 * @param {string|number} input.id
 * @param {object} input.viewer The host the renderer is bound to.
 * @param {{x: number, y: number, z: number}} input.displayPosition Cached display position.
 * @param {number} [input.widthPx=24]
 * @param {number} [input.heightPx=24]
 * @param {Partial<typeof DEFAULT_FOCUS_DEEMPHASIS_PARAMS>} [input.params]
 * @returns {object|null} Published target, or null when it cannot be projected.
 */
export function publishFocusTargetAt({
  ownerLayer,
  id,
  viewer,
  displayPosition,
  widthPx = 24,
  heightPx = 24,
  params,
}) {
  const query = viewer ? findQuery(viewer) : null;
  let eye = null;
  try {
    eye = viewer ? (findCamera(viewer)?.pose().position ?? null) : null;
  } catch {
    eye = null;
  }
  if (
    !ownerLayer ||
    id === null ||
    id === undefined ||
    !query ||
    !eye ||
    !displayPosition
  ) {
    clearFocusTarget(ownerLayer, id);
    return null;
  }
  // Projecting the camera position would normalize a zero-length vector.
  const cameraDistance = hypot3(
    displayPosition.x - eye.x,
    displayPosition.y - eye.y,
    displayPosition.z - eye.z,
  );
  if (!Number.isFinite(cameraDistance) || cameraDistance === 0) {
    clearFocusTarget(ownerLayer, id);
    return null;
  }
  return publishFocusRect({
    ownerLayer,
    id,
    screen: query.project(displayPosition),
    cameraDistance,
    frameNumber: -1,
    widthPx,
    heightPx,
    params,
  });
}

/** Publish the focus rectangle around `screen`, or clear it when there is none. */
function publishFocusRect({
  ownerLayer,
  id,
  screen,
  cameraDistance,
  frameNumber,
  widthPx,
  heightPx,
  params,
}) {
  if (!screen || !Number.isFinite(screen.x) || !Number.isFinite(screen.y)) {
    clearFocusTarget(ownerLayer, id);
    return null;
  }
  const tuning = resolvedParams(params);
  const padding = tuning.paddingPx;
  const halfWidth = Math.max(1, widthPx) / 2;
  const halfHeight = Math.max(1, heightPx) / 2;
  const appeared = !_focusTarget;
  _focusTarget = {
    ownerLayer,
    id,
    screenRect: {
      left: screen.x - halfWidth - padding,
      top: screen.y - halfHeight - padding,
      right: screen.x + halfWidth + padding,
      bottom: screen.y + halfHeight + padding,
    },
    paddingPx: padding,
    cameraDistance,
    frameNumber,
  };
  if (appeared) {
    for (const listener of _focusAppearListeners) {
      try {
        listener();
      } catch (e) {
        console.warn('[focus] appear listener error:', e);
      }
    }
  }
  return _focusTarget;
}

const _focusAppearListeners = new Set();
let _wasSpotlightActive = isSpotlightActive();

subscribeSpotlight((state) => {
  const nowActive = Boolean(state?.active);
  const appeared = !_wasSpotlightActive && nowActive;
  _wasSpotlightActive = nowActive;
  if (appeared && !_focusTarget) {
    for (const listener of _focusAppearListeners) {
      try {
        listener();
      } catch (e) {
        console.warn('[focus] appear listener error:', e);
      }
    }
  }
});

/**
 * Notify on the null→set edge of the shared focus target. Consumers that
 * self-suspend their per-frame focus work (e.g. CCTV's projection loop) use
 * this single edge to re-arm; the set→null edge needs no event because the
 * consumer's own loop is still running through the relax tail and
 * self-stops via focusPassIsNeeded. (perf wave 1)
 * @param {() => void} listener Called when a focus target is published after none existed.
 * @returns {() => void} Unsubscribe.
 */
export function onFocusTargetAppear(listener) {
  _focusAppearListeners.add(listener);
  return () => _focusAppearListeners.delete(listener);
}

/**
 * Clear the focus only when the caller still owns it. This prevents idle
 * tracked-layer ticks from erasing a target just published by another layer.
 * @param {string} [ownerLayer]
 * @param {string|number|null} [id]
 */
export function clearFocusTarget(ownerLayer, id = null) {
  if (!_focusTarget) return;
  if (ownerLayer && _focusTarget.ownerLayer !== ownerLayer) return;
  if (id !== null && id !== undefined && _focusTarget.id !== id) return;
  _focusTarget = null;
}

/** @returns {object|null} The current shared focus target. */
export function getFocusTarget() {
  return _focusTarget;
}

/**
 * Pure spotlight emphasis decision for one contact sprite.
 * Returns `1` when spotlight is inactive for `layerId` or when the contact
 * matches the spotlight; returns `dimFloor` (default `0.25`) otherwise.
 *
 * @param {string} layerId
 * @param {string|number|null|undefined} entityId
 * @param {object|null} [record=null]
 * @param {Partial<typeof DEFAULT_FOCUS_DEEMPHASIS_PARAMS>} [params]
 * @returns {number}
 */
export function spotlightTargetEmphasis(
  layerId,
  entityId,
  record = null,
  params = undefined,
) {
  if (!hasLayerSpotlight(layerId)) return 1;
  if (isSpotlightMatch(layerId, entityId, record)) return 1;
  const tuning = resolvedParams(params);
  return clamp(tuning.dimFloor, 0.01, 1);
}

/**
 * Zero-allocation incremental spotlight alpha step for a contact sprite.
 * Smoothly eases non-matching contacts down to `dimFloor` (default `0.25`,
 * `300 ms` attack) while holding matched contacts at `1.0` and smoothly
 * releasing back to `1.0` (`600 ms` release) when spotlight clears or changes.
 *
 * @param {string} layerId
 * @param {string|number|null|undefined} entityId
 * @param {number} currentAlpha Current sprite emphasis alpha in `[dimFloor, 1]`.
 * @param {number} dtMs Elapsed milliseconds since the previous sample.
 * @param {object|null} [record=null] Optional live contact record for predicate fallback.
 * @param {Partial<typeof DEFAULT_FOCUS_DEEMPHASIS_PARAMS>} [params]
 * @returns {number} Next emphasis alpha in `[dimFloor, 1]`.
 */
export function spotlightSpriteAlpha(
  layerId,
  entityId,
  currentAlpha,
  dtMs,
  record = null,
  params = undefined,
) {
  const tuning = resolvedParams(params);
  const floor = clamp(tuning.dimFloor, 0.01, 1);
  const from = clamp(
    Number.isFinite(currentAlpha) ? currentAlpha : 1,
    floor,
    1,
  );
  const desired =
    hasLayerSpotlight(layerId) && !isSpotlightMatch(layerId, entityId, record)
      ? floor
      : 1;
  if (Math.abs(desired - from) < Number.EPSILON) return desired;
  const duration = desired < from ? tuning.attackMs : tuning.releaseMs;
  if (duration <= 0) return desired;
  const dt = Math.max(0, Number.isFinite(dtMs) ? dtMs : 0);
  const range = 1 - floor;
  if (range <= 0) return desired;
  const step = range * (dt / duration);
  return desired < from
    ? Math.max(desired, from - step)
    : Math.min(desired, from + step);
}

/**
 * Advance one sprite's persistent focus state. The caller owns the eventual
 * color write so focus can compose with freshness/horizon alpha at one site.
 * @param {*} sprite Stable billboard/point primitive identity, or the key in
 *   `input.focusStates` when one is given.
 * @param {object} input
 * @param {{x:number,y:number}|null} input.screenPosition
 * @param {number} input.cameraDistance
 * @param {number} input.nowMs
 * @param {object|null} [input.target]
 * @param {Partial<typeof DEFAULT_FOCUS_DEEMPHASIS_PARAMS>} [input.params]
 * @param {number} [input.spriteHalfWidthPx=0]
 * @param {number} [input.spriteHalfHeightPx=input.spriteHalfWidthPx]
 * @param {string|null} [input.layerId=null] Optional layer id for multi-entity spotlight de-emphasis.
 * @param {string|number|null} [input.entityId=null] Optional entity id for multi-entity spotlight matching.
 * @param {object|null} [input.record=null] Optional live contact record for spotlight predicate fallback.
 * @param {FocusStateStore|null} [input.focusStates=null] Where the state is
 *   kept, keyed by `sprite`; by default the module's WeakMap keyed by the
 *   sprite object.
 *
 * IMPORTANT: the returned object is a module-owned mutable singleton. Consume
 * every needed property before the next call; never retain it as a snapshot.
 * @returns {{factor:number, changed:boolean, transitioning:boolean,active:boolean,desired:number}}
 */
export function advanceSpriteFocus(
  sprite,
  {
    screenPosition,
    cameraDistance,
    nowMs,
    target = _focusTarget,
    params,
    spriteHalfWidthPx = 0,
    spriteHalfHeightPx = spriteHalfWidthPx,
    layerId = null,
    entityId = null,
    record = null,
    focusStates = null,
  },
) {
  const tuning = resolvedParams(params);
  const spotlightApplies = layerId !== null && hasLayerSpotlight(layerId);
  const states = focusStates ?? _spriteStates;
  let state = states.get(sprite);
  if (!state) {
    if (!target && !spotlightApplies) {
      _advanceResult.factor = 1;
      _advanceResult.changed = false;
      _advanceResult.transitioning = false;
      _advanceResult.active = false;
      _advanceResult.desired = 1;
      return _advanceResult;
    }
    if (states !== _spriteStates && typeof states.begin === 'function') {
      state = states.begin(sprite);
      state.factor = 1;
      state.desired = 1;
      state.transitionFrom = 1;
      state.transitionStartMs = nowMs;
      state.wasFarther = false;
    } else {
      state = {
        factor: 1,
        desired: 1,
        transitionFrom: 1,
        transitionStartMs: nowMs,
        wasFarther: false,
      };
      states.set(sprite, state);
    }
  }

  // First sample the OLD transition at this timestamp. If the desired state
  // changes, the new transition must begin at the value already on screen,
  // not the prior tick's stale anchor. This preserves progress during a
  // retarget and, paired with range hysteresis, prevents boundary chatter
  // from continually restarting at 1.0.
  const oldElapsedMs = Math.max(0, nowMs - state.transitionStartMs);
  const current = smoothFocusEmphasis(
    state.transitionFrom,
    state.desired,
    oldElapsedMs,
    tuning,
  );
  // focusTargetEmphasis, its numbers through _emphasisNumbers (no number
  // passed to the call or returned from it is boxed).
  const competing = state.desired < 1;
  _emphasisNumbers[0] =
    typeof cameraDistance === 'number' ? cameraDistance : NaN;
  _emphasisNumbers[1] =
    typeof spriteHalfWidthPx === 'number' ? spriteHalfWidthPx : NaN;
  _emphasisNumbers[2] =
    typeof spriteHalfHeightPx === 'number' ? spriteHalfHeightPx : NaN;
  targetEmphasisOfNumbers(
    screenPosition,
    target,
    tuning,
    competing,
    state.wasFarther,
  );
  const targetDesired = _emphasisNumbers[3];
  const spotlightDesired = spotlightApplies
    ? isSpotlightMatch(layerId, entityId, record)
      ? 1
      : clamp(tuning.dimFloor, 0.01, 1)
    : 1;
  const desired =
    targetDesired < spotlightDesired ? targetDesired : spotlightDesired;
  if (desired !== state.desired) {
    state.transitionFrom = current;
    state.transitionStartMs = nowMs;
    state.desired = desired;
  }
  const elapsedMs = Math.max(0, nowMs - state.transitionStartMs);
  const next = smoothFocusEmphasis(
    state.transitionFrom,
    desired,
    elapsedMs,
    tuning,
  );
  const changed = Math.abs(next - state.factor) > tuning.writeEpsilon;
  state.factor = next;
  state.desired = desired;
  state.wasFarther =
    Boolean(target) &&
    tuning.nearerBehavior !== 'dim' &&
    Math.abs(targetDesired - tuning.dimFloor) <= tuning.writeEpsilon;
  const transitioning = Math.abs(next - desired) > tuning.writeEpsilon;
  const active = Math.abs(next - 1) > tuning.writeEpsilon;

  if (!target && !spotlightApplies && !transitioning && next === 1)
    states.delete(sprite);
  _advanceResult.factor = next;
  _advanceResult.changed = changed;
  _advanceResult.transitioning = transitioning;
  _advanceResult.active = active;
  _advanceResult.desired = desired;
  return _advanceResult;
}

/**
 * A gated consumer must keep ticking until every previously dimmed sprite has
 * returned to identity, even when no target remains.
 * @param {object|null} target
 * @param {number} activeCount Count of emphasis factors outside the 1.0 deadband.
 * @param {string} [layerId] Optional layer id to scope the active-spotlight check.
 * @returns {boolean}
 */
export function focusPassIsNeeded(target, activeCount, layerId) {
  return (
    (target !== null && target !== undefined) ||
    (Number.isFinite(activeCount) && activeCount > 0) ||
    (layerId !== undefined ? hasLayerSpotlight(layerId) : isSpotlightActive())
  );
}

/**
 * Match Cesium's shader-side NearFarScalar interpolation for rendered extents.
 * Cesium interpolates against squared camera distance with a 0.2 exponent.
 * @param {{near:number,nearValue:number,far:number,farValue:number}|null} scalar
 * @param {number} cameraDistanceM
 * @returns {number}
 */
export function nearFarScalarValueAtDistance(scalar, cameraDistanceM) {
  if (!scalar || !Number.isFinite(cameraDistanceM)) return 1;
  const nearSq = scalar.near * scalar.near;
  const farSq = scalar.far * scalar.far;
  if (!Number.isFinite(nearSq) || !Number.isFinite(farSq) || farSq <= nearSq)
    return 1;
  const rawT = (cameraDistanceM * cameraDistanceM - nearSq) / (farSq - nearSq);
  const t = Math.pow(clamp(rawT, 0, 1), 0.2);
  return scalar.nearValue + (scalar.farValue - scalar.nearValue) * t;
}

/** Shared virtual time used only by the DEV evidence seam. */
let _focusEvidenceNowMs = null;

/** Resolve production time unless deterministic evidence capture owns it. */
export function focusNowMs(productionNowMs) {
  return _focusEvidenceNowMs ?? productionNowMs;
}

/** Set deterministic evidence time; called only through development seams. */
export function setFocusEvidenceNowMs(nowMs) {
  _focusEvidenceNowMs = Number.isFinite(nowMs) ? nowMs : null;
  return _focusEvidenceNowMs;
}

/** Advance deterministic evidence time without consulting a wall clock. */
export function advanceFocusEvidenceNowMs(deltaMs) {
  if (_focusEvidenceNowMs === null) return null;
  _focusEvidenceNowMs += Math.max(0, Number.isFinite(deltaMs) ? deltaMs : 0);
  return _focusEvidenceNowMs;
}

/**
 * True when a sprite holds no dimming state, or has settled at full emphasis
 * with nothing pending. Advancing such a sprite without a screen position (a
 * hidden sprite) changes neither its state nor its alpha, so a layer pass may
 * skip it.
 * @param {*} sprite The sprite, or its key in `states` when one is given.
 * @param {FocusStateStore|null} [states] The store `advanceSpriteFocus` was
 *   given; by default the module's WeakMap.
 * @returns {boolean}
 */
export function spriteFocusAtRest(sprite, states) {
  const state = (states ?? _spriteStates).get(sprite);
  return (
    !state || (state.factor === 1 && state.desired === 1 && !state.wasFarther)
  );
}

/**
 * Forget state when a primitive is removed from its owning collection.
 * @param {*} sprite The sprite, or its key in `states` when one is given
 *   (any key, 0 included).
 * @param {FocusStateStore|null} [states] The store `advanceSpriteFocus` was
 *   given; by default the module's WeakMap.
 */
export function forgetSpriteFocus(sprite, states) {
  if (states) states.delete(sprite);
  else if (sprite) _spriteStates.delete(sprite);
}

/**
 * Deadband predicate shared by consumers' final alpha write sites.
 * @param {number} currentAlpha
 * @param {number} nextAlpha
 * @param {Partial<typeof DEFAULT_FOCUS_DEEMPHASIS_PARAMS>} [params]
 * @returns {boolean}
 */
export function focusAlphaNeedsWrite(currentAlpha, nextAlpha, params) {
  const tuning = resolvedParams(params);
  return (
    !Number.isFinite(currentAlpha) ||
    Math.abs(currentAlpha - nextAlpha) > tuning.writeEpsilon
  );
}
