import { isPickedWorldPosition } from '../data/scenePick.js';
import { t } from '../i18n/index.js';
import {
  followedOf,
  followedPosition,
  isFollowing,
  onFollowChanged,
} from '../data/followed.js';
import {
  clamp,
  eastNorthUp,
  inverseFramePoint,
  magnitude,
  negativePiToPi,
  toDegrees,
  toRadians,
  TWO_PI,
  zeroToTwoPi,
} from '../geo/index.js';
import {
  canvasOf,
  findCamera,
  findFrame,
  findQuery,
  rendererOf,
} from '../render/rendererOf.js';
import { ownCameraPose, placeFollowEye } from './shareFollow.js';

function trackedTarget(viewer) {
  // The visual's sample first: sampling a flight CallbackProperty twice can
  // advance dead reckoning ahead of the displayed aircraft.
  return followedPosition(viewer, followedOf(viewer));
}

export const OBLIQUE_PITCH = toRadians(-35);
export const STRAIGHT_DOWN_PITCH = toRadians(-89);
const OBLIQUE_THRESHOLD = toRadians(-60);
const FREE_POLAR_LAT_DEG = 86;
const NORTH_ALIGNED_RAD = 1e-4;
const NORTH_RESTORE_RAD = 1e-3;
const HEADING_DEG_EPSILON = 1e-4;
const EPSILON10 = 1e-10;
export const COMPASS_SNAP_DURATION_MS = 350;
export const BLOCKED_PULSE_DURATION_MS = 600;
export const NORTH_LOCK_STORAGE_KEY = 'gev:north-locked';
export const NORTH_LOCK_BLOCKED_EVENT = 'gev:north-lock-blocked';

function readSavedNorthLock() {
  try {
    return globalThis.localStorage?.getItem(NORTH_LOCK_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeSavedNorthLock(locked) {
  try {
    if (locked) globalThis.localStorage?.setItem(NORTH_LOCK_STORAGE_KEY, '1');
    else globalThis.localStorage?.removeItem(NORTH_LOCK_STORAGE_KEY);
  } catch {
    // Storage unavailable (private mode or non-browser test): keep in-memory only.
  }
}

/** Whether an explicit heading in degrees is meaningfully away from North. */
export function hasExplicitNonZeroHeading(headingDeg) {
  if (!Number.isFinite(headingDeg)) return false;
  const wrapped = ((((headingDeg + 180) % 360) + 360) % 360) - 180;
  return Math.abs(wrapped) > HEADING_DEG_EPSILON;
}

function prefersReducedMotion() {
  try {
    return Boolean(
      globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)')
        ?.matches,
    );
  } catch {
    return false;
  }
}

function normalizedHeading(heading) {
  const wrapped = zeroToTwoPi(Number.isFinite(heading) ? heading : 0);
  return Math.abs(wrapped - TWO_PI) < EPSILON10 ? 0 : wrapped;
}

/** The camera port's pose, or null when there is none to read. */
function poseOf(camera) {
  try {
    return camera?.pose() ?? null;
  } catch {
    return null;
  }
}

/** Cubic ease in and out, 0..1 to 0..1. */
function cubicInOut(k) {
  if (k < 0.5) return 4 * k * k * k;
  const f = 2 * k - 2;
  return 0.5 * f * f * f + 1;
}

/** Return the world position under the center of the canvas, when available. */
export function pickViewTarget(viewer) {
  const query = findQuery(viewer);
  const canvas = canvasOf(viewer);
  if (!query || !canvas) return null;
  const width = canvas.clientWidth || canvas.width || 0;
  const height = canvas.clientHeight || canvas.height || 0;
  if (!width || !height) return null;
  const x = width / 2;
  const y = height / 2;
  const attempt = (pick) => {
    try {
      return pick();
    } catch {
      return null;
    }
  };
  // Depth first: what is drawn under the centre, tiles included.
  let target = attempt(() => query.pickPosition(x, y));
  // Terrain before the ellipsoid: the globe pick intersects the rendered
  // surface, so over keyless elevated terrain it returns the ground the
  // operator is looking at. The ellipsoid answers with sea level, which on a
  // plateau sits far below the view and would swing the camera on every tilt.
  if (!isPickedWorldPosition(target))
    target = attempt(() => query.pickGlobe(query.pickRay(x, y)));
  if (!isPickedWorldPosition(target))
    target = attempt(() => query.pickEllipsoid(x, y));
  return isPickedWorldPosition(target) ? target : null;
}

/** Describe the camera as an orbit around the current viewport center. */
export function readCameraTargetFrame(viewer) {
  const camera = findCamera(viewer);
  const pose = poseOf(camera) && ownCameraPose(camera);
  const target = isFollowing(viewer)
    ? trackedTarget(viewer)
    : pickViewTarget(viewer);
  if (!pose || !target || !isPickedWorldPosition(pose.position)) return null;

  const localOffset = inverseFramePoint(eastNorthUp(target), pose.position);
  const range = magnitude(localOffset);
  if (!Number.isFinite(range) || range < 1) return null;

  const pitch = -Math.asin(clamp(localOffset.z / range, -1, 1));
  // A lookAt camera sits at range * (-sin h cos p, -cos h cos p, -sin p) in
  // the target's east-north-up frame, so recovering h means negating BOTH
  // horizontal components. Negating only the north one reads every heading
  // as its mirror image (30 deg comes back as 330), which would make north-up
  // rotate the wrong way from three quarters of the compass.
  const targetHeading = Math.atan2(-localOffset.x, -localOffset.y);
  const heading = normalizedHeading(
    pitch < toRadians(-88.5) ? pose.heading : targetHeading,
  );
  return { target, range, heading, pitch };
}

/** Apply an orbit frame, then return the camera to the world frame. */
export function setCameraTargetFrame(viewer, frame) {
  const camera = findCamera(viewer);
  if (!camera || !frame?.target || !Number.isFinite(frame.range)) return false;
  const offset = {
    heading: normalizedHeading(frame.heading),
    pitch: frame.pitch,
    range: frame.range,
  };
  try {
    // Following keeps the follow's own frame (satellite frames included):
    // its next update carries the new offset along with the target.
    if (isFollowing(viewer))
      return placeFollowEye(viewer, frame.target, offset);
    camera.lookAt(frame.target, offset);
    const pose = camera.pose();
    camera.release();
    if (pose?.position && pose.direction && pose.up)
      camera.setView({
        destination: pose.position,
        orientation: { direction: pose.direction, up: pose.up },
      });
    return true;
  } catch {
    return false;
  }
}

/** Apply an in-place heading/pitch view when no ground target sits at center. */
function setInPlaceHeading(viewer, position, heading, pitch) {
  const camera = findCamera(viewer);
  if (
    !camera ||
    !isPickedWorldPosition(position) ||
    !Number.isFinite(heading) ||
    !Number.isFinite(pitch)
  )
    return false;
  try {
    camera.setView({
      destination: position,
      orientation: {
        heading: normalizedHeading(heading),
        pitch,
        roll: 0,
      },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether the map reads as tilted, from the orbit frame.
 *
 * This is the quantity the toggle commands, so it is the only one the button
 * may show. The camera's OWN pitch is a different angle: at a few kilometres
 * the two agree to 0.02 degrees, but from the full-globe view they are tens of
 * degrees apart, because the point under the middle of the screen is most of a
 * hemisphere away. Reading the camera's pitch there made the toggle choose
 * oblique twice in a row — commanded oblique, camera pitch came back near -77,
 * still "not tilted", tilt again.
 *
 * @param {{pitch: number}|null} frame From {@link readCameraTargetFrame}.
 */
function frameIsTilted(frame) {
  const pitch = Number(frame?.pitch);
  return Number.isFinite(pitch) ? pitch > OBLIQUE_THRESHOLD : false;
}

function headingDegrees(viewer) {
  return toDegrees(normalizedHeading(poseOf(findCamera(viewer))?.heading));
}

/** Ease an orbit without handing off the entity that owns the follow camera. */
export function createCameraOrientationAnimator(
  viewer,
  { now = () => performance.now(), duration = 650 } = {},
) {
  let remove = null;
  let pending = null;
  let activeCancel = null;
  let applying = false;

  const runOwn = (fn) => {
    applying = true;
    try {
      return fn();
    } finally {
      applying = false;
    }
  };

  const stop = (notifyCancel) => {
    const onCancel = activeCancel;
    remove?.();
    remove = null;
    pending = null;
    activeCancel = null;
    if (notifyCancel) onCancel?.();
  };
  const cancel = () => stop(true);

  function animate(
    frame,
    destination,
    { onComplete, onCancel, duration: overrideDuration } = {},
  ) {
    cancel();
    const effectiveDuration =
      typeof overrideDuration === 'number' ? overrideDuration : duration;
    const frames = findFrame(viewer);
    if (!frames || effectiveDuration <= 0) {
      const ok = runOwn(() =>
        setCameraTargetFrame(viewer, { ...frame, ...destination }),
      );
      if (ok) onComplete?.();
      return ok;
    }
    const followed = followedOf(viewer);
    pending = destination;
    activeCancel = onCancel ?? null;
    const start = now();
    const headingDelta = negativePiToPi(destination.heading - frame.heading);
    remove = frames.on('preUpdate', () => {
      if (viewer.isDestroyed?.() || followedOf(viewer) !== followed) {
        cancel();
        return;
      }
      const progress = clamp((now() - start) / effectiveDuration, 0, 1);
      const eased = cubicInOut(progress);
      const target = followed ? trackedTarget(viewer) : frame.target;
      if (
        !isPickedWorldPosition(target) ||
        !runOwn(() =>
          setCameraTargetFrame(viewer, {
            ...frame,
            target,
            heading: frame.heading + headingDelta * eased,
            pitch: (1 - eased) * frame.pitch + eased * destination.pitch,
          }),
        )
      ) {
        cancel();
        return;
      }
      if (progress === 1) {
        stop(false);
        onComplete?.();
      }
    });
    frames.requestRender('camera-orientation');
    return true;
  }

  function animateInPlace(
    destinationHeading,
    { onComplete, onCancel, duration: overrideDuration } = {},
  ) {
    cancel();
    const pose = poseOf(findCamera(viewer));
    if (
      !pose ||
      !isPickedWorldPosition(pose.position) ||
      !Number.isFinite(pose.heading) ||
      !Number.isFinite(pose.pitch)
    )
      return false;
    const effectiveDuration =
      typeof overrideDuration === 'number' ? overrideDuration : duration;
    const frames = findFrame(viewer);
    const startHeading = normalizedHeading(pose.heading);
    const targetHeading = normalizedHeading(destinationHeading);
    if (!frames || effectiveDuration <= 0) {
      const ok = runOwn(() =>
        setInPlaceHeading(viewer, pose.position, targetHeading, pose.pitch),
      );
      if (ok) onComplete?.();
      return ok;
    }
    const followed = followedOf(viewer);
    pending = { heading: targetHeading, pitch: pose.pitch };
    activeCancel = onCancel ?? null;
    const start = now();
    const headingDelta = negativePiToPi(targetHeading - startHeading);
    const startPosition = { ...pose.position };
    const startPitch = pose.pitch;
    remove = frames.on('preUpdate', () => {
      if (viewer.isDestroyed?.() || followedOf(viewer) !== followed) {
        cancel();
        return;
      }
      const progress = clamp((now() - start) / effectiveDuration, 0, 1);
      const eased = cubicInOut(progress);
      if (
        !runOwn(() =>
          setInPlaceHeading(
            viewer,
            startPosition,
            startHeading + headingDelta * eased,
            startPitch,
          ),
        )
      ) {
        cancel();
        return;
      }
      if (progress === 1) {
        stop(false);
        onComplete?.();
      }
    });
    frames.requestRender('camera-orientation');
    return true;
  }

  return {
    animate,
    animateInPlace,
    cancel,
    get applying() {
      return applying;
    },
    get destination() {
      return pending;
    },
  };
}

/**
 * Answer the map-orientation actions (tilt, north-up, north-lock toggle) and
 * publish the state their buttons show: whether the map is tilted, the
 * camera's whole-degree heading, and (when the renderer supports `northLock`)
 * whether north-lock is engaged.
 */
export function bindCameraOrientationControls({
  viewer,
  publish,
  runNavigation,
  showToast,
  now,
  duration,
}) {
  const removers = [];
  let destroyed = false;
  // The tilt state is the one thing here that costs a depth read of the middle
  // of the screen: 4 ms median and up to 12 ms, measured on this machine. It is
  // therefore held between refreshes rather than recomputed per frame.
  let tilted = false;
  const animator = createCameraOrientationAnimator(viewer, {
    ...(now ? { now } : {}),
    ...(typeof duration === 'number' ? { duration } : {}),
  });

  const camera = findCamera(viewer);
  const controls = camera?.controls ?? null;
  const renderer = rendererOf(viewer);
  const northLockSupported = Boolean(
    controls &&
    'northLocked' in controls &&
    (!renderer?.capabilities || renderer.capabilities.has('northLock')),
  );
  // Explore starts unlocked by default unless the user previously locked north.
  let preferredLocked = northLockSupported && readSavedNorthLock();
  const yieldHolds = new Map();
  let holdSeq = 0;
  let relocking = false;
  let snappingToNorth = false;
  let autoRestoring = false;
  let pendingRestore = false;
  let restoreSeq = 0;
  let appliedToControls = false;
  let blockedPulse = false;
  let blockedPulseTimer = null;

  const isYielded = () => yieldHolds.size > 0;
  const hasNonFollowYield = () => {
    for (const reason of yieldHolds.values()) {
      if (reason !== 'follow') return true;
    }
    return false;
  };
  const cancelPendingRestore = () => {
    restoreSeq += 1;
    pendingRestore = false;
  };
  const clearBlockedPulse = () => {
    if (blockedPulseTimer !== null) {
      globalThis.clearTimeout?.(blockedPulseTimer);
      blockedPulseTimer = null;
    }
    blockedPulse = false;
  };
  const triggerBlockedPulse = () => {
    if (destroyed || !effectiveNorthLocked()) return;
    if (blockedPulseTimer !== null) {
      globalThis.clearTimeout?.(blockedPulseTimer);
      blockedPulseTimer = null;
    }
    blockedPulse = true;
    sync();
    blockedPulseTimer =
      globalThis.setTimeout?.(() => {
        blockedPulseTimer = null;
        if (destroyed) return;
        blockedPulse = false;
        sync();
      }, BLOCKED_PULSE_DURATION_MS) ?? null;
  };

  function applyLockToControls() {
    if (!northLockSupported || destroyed) return;
    const shouldLock =
      preferredLocked && !isYielded() && !relocking && !pendingRestore;
    if (controls.northLocked !== shouldLock) controls.northLocked = shouldLock;
    appliedToControls = shouldLock;
  }

  function effectiveNorthLocked() {
    if (!northLockSupported) return undefined;
    return Boolean(
      preferredLocked &&
      !isYielded() &&
      !relocking &&
      !pendingRestore &&
      controls.northLocked === true,
    );
  }

  function inPolarZone() {
    const lat = poseOf(findCamera(viewer))?.lat;
    return Number.isFinite(lat) && Math.abs(lat) >= FREE_POLAR_LAT_DEG;
  }

  function headingOffsetRad() {
    const heading = poseOf(findCamera(viewer))?.heading;
    return Number.isFinite(heading) ? Math.abs(negativePiToPi(heading)) : null;
  }

  /** Recompute the tilt state exactly, paying for one pick. */
  const refreshTilt = () => {
    if (destroyed) return;
    tilted = frameIsTilted(readCameraTargetFrame(viewer));
    sync();
  };

  /**
   * Publish the controls' state.
   *
   * The compass needle reads the camera's own bearing, which costs nothing, so
   * this can run on every rendered frame.
   */
  function sync() {
    if (destroyed) return;
    // Detect controller-initiated unlock (e.g. crossing into the free polar region).
    if (
      northLockSupported &&
      appliedToControls &&
      preferredLocked &&
      !isYielded() &&
      !relocking &&
      !pendingRestore &&
      controls.northLocked === false
    ) {
      preferredLocked = false;
      appliedToControls = false;
    }
    const next = {
      tilted,
      heading: Math.round(headingDegrees(viewer)) % 360,
      ...(northLockSupported
        ? {
            northLocked: effectiveNorthLocked(),
            blockedPulse: Boolean(blockedPulse && effectiveNorthLocked()),
          }
        : {}),
    };
    publish?.(next);
  }

  function tilt() {
    if (destroyed) return;
    const pending = animator.destination;
    const result = runNavigation('camera', () => {
      const frame = readCameraTargetFrame(viewer);
      if (!frame) return false;
      const nextTilted = !frameIsTilted(pending || frame);
      const pitch = nextTilted ? OBLIQUE_PITCH : STRAIGHT_DOWN_PITCH;
      return animator.animate(frame, {
        heading: pending?.heading ?? frame.heading,
        pitch,
      })
        ? { tilted: nextTilted, pitch }
        : false;
    });
    if (result) {
      showToast?.(result.tilted ? t('Tilted view') : t('Straight-down view'));
      // The action reports the state it just commanded, so the button can
      // follow it without a second pick.
      tilted = result.tilted;
    }
    sync();
  }

  /**
   * Snap heading smoothly to geographic North, optionally latching north-lock
   * only once the snap completes (never locking if cancelled or refused).
   */
  function snapNorth({
    toast = null,
    toastOnComplete = false,
    lockOnComplete = false,
    persistOnComplete = false,
    unlockOnCancel = false,
    allowInPlaceFallback = false,
    durationMs = undefined,
    markSnapping = false,
  } = {}) {
    if (destroyed) return false;
    cancelPendingRestore();
    const pending = animator.destination;
    const overrideDuration = prefersReducedMotion()
      ? 0
      : typeof durationMs === 'number'
        ? durationMs
        : undefined;
    const result = runNavigation('camera', () => {
      const frame = readCameraTargetFrame(viewer);
      const finishLock = () => {
        relocking = false;
        snappingToNorth = false;
        autoRestoring = false;
        if (lockOnComplete && !destroyed) {
          preferredLocked = true;
          if (persistOnComplete) writeSavedNorthLock(true);
          applyLockToControls();
        }
        if (toastOnComplete && toast && !destroyed) showToast?.(toast);
        sync();
      };
      const cancelLock = () => {
        relocking = false;
        snappingToNorth = false;
        autoRestoring = false;
        if (unlockOnCancel && !destroyed) {
          preferredLocked = false;
          applyLockToControls();
        }
        sync();
      };
      if (frame) {
        const headingOff = Math.abs(negativePiToPi(frame.heading));
        const pitch = pending?.pitch ?? frame.pitch;
        const pitchOff = Math.abs(pitch - frame.pitch);
        if (headingOff < NORTH_ALIGNED_RAD && pitchOff < 1e-4 && !pending) {
          finishLock();
          return true;
        }
        if (markSnapping) snappingToNorth = true;
        if (lockOnComplete && northLockSupported) {
          relocking = true;
          autoRestoring = false;
          if (controls.northLocked) controls.northLocked = false;
          appliedToControls = false;
        }
        const started = animator.animate(
          frame,
          { heading: 0, pitch },
          {
            duration: overrideDuration,
            onComplete: finishLock,
            onCancel: cancelLock,
          },
        );
        if (!started) {
          relocking = false;
          snappingToNorth = false;
          return false;
        }
        return true;
      }
      if (!allowInPlaceFallback) return false;
      // Missing ground target (looking into sky/space): rotate heading in place
      // rather than leaving a locked icon over a non-north view.
      const offset = headingOffsetRad();
      if (offset === null) return false;
      if (offset < NORTH_ALIGNED_RAD && !pending) {
        finishLock();
        return true;
      }
      if (markSnapping) snappingToNorth = true;
      if (lockOnComplete && northLockSupported) {
        relocking = true;
        autoRestoring = false;
        if (controls.northLocked) controls.northLocked = false;
        appliedToControls = false;
      }
      const started = animator.animateInPlace(0, {
        duration: overrideDuration,
        onComplete: finishLock,
        onCancel: cancelLock,
      });
      if (!started) {
        relocking = false;
        snappingToNorth = false;
        return false;
      }
      return true;
    });
    if (result && toast && !toastOnComplete) showToast?.(toast);
    sync();
    return Boolean(result);
  }

  /** Strictly one-shot North up (omnibar, voice, N shortcut): never auto-latches lock. */
  function northUp() {
    if (destroyed) return;
    snapNorth({
      toast: t('North up'),
      lockOnComplete: false,
    });
  }

  /**
   * Single-click 3-state compass button (#north-up-view), evaluated at click time:
   * - State C (locked): unlock free rotation.
   * - State A (unlocked + rotated at click time): ease smoothly to North (350ms) and stay unlocked;
   *   ignore clicks while the 350ms snap is in flight so fast double-clicks cannot lock.
   * - State B (unlocked + already North-up at click time): lock North immediately.
   */
  function toggleNorthLock() {
    if (destroyed) return;
    if (!northLockSupported) {
      northUp();
      return;
    }
    if (hasNonFollowYield()) return;
    if (snappingToNorth) return;
    if (effectiveNorthLocked() || relocking) {
      cancelPendingRestore();
      clearBlockedPulse();
      relocking = false;
      snappingToNorth = false;
      autoRestoring = false;
      animator.cancel();
      preferredLocked = false;
      writeSavedNorthLock(false);
      applyLockToControls();
      showToast?.(t('Rotation unlocked'));
      sync();
      return;
    }
    if (isFollowing(viewer)) {
      // Preserve follow ownership while aligning north (one-shot).
      northUp();
      return;
    }
    const alignedAtClick = Math.round(headingDegrees(viewer)) % 360 === 0;
    if (alignedAtClick) {
      // State B: already north-up at click time -> lock immediately (snapping any sub-0.5° residual).
      snapNorth({
        toast: t('North locked'),
        toastOnComplete: true,
        lockOnComplete: true,
        persistOnComplete: true,
        allowInPlaceFallback: true,
        durationMs: 0,
      });
      return;
    }
    // State A: unlocked and rotated -> ease smoothly to North (350ms) and stay unlocked.
    snapNorth({
      toast: t('North up'),
      lockOnComplete: false,
      allowInPlaceFallback: true,
      durationMs:
        typeof duration === 'number' ? duration : COMPASS_SNAP_DURATION_MS,
      markSnapping: true,
    });
  }

  /** Direct lock/unlock toggle for Shift+N keyboard shortcut. */
  function toggleNorthLockDirect() {
    if (destroyed || !northLockSupported) return;
    if (hasNonFollowYield() || isFollowing(viewer)) return;
    if (effectiveNorthLocked() || relocking) {
      cancelPendingRestore();
      clearBlockedPulse();
      relocking = false;
      snappingToNorth = false;
      autoRestoring = false;
      animator.cancel();
      preferredLocked = false;
      writeSavedNorthLock(false);
      applyLockToControls();
      showToast?.(t('Rotation unlocked'));
      sync();
      return;
    }
    snapNorth({
      toast: t('North locked'),
      toastOnComplete: true,
      lockOnComplete: true,
      persistOnComplete: true,
      allowInPlaceFallback: true,
      durationMs:
        typeof duration === 'number' ? duration : COMPASS_SNAP_DURATION_MS,
    });
  }

  /** Unlock Explore north-lock (e.g., restored share link with explicit non-zero heading). */
  function unlockNorthLock({ ifNotYielded = false } = {}) {
    if (destroyed || !northLockSupported) return;
    if (ifNotYielded && isYielded()) return;
    cancelPendingRestore();
    clearBlockedPulse();
    if (relocking || snappingToNorth) {
      relocking = false;
      snappingToNorth = false;
      autoRestoring = false;
      animator.cancel();
    }
    preferredLocked = false;
    applyLockToControls();
    sync();
  }

  /**
   * Deferred restore after a yielded mode leaves a non-north bearing: runs in a
   * microtask without claiming a new navigation generation so synchronous
   * handoffs (share link, Cockpit entry, replacement flights) keep authority
   * and preserve `preferredLocked`.
   */
  function scheduleYieldRestore() {
    const seq = ++restoreSeq;
    pendingRestore = true;
    queueMicrotask(() => {
      if (destroyed || seq !== restoreSeq) return;
      pendingRestore = false;
      const cam = findCamera(viewer);
      const bodyEl = globalThis.document?.body;
      if (
        !preferredLocked ||
        isYielded() ||
        isFollowing(viewer) ||
        bodyEl?.classList?.contains('cockpit-mode') ||
        bodyEl?.classList?.contains('scene-playback-mode') ||
        controls.enabled === false
      ) {
        sync();
        return;
      }
      if (cam?.flying) {
        // Another flight owns the camera; re-arm north-lock without disturbing it.
        applyLockToControls();
        sync();
        return;
      }
      if (inPolarZone()) {
        preferredLocked = false;
        applyLockToControls();
        sync();
        return;
      }
      const offset = headingOffsetRad();
      if (offset === null || offset <= NORTH_RESTORE_RAD) {
        applyLockToControls();
        sync();
        return;
      }
      const overrideDuration = prefersReducedMotion() ? 0 : undefined;
      const finishRestore = () => {
        relocking = false;
        autoRestoring = false;
        if (!destroyed && !isYielded() && preferredLocked)
          applyLockToControls();
        sync();
      };
      const cancelRestore = () => {
        relocking = false;
        autoRestoring = false;
        sync();
      };
      relocking = true;
      autoRestoring = true;
      if (controls.northLocked) controls.northLocked = false;
      appliedToControls = false;
      const frame = readCameraTargetFrame(viewer);
      const started = frame
        ? animator.animate(
            frame,
            { heading: 0, pitch: frame.pitch },
            {
              duration: overrideDuration,
              onComplete: finishRestore,
              onCancel: cancelRestore,
            },
          )
        : animator.animateInPlace(0, {
            duration: overrideDuration,
            onComplete: finishRestore,
            onCancel: cancelRestore,
          });
      if (!started) {
        relocking = false;
        autoRestoring = false;
        preferredLocked = false;
        applyLockToControls();
      }
      sync();
    });
  }

  /**
   * Temporarily suspend north-lock while another owner drives the camera
   * (follow, cockpit, scene playback, Auto-Tour, Stories). Counted holds;
   * releasing the last hold restores Explore's saved preference.
   */
  function suspendNorthLock(reason) {
    const key = ++holdSeq;
    yieldHolds.set(key, String(reason));
    if (yieldHolds.size === 1) {
      cancelPendingRestore();
      clearBlockedPulse();
      if (relocking || snappingToNorth) {
        relocking = false;
        snappingToNorth = false;
        autoRestoring = false;
        animator.cancel();
      }
      if (northLockSupported && controls.northLocked)
        controls.northLocked = false;
      appliedToControls = false;
      sync();
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      yieldHolds.delete(key);
      if (yieldHolds.size > 0 || destroyed || !northLockSupported) return;
      if (preferredLocked) {
        if (inPolarZone()) {
          preferredLocked = false;
          applyLockToControls();
        } else {
          const offset = headingOffsetRad();
          if (offset !== null && offset > NORTH_RESTORE_RAD) {
            scheduleYieldRestore();
          } else {
            applyLockToControls();
          }
        }
      }
      sync();
    };
  }

  // Automatic yields for Core-owned camera modes (Follow, Cockpit, Scene playback).
  let releaseFollowHold = null;
  const syncFollowYield = () => {
    if (isFollowing(viewer)) {
      releaseFollowHold ??= suspendNorthLock('follow');
    } else if (releaseFollowHold) {
      const release = releaseFollowHold;
      releaseFollowHold = null;
      release();
    }
  };

  let releaseCockpitHold = null;
  const syncCockpitYield = (active) => {
    if (active) {
      releaseCockpitHold ??= suspendNorthLock('cockpit');
    } else if (releaseCockpitHold) {
      const release = releaseCockpitHold;
      releaseCockpitHold = null;
      release();
    }
  };

  let releaseSceneHold = null;
  const syncSceneYield = (active) => {
    if (active) {
      releaseSceneHold ??= suspendNorthLock('scene-playback');
    } else if (releaseSceneHold) {
      const release = releaseSceneHold;
      releaseSceneHold = null;
      release();
    }
  };

  const subscribe = (remove) => {
    if (typeof remove === 'function') removers.push(remove);
  };
  // The needle follows every frame the scene draws. The camera's `changed`
  // is NOT enough: it only fires past its threshold, so a rotation of a few
  // degrees leaves the needle pointing at the old bearing.
  subscribe(findFrame(viewer)?.on('preRender', sync));
  // The exact tilt state is refreshed once per gesture, not once per frame —
  // moveEnd fires when the camera stops, which is where the pick is affordable.
  subscribe(findCamera(viewer)?.on('moveEnd', refreshTilt));
  if (viewer) {
    removers.push(
      onFollowChanged(viewer, () => {
        animator.cancel();
        syncFollowYield();
      }),
    );
  }
  if (typeof globalThis.window?.addEventListener === 'function') {
    const onCockpitMode = (event) =>
      syncCockpitYield(Boolean(event?.detail?.active));
    globalThis.window.addEventListener(
      'gev:cockpit-mode-changed',
      onCockpitMode,
    );
    removers.push(() =>
      globalThis.window.removeEventListener(
        'gev:cockpit-mode-changed',
        onCockpitMode,
      ),
    );
    globalThis.window.addEventListener(
      NORTH_LOCK_BLOCKED_EVENT,
      triggerBlockedPulse,
    );
    removers.push(() =>
      globalThis.window.removeEventListener(
        NORTH_LOCK_BLOCKED_EVENT,
        triggerBlockedPulse,
      ),
    );
  }
  const body = globalThis.document?.body;
  if (body?.classList) {
    syncCockpitYield(body.classList.contains('cockpit-mode'));
    syncSceneYield(body.classList.contains('scene-playback-mode'));
    if (typeof globalThis.MutationObserver === 'function') {
      const observer = new globalThis.MutationObserver(() => {
        syncCockpitYield(body.classList.contains('cockpit-mode'));
        syncSceneYield(body.classList.contains('scene-playback-mode'));
      });
      observer.observe(body, {
        attributes: true,
        attributeFilter: ['class'],
      });
      removers.push(() => observer.disconnect());
    }
  }
  // External camera commands (flights, share links, search) cancel any
  // automatic yield-restore ease without wiping the user's lock preference,
  // and re-arm controls.northLocked once the command places the camera.
  subscribe(
    camera?.onCommand?.(() => {
      if (animator.applying) return;
      const hadPending = pendingRestore;
      const wasAutoRestoring = autoRestoring;
      cancelPendingRestore();
      if (wasAutoRestoring) {
        relocking = false;
        autoRestoring = false;
        animator.cancel();
      }
      if (
        (hadPending || wasAutoRestoring) &&
        !destroyed &&
        !isYielded() &&
        preferredLocked
      ) {
        queueMicrotask(() => {
          if (
            destroyed ||
            isYielded() ||
            !preferredLocked ||
            relocking ||
            pendingRestore
          )
            return;
          if (inPolarZone()) {
            preferredLocked = false;
            applyLockToControls();
          } else {
            applyLockToControls();
          }
          sync();
        });
      }
      sync();
    }),
  );
  const onUserInterrupt = () => {
    const wasAutoRestoring = autoRestoring || pendingRestore;
    cancelPendingRestore();
    animator.cancel();
    if (wasAutoRestoring && !destroyed && northLockSupported && !isYielded()) {
      preferredLocked = false;
      applyLockToControls();
      sync();
    }
  };
  for (const type of ['pointerdown', 'wheel']) {
    const canvas = canvasOf(viewer);
    canvas?.addEventListener?.(type, onUserInterrupt, { passive: true });
    removers.push(() => canvas?.removeEventListener?.(type, onUserInterrupt));
  }
  syncFollowYield();
  applyLockToControls();
  refreshTilt();

  return {
    tilt,
    northUp,
    toggleNorthLock,
    toggleNorthLockDirect,
    suspendNorthLock,
    unlockNorthLock,
    get northLocked() {
      return effectiveNorthLocked();
    },
    sync,
    refreshTilt,
    cancel: animator.cancel,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelPendingRestore();
      clearBlockedPulse();
      relocking = false;
      snappingToNorth = false;
      autoRestoring = false;
      animator.cancel();
      yieldHolds.clear();
      releaseFollowHold = null;
      releaseCockpitHold = null;
      releaseSceneHold = null;
      if (northLockSupported && controls.northLocked)
        controls.northLocked = false;
      appliedToControls = false;
      for (const remove of removers.splice(0)) remove();
    },
  };
}
