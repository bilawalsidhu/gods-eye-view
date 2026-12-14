/** The orbital (satellite) view of the Cockpit controller: camera, zoom, look and HUD. */
import { replaceTrackSignal } from './cockpitSignals.js';
import { isFollowing } from '../data/followed.js';
import { clone } from '../geo/vector.js';
import { cameraOf, canvasOf, findGlobe } from '../render/rendererOf.js';
import { formatNumber, msg, t } from '../i18n/index.js';
import {
  ORBITAL_DEFAULT_ZOOM,
  ORBITAL_SETTLE_BLUR_PX,
  ORBITAL_ZOOM_LADDER,
  ORBITAL_ZOOM_TRANSITION_MS,
  footprintWidthKm,
  fovForZoom,
  interpolateZoomFov,
  nadirOrientation,
  nextOrbitalZoom,
  offNadirAngleDeg,
  offNadirOrientation,
  offNadirCentreMeetsEarth,
  offNadirSwathScale,
  orbitalBaseFovRad,
  orbitalMaxZoom,
  previousOrbitalZoom,
  sensorSwathZoom,
  wheelZoomStep,
  zoomSettleHolding,
  zoomTransitionState,
} from '../cockpitOrbital.js';
import {
  clampOrbitalLook,
  lookIsOffset,
  orbitalLookReadoutParts,
  stepOrbitalLook,
} from '../cockpitLook.js';
import { cockpitUiUpdateDue } from '../cockpitMath.js';
import { createPlaceTracker, nearPlaceRadiusKm } from '../data/placeBelow.js';
import { isPointerFree } from '../data/inputOwnership.js';
import {
  issNextMountView,
  issPreviousMountView,
} from '../layers/satellites/issMounts.js';
import { zoomableSwathKm } from '../layers/satellites/sensors.js';
import {
  easeOrbitalLook,
  orbitalFocusReadout,
  releaseOrbitalFocus,
  updateOrbitalFocus,
} from './cockpitOrbitalFocus.js';
import {
  orbitalLandfall,
  startOrbitalGeo,
  stopOrbitalGeo,
  tickOrbitalGeo,
} from './cockpitOrbitalGeoOverlay.js';
import {
  orbitalEyePosition,
  switchOrbitalSatellite,
} from './cockpitOrbitalSatellites.js';
import {
  currentOrbitalBands,
  startOrbitalSwath,
  stopOrbitalSwath,
  tickOrbitalSwath,
} from './cockpitOrbitalSwath.js';
import {
  COCKPIT_CONTEXT_UPDATE_MS,
  COCKPIT_HUD_UPDATE_MS,
  compassPointLabel,
  formatCockpitCoordinate,
} from './cockpitPresentation.js';
import { prefersReducedMotion } from '../reducedMotion.js';

/**
 * How often the orbital view asks for a regional brief. A low orbit crosses
 * the briefing's 25 km refresh distance every few seconds, so the sub-satellite
 * point is briefed on a clock instead.
 */
const ORBITAL_BRIEF_REFRESH_MS = 60_000;

const IDLE_TRANSITION = Object.freeze({
  active: false,
  blurPx: 0,
  lockTick: false,
});

const NADIR_LOOK = Object.freeze({ yawDeg: 0, pitchDeg: 0 });

/**
 * Start an orbital session's state. The exit gives the field of view back
 * to the renderer, as it was before the session.
 */
export function beginOrbital() {
  const state = {
    imagery: acquireOrbitImagery(this.services),
    zoom: ORBITAL_DEFAULT_ZOOM,
    // Wheel scrolling summed toward the next zoom step (wheelZoomStep).
    wheel: null,
    // A zoom step in flight: the magnification it started from and when.
    transition: null,
    previousUp: null,
    // The station's view shown (its key and name) and the views on offer;
    // null and none for any other satellite. The key is kept while the
    // model is away, so the same view comes back with it.
    mountKey: null,
    mount: null,
    mountViews: [],
    // A view of a module with no catalog entry (the Cupola) carries the
    // card shown in place of the entry it rides; null otherwise.
    mountCard: null,
    altitudeM: null,
    lastBriefMs: 0,
    lookTarget: { ...NADIR_LOOK },
    lookView: { ...NADIR_LOOK },
    lookLastMs: performance.now(),
    // What the sub-satellite point is over: undefined until the first
    // lookup lands, then a place or null (nothing named there).
    place: undefined,
    placeTracker: null,
    // The Swath and Reach drawn on the ground (src/ui/cockpitOrbitalSwath.js).
    swath: null,
    // The map overlay: outlines, callouts and the land ahead
    // (src/ui/cockpitOrbitalGeoOverlay.js).
    geo: null,
  };
  state.placeTracker = createPlaceTracker({
    lookup: this.services.placeBelow,
    onPlace: (place) => {
      if (this.orbital !== state) return;
      state.place = place;
      if (this.lastSubjectInfo?.kind === 'satellite')
        publishOrbitalView.call(this, this.lastSubjectInfo);
    },
  });
  this.orbital = state;
  startOrbitalSwath.call(this);
  startOrbitalGeo.call(this);
}

/** End the orbital session: restore the field of view and clear the HUD. */
export function endOrbital() {
  const state = this.orbital;
  if (!state) return;
  stopOrbitalSwath.call(this);
  stopOrbitalGeo.call(this);
  this.orbital = null;
  state.placeTracker?.reset();
  // The renderer's own field of view again, following the view's shape.
  cameraOf(this.viewer).setFov(null);
  // Back to the map the operator had, unless they picked another meanwhile.
  state.imagery?.release?.()?.catch?.(() => {});
  this.publishOrbital(null);
}

/**
 * Offer the sub-satellite point to the place tracker, with the radius a
 * populated place may lie in to be named (half the settled view's smaller
 * ground dimension, from NEAR_PLACE_MIN_ZOOM on), so a zoom step refreshes
 * the place at once.
 */
function trackPlace(info, nowMs) {
  const state = this.orbital;
  if (!state?.placeTracker) return;
  let nearKm = null;
  if (Number.isFinite(info.altitudeM)) {
    const aspect = viewAspect(this.viewer);
    const fov = fovForZoom(orbitalBaseFovRad(info.altitudeM), state.zoom);
    // The field of view is vertical: aspect 1 gives the ground height.
    nearKm = nearPlaceRadiusKm(
      state.zoom,
      footprintWidthKm(info.altitudeM, fov, aspect),
      footprintWidthKm(info.altitudeM, fov, 1),
    );
  }
  state.placeTracker.update(info.latitude, info.longitude, nowMs, nearKm);
}

/**
 * Lease the map for flat imagery while in orbit. Another owner already
 * holding it (an imagery comparison) keeps the map as it is.
 * @returns {{release: () => Promise<void>}|null}
 */
function acquireOrbitImagery(services) {
  try {
    const lease = services?.acquireOrbitImagery?.() ?? null;
    lease?.ready?.catch?.(() => {});
    return lease;
  } catch {
    return null;
  }
}

/** The magnification the view shows at `nowMs`, mid-step included. */
function currentMagnification(state, baseFov, nowMs) {
  const fov = verticalFovAt(state, baseFov, nowMs).fov;
  return Math.tan(baseFov / 2) / Math.tan(fov / 2);
}

/**
 * The vertical field of view at `nowMs` and the step's HUD state. Once the
 * field of view lands, the focus pull holds until the imagery has loaded
 * (see `zoomSettleHolding`), then the reticle locks. A step that has settled
 * (lock tick over) is retired.
 */
function verticalFovAt(state, baseFov, nowMs, tilesLoaded = true) {
  const target = fovForZoom(baseFov, state.zoom);
  const step = state.transition;
  if (!step) return { fov: target, transition: IDLE_TRANSITION, moving: false };
  const elapsedMs = nowMs - step.startMs;
  const landedMs = elapsedMs - ORBITAL_ZOOM_TRANSITION_MS;
  if (landedMs >= 0 && step.heldMs === undefined) {
    if (zoomSettleHolding(landedMs, tilesLoaded)) {
      return {
        fov: target,
        transition: {
          active: true,
          blurPx: ORBITAL_SETTLE_BLUR_PX,
          lockTick: false,
        },
        moving: true,
      };
    }
    step.heldMs = landedMs;
  }
  // The lock tick runs from the end of the hold, not the end of the move.
  const now = zoomTransitionState(elapsedMs - (step.heldMs ?? 0));
  const fov = interpolateZoomFov(
    fovForZoom(baseFov, step.fromZoom),
    target,
    now.progress,
  );
  return {
    fov,
    transition: {
      active: now.active,
      // Settled steps carry no residue of the blur curve (sin π ≠ 0).
      blurPx: now.active ? now.blurPx : 0,
      lockTick: now.lockTick,
    },
    moving: now.active || now.lockTick,
  };
}

/** Apply the field of view for the altitude and time; returns the HUD state. */
function applyFov(state, altitudeM, nowMs) {
  const baseFov = orbitalBaseFovRad(altitudeM);
  const reading = verticalFovAt(
    state,
    baseFov,
    nowMs,
    tilesLoaded(this.viewer),
  );
  // The step's last frame (its lock tick over) publishes the idle state.
  if (state.transition && !reading.moving) {
    state.transition = null;
    reading.transition = IDLE_TRANSITION;
  }
  cameraOf(this.viewer).setFov({ vertical: reading.fov });
  return reading;
}

/**
 * Whether the imagery under the view has loaded. Flat imagery drapes the
 * globe; with the globe hidden (Google 3D kept) there is nothing to wait for.
 */
function tilesLoaded(viewer) {
  const globe = findGlobe(viewer);
  if (!globe || globe.isGlobeVisible?.() === false) return true;
  return globe.isSettled('imagery') !== false;
}

function canvasAspect(viewer) {
  const canvas = canvasOf(viewer);
  const width = canvas?.clientWidth;
  const height = canvas?.clientHeight;
  return width > 0 && height > 0 ? width / height : 1;
}

/**
 * Drive the orbital camera for one rendered frame: at the satellite's own
 * per-frame position, looking at the Earth's centre with the ground track at
 * the top (north at the top for a satellite with none), tilted by the
 * off-nadir look. A low orbit moves ~7.6 km/s, so there is no cadence
 * gate here; only the HUD and briefing keep theirs.
 * @param {number} nowMs Frame time.
 */
export function updateOrbital(nowMs) {
  // Tracking anything from orbit (an aircraft, another satellite) ends the
  // view and leaves the camera following that target.
  if (isFollowing(this.viewer)) {
    this.exit({ restoreTracking: false });
    return;
  }
  const info = this.readSatelliteInfo();
  if (!info || info.noradId !== this.subjectId || !this.orbital) {
    this.exit({ restoreTracking: false });
    return;
  }
  const position = this.services.satellitesLayer?.getCockpitPosition?.(
    this.scratchTarget,
  );
  if (!position) return;
  const state = this.orbital;
  // The station is ridden from a point on its 3D model, looking along it,
  // in place of the straight-down picture (the satellites layer says where).
  const mount =
    this.services.satellitesLayer?.getCockpitMount?.(state.mountKey) ?? null;
  if (mount?.key) state.mountKey = mount.key;
  state.mountViews = mount?.views ?? [];
  state.mountCard = mount?.card ?? null;
  // Each view belongs to an entry of its own (Nauka, the ISS, Poisk, the
  // docked vehicle). The Cockpit rides that entry, so the readout, the TLE
  // and the signals describe the module the view is from, not the one first
  // selected. The switch lands on the next frame; one that fails is not
  // retried until the view changes.
  if (
    mount?.noradId !== null &&
    mount?.noradId !== undefined &&
    String(mount.noradId) !== String(this.subjectId) &&
    state.mountSwitchFailed !== mount.key
  ) {
    if (switchOrbitalSatellite.call(this, mount.noradId)) return;
    state.mountSwitchFailed = mount.key;
  }
  // The model can load after entry, and the picture then changes under the
  // TRACK ACQUIRED line that named it: say which it is now.
  const riding = mount !== null;
  const changed = state.riding !== undefined && state.riding !== riding;
  state.riding = riding;
  if (changed) replaceTrackSignal.call(this, this.orbitalViewSignal(info));
  state.mount = mount ? mount.label || '' : null;
  // A station view sits on its mount at once: no hop is left to land, or
  // Previous and Next would wait for it.
  if (mount) state.hop = null;
  // On the satellite, or on the way to it after Previous/Next.
  const eye = mount
    ? clone(mount.position)
    : orbitalEyePosition(state, position, nowMs);
  // Track-up: the ground track at the top, so the picture scrolls along it.
  // A geostationary satellite has no track and stays north-up.
  const nadir = nadirOrientation(eye, {
    previousUp: state.previousUp,
    headingDeg: Number.isFinite(info.groundTrackDeg)
      ? info.groundTrackDeg
      : null,
  });
  if (!nadir) return;
  state.previousUp = nadir.north;
  state.altitudeM = info.altitudeM;
  // The top step follows live altitude and the window's shape: when it
  // falls below the zoom shown, step back to it rather than show finer
  // ground than the sensor images.
  const maxZoom = orbitalMaxZoomFor.call(this, info);
  if (state.zoom > maxZoom) {
    this.lastSubjectInfo = info;
    goToZoom.call(this, maxZoom);
  }
  // A ground focus aims the look itself (src/ui/cockpitOrbitalFocus.js),
  // in the frame the arrows turn: from a station view, its own, from its
  // camera point on the station. The same ±45° reach holds about it.
  if (
    !updateOrbitalFocus.call(
      this,
      state,
      mount ?? nadir,
      eye,
      nowMs,
      mount ? nadir : null,
    )
  )
    state.lookView = easeOrbitalLook(
      state,
      nowMs - (state.lookLastMs || nowMs),
      { immediate: prefersReducedMotion(globalThis) },
    );
  state.lookLastMs = nowMs;
  // The arrows tilt the view about its own frame: the nadir one, or the
  // mount's.
  const view = offNadirOrientation(mount ?? nadir, {
    northDeg: state.lookView.pitchDeg,
    eastDeg: state.lookView.yawDeg,
  });
  const zoomStepping = Boolean(state.transition);
  const reading = applyFov.call(this, state, info.altitudeM, nowMs);
  cameraOf(this.viewer).setView({
    destination: { x: eye.x, y: eye.y, z: eye.z },
    orientation: {
      direction: {
        x: view.direction.x,
        y: view.direction.y,
        z: view.direction.z,
      },
      up: { x: view.up.x, y: view.up.y, z: view.up.z },
    },
  });
  this.lastSubjectInfo = info;
  tickOrbitalSwath.call(this, info, nowMs);
  if (
    zoomStepping ||
    cockpitUiUpdateDue(nowMs, this.lastHudUpdateMs, COCKPIT_HUD_UPDATE_MS)
  ) {
    this.lastHudUpdateMs = nowMs;
    trackPlace.call(this, info, nowMs);
    tickOrbitalGeo.call(this, info, nowMs);
    publishOrbitalView.call(this, info, reading.transition);
  }
  if (
    cockpitUiUpdateDue(
      nowMs,
      this.lastContextUpdateMs,
      COCKPIT_CONTEXT_UPDATE_MS,
    )
  ) {
    this.lastContextUpdateMs = nowMs;
    updateOrbitalContext.call(this, info, nowMs);
  }
}

/**
 * Brief the sub-satellite point: the local page every context beat, the
 * regional brief on its own slower clock.
 */
function updateOrbitalContext(info, nowMs, force = false) {
  this.updateLocalPosition(info);
  const state = this.orbital;
  if (
    state &&
    (force || nowMs - state.lastBriefMs >= ORBITAL_BRIEF_REFRESH_MS)
  ) {
    state.lastBriefMs = nowMs;
    this.maybeRefreshRegionalBrief(info);
  }
}

/**
 * A track-up view tilts along and across the ground track, not toward the
 * compass: the look's north/east axes are the frame's top and right.
 */
const TRACK_LOOK_LABELS = Object.freeze({
  N: msg('FWD'),
  S: msg('AFT'),
  E: msg('RIGHT'),
  W: msg('LEFT'),
});

function lookDirectionLabel(code, trackUp) {
  return trackUp ? t(TRACK_LOOK_LABELS[code]) : compassPointLabel(code);
}

/**
 * Word the off-nadir look with its total angle from nadir first, or '' at
 * nadir: `OFF-NADIR 18.0° · FWD 15° · RIGHT 10°`.
 */
function wordOffNadir(look, { trackUp = false } = {}) {
  const parts = orbitalLookReadoutParts(look);
  const words = [];
  if (parts.northSouth)
    words.push(
      t('{direction} {angle}°', {
        direction: lookDirectionLabel(parts.northSouth, trackUp),
        angle: formatNumber(parts.northSouthDeg),
      }),
    );
  if (parts.eastWest)
    words.push(
      t('{direction} {angle}°', {
        direction: lookDirectionLabel(parts.eastWest, trackUp),
        angle: formatNumber(parts.eastWestDeg),
      }),
    );
  if (!words.length) return '';
  return t('OFF-NADIR {angle}° · {offset}', {
    angle: formatNumber(offNadirAngleDeg(lookTilt(parts)), {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }),
    offset: words.join(' · '),
  });
}

/** The look's tilt as worded: whole degrees, signed north and east. */
function lookTilt(parts) {
  return {
    northDeg: (parts.northSouth === 'S' ? -1 : 1) * parts.northSouthDeg,
    eastDeg: (parts.eastWest === 'W' ? -1 : 1) * parts.eastWestDeg,
  };
}

/**
 * Word a ground focus's off-nadir angle, as image metadata gives it:
 * `OFF-NADIR 23.4°`.
 */
function wordFocusOffNadir(focus) {
  return t('OFF-NADIR {angle}°', {
    angle: formatNumber(focus.offNadirDeg, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }),
  });
}

/**
 * Publish the orbital HUD. The swath is the nadir footprint, so it is left
 * out while the view is tilted off nadir. A ground focus reads the single
 * off-nadir angle to its target and scales the swath by the tilt onto it.
 * @param {object} info Satellite subject (`readSatelliteInfo`).
 * @param {{active: boolean, blurPx: number, lockTick: boolean}} transition
 */
function publishOrbitalView(info, transition = IDLE_TRANSITION) {
  const state = this.orbital;
  if (!state || !info) return;
  const focus = orbitalFocusReadout.call(this);
  const offset = Boolean(focus) || lookIsOffset(state.lookTarget, 0);
  const aspect = viewAspect(this.viewer);
  const settledFov = fovForZoom(orbitalBaseFovRad(info.altitudeM), state.zoom);
  const footprintKm = footprintWidthKm(info.altitudeM, settledFov, aspect);
  const maxZoom = orbitalMaxZoomFor.call(this, info);
  // The SENSOR step frames the narrowest standard swath; the readout gives
  // the standard mode's, the Swath drawn on the ground.
  const zoomSwathKm = sensorSwathKm(info);
  const bands = currentOrbitalBands.call(this, info);
  const swathKm = bands?.swathKm ?? zoomSwathKm;
  const reachKm = bands?.reachKm ?? null;
  const trackUp = Number.isFinite(info.groundTrackDeg);
  // A ground focus sets the tilt; otherwise the look target does.
  const tilt = focus
    ? { northDeg: focus.pitchDeg, eastDeg: focus.yawDeg }
    : offset
      ? lookTilt(orbitalLookReadoutParts(state.lookTarget))
      : null;
  const swathScale = tilt ? offNadirSwathScale(tilt) : 1;
  // Tilted past the limb, the view's centre looks into space: no swath. The
  // camera eases toward the target, so both must meet the Earth; the HUD
  // republishes on its cadence, so the swath appears once the view arrives.
  // Exact angles here, not the whole degrees the readout rounds to; a ground
  // focus aims the look itself, so its angles are the target.
  const target = focus
    ? { pitchDeg: focus.pitchDeg, yawDeg: focus.yawDeg }
    : clampOrbitalLook(state.lookTarget);
  // The eased view is tested even with the target at nadir: on the way back
  // from past the limb it still looks into space.
  const seesEarth =
    (!offset ||
      offNadirCentreMeetsEarth(info.altitudeM, {
        northDeg: target.pitchDeg,
        eastDeg: target.yawDeg,
      })) &&
    offNadirCentreMeetsEarth(info.altitudeM, {
      northDeg: state.lookView?.pitchDeg ?? 0,
      eastDeg: state.lookView?.yawDeg ?? 0,
    });
  // Riding the station from a mount on its model: the view's name, and no
  // ground readings, which describe the nadir picture.
  const mount = state.mount ?? null;
  // A module with no catalog entry of its own shows its own card: its name,
  // what it is and a few facts, in place of the entry's identity and TLE.
  const card = mount !== null ? (state.mountCard ?? null) : null;
  this.publishOrbital({
    name: card ? card.name : info.name,
    navigation: state.navigation ?? null,
    mount,
    facts: card ? card.facts.map((fact) => t(fact)) : null,
    // How many views the station offers: the arrows show with two or more.
    mountViews: mount === null ? 0 : (state.mountViews?.length ?? 0),
    classLabel: card ? t(card.classLabel) : info.classLabel || '',
    altitudeM: info.altitudeM,
    velocityMps: Number.isFinite(info.velocityMps) ? info.velocityMps : null,
    latitude: info.latitude,
    longitude: info.longitude,
    zoom: state.zoom,
    zoomSteps: ORBITAL_ZOOM_LADDER.filter((step) => step <= maxZoom),
    maxZoom,
    footprintKm: offset || mount !== null ? null : footprintKm,
    // The imaging sensor's Swath and Reach, as drawn on the ground
    // (src/ui/cockpitOrbitalSwath.js); null with neither (a sensor with a
    // Reach and no published swath has a null `swathKm`). `~` marks a
    // value no source confirmed (`swathApprox`, `reachApprox`); `reachKm`
    // is the Reach's furthest ground distance from the track, on
    // `reachSide`. The SENSOR step's zoom is null when the narrowest swath
    // lies outside 1x..maxZoom; `zoomMode` names its mode when that is not
    // the standard one. Looking past the limb there is no ground for it to
    // cover: no sensor.
    sensor:
      (swathKm === null && reachKm === null) || !seesEarth || mount !== null
        ? null
        : {
            label: info.sensor?.label ?? null,
            swathKm,
            swathApprox:
              info.sensor?.swathConfirmed !== true ||
              unverifiedField(info.sensor, 'standardMode'),
            reachKm,
            reachSide: bands?.reachSide ?? null,
            reachApprox: unverifiedField(
              info.sensor,
              info.sensor?.imagingMode === 'side_looking_sar'
                ? 'incidenceDeg'
                : 'maxOffNadirDeg',
            ),
            tasked: bands?.tasked === true,
            zoomMode: sensorZoomMode(info.sensor, swathKm),
            zoom: sensorSwathZoom(info.altitudeM, zoomSwathKm, aspect, maxZoom),
          },
    transition: { ...transition },
    look: {
      offset,
      // From a mount the tilt is about the mount's frame, not the nadir.
      readout:
        mount !== null
          ? ''
          : focus
            ? wordFocusOffNadir(focus)
            : offset
              ? wordOffNadir(state.lookTarget, { trackUp })
              : '',
      // The mapped point the view is held on, or null.
      focus: focus ? { key: focus.key, label: focus.label } : null,
      // Off nadir, the ground width at the view's centre, approximated from
      // the nadir footprint (`offNadirSwathScale`); 1 and null at nadir.
      swathScale,
      swathKm:
        mount === null && offset && seesEarth && Number.isFinite(footprintKm)
          ? footprintKm * swathScale
          : null,
    },
    // Track-up turns the frame to the ground track; north then sits at
    // `northDeg` clockwise from the top. A geostationary view stays north-up.
    trackUp,
    northDeg: trackUp ? (360 - info.groundTrackDeg) % 360 : 0,
    place: state.place,
    // The first land along the ground track while over water, or null
    // (src/ui/cockpitOrbitalGeo.js): the country, an island it names, how
    // far and, at the ground speed, how soon.
    landfall: mount === null ? orbitalLandfall.call(this) : null,
    noradId: card ? null : (info.noradId ?? null),
    cosparId: card ? null : (info.cosparId ?? null),
    tle: card ? null : (info.tle ?? null),
    // Read on the HUD's cadence, so the age stays current without a timer.
    // The gap between the TLE's epoch and the time the satellite is shown
    // at (the world clock's), either side: SGP4 drifts both ways.
    tleAgeMs:
      !card && Number.isFinite(info.tle?.epochMs)
        ? Math.abs(
            (Number.isFinite(info.atMs) ? info.atMs : Date.now()) -
              info.tle.epochMs,
          )
        : null,
    owner: card ? null : (info.owner ?? null),
    operator: card ? t(card.operator) : (info.operator ?? null),
  });
}

/**
 * The TRACK ACQUIRED line for a satellite subject: which picture it gets.
 * The station is ridden from a mount on its 3D model (once that is loaded);
 * every other satellite looks straight down.
 * @param {object} info Satellite subject.
 * @returns {string}
 */
export function orbitalViewSignal(info) {
  // A running session knows; on entry, before its first frame, the layer does.
  const riding =
    this.orbital?.riding ??
    Boolean(
      this.services.satellitesLayer?.getCockpitMount?.(
        this.orbital?.mountKey ?? null,
      ),
    );
  return riding
    ? t('{label} · STATION VIEW', { label: info.name })
    : t('{label} · NADIR VIEW', { label: info.name });
}

/**
 * Present the orbital view on entry and after a language switch: the HUD,
 * the local page and a regional brief for the sub-satellite point.
 * @param {object} info Satellite subject.
 */
export function updateOrbitalHud(info, nowMs = performance.now()) {
  this.lastSubjectInfo = info;
  // A satellite has no flight plan and no Contact card.
  this.routeView.visible = false;
  this.clearPredictiveRoute();
  this.showContextCard(false);
  trackPlace.call(this, info, nowMs);
  publishOrbitalView.call(this, info);
  updateOrbitalContext.call(this, info, nowMs, true);
}

/**
 * The station view's arrows: move to its next view (from Nauka, from Zarya,
 * from Poisk, from the Cupola, from Kibo, from a docked vehicle) or the one
 * before, wrapping round, looking the way that view looks.
 * @param {number} [direction] 1 for the next view, -1 for the one before.
 * @returns {boolean} True when the view changed.
 */
export function stepOrbitalMount(direction = 1) {
  if (!this.active || this.subjectKind !== 'satellite' || !this.orbital)
    return false;
  const state = this.orbital;
  const step = direction < 0 ? issPreviousMountView : issNextMountView;
  const next =
    state.mount === null ? null : step(state.mountViews, state.mountKey);
  if (!next) return false;
  state.mountKey = next.key;
  state.mount = next.label || '';
  state.mountCard = next.card ?? null;
  state.mountSwitchFailed = null;
  // A ground focus was aimed from the old view: it ends with it.
  if (state.focus) {
    state.focus = null;
    state.focusReleasing = false;
    this.refreshOrbitalSignals?.();
  }
  // Each view has its own way of looking: the look goes back to it.
  state.lookTarget = { ...NADIR_LOOK };
  state.lookView = { ...NADIR_LOOK };
  presentNow.call(this);
  return true;
}

/** Re-apply the field of view and publish after a zoom or look change. */
function presentNow() {
  const state = this.orbital;
  const info = this.lastSubjectInfo;
  if (!state || info?.kind !== 'satellite') return;
  const nowMs = performance.now();
  const reading = Number.isFinite(state.altitudeM ?? info.altitudeM)
    ? applyFov.call(this, state, state.altitudeM ?? info.altitudeM, nowMs)
    : null;
  publishOrbitalView.call(this, info, reading?.transition ?? IDLE_TRANSITION);
}

/**
 * Step the optical zoom one step in (`direction` > 0) or out. The step
 * animates over ORBITAL_ZOOM_TRANSITION_MS with a focus-pull blur and a
 * lock tick, or cuts at once under reduced motion. The ends stay put.
 * @param {number} direction Positive to zoom in, negative to zoom out.
 * @returns {boolean} True when the zoom changed.
 */
export function stepOrbitalZoom(direction) {
  if (!this.active || this.subjectKind !== 'satellite' || !this.orbital)
    return false;
  const state = this.orbital;
  const next =
    direction > 0
      ? nextOrbitalZoom(
          state.zoom,
          orbitalMaxZoomFor.call(this, this.lastSubjectInfo),
        )
      : previousOrbitalZoom(state.zoom);
  return goToZoom.call(this, next);
}

/**
 * Jump to the zoom at which the view is exactly as wide as the imaging
 * sensor's swath (the SENSOR step), when that zoom is in range.
 * @returns {boolean} True when the zoom changed.
 */
export function jumpToSensorSwath() {
  if (!this.active || this.subjectKind !== 'satellite' || !this.orbital)
    return false;
  const info = this.lastSubjectInfo;
  const swathKm = sensorSwathKm(info);
  if (swathKm === null || !Number.isFinite(info?.altitudeM)) return false;
  const zoom = sensorSwathZoom(
    info.altitudeM,
    swathKm,
    viewAspect(this.viewer),
    orbitalMaxZoomFor.call(this, info),
  );
  return zoom === null ? false : goToZoom.call(this, zoom);
}

/**
 * Step the zoom with the mouse wheel over the picture: one step per notch,
 * trackpad scrolling summed to a step (`wheelZoomStep`). Only in orbit, and
 * never while a tool owns the pointer.
 * @param {WheelEvent} event
 * @returns {boolean} True when the zoom changed.
 */
export function onOrbitalWheel(event) {
  if (!this.active || this.subjectKind !== 'satellite' || !this.orbital)
    return false;
  if (!isPointerFree()) return false;
  const state = this.orbital;
  const { accumulator, step } = wheelZoomStep(
    state.wheel,
    event,
    performance.now(),
  );
  state.wheel = accumulator;
  if (!step) return false;
  const changed = stepOrbitalZoom.call(this, step);
  if (changed) event.preventDefault?.();
  return changed;
}

/** The narrowest standard swath, which the SENSOR step frames, km, or null. */
function sensorSwathKm(info) {
  const swathKm = info?.sensor?.narrowestSwathKm;
  return Number.isFinite(swathKm) && swathKm > 0 ? swathKm : null;
}

/**
 * Whether the sensor pack names `field` itself as unverified for this
 * sensor: the note is the field's name, alone or followed by `(why)` or by
 * how the value was converted or derived. A note on a part of it
 * (`standardMode incidence (...)`) does not count.
 */
function unverifiedField(sensor, field) {
  return (sensor?.unverified ?? []).some(
    (note) =>
      note === field ||
      [' (', ' converted ', ' derived '].some((tail) =>
        note.startsWith(`${field}${tail}`),
      ),
  );
}

/**
 * The SENSOR step's own mode (`Stripmap (SM)` of `C-SAR · Stripmap (SM)`)
 * when it frames a narrower swath than the standard mode's, else null.
 */
function sensorZoomMode(sensor, standardKm) {
  const narrowKm = sensor?.narrowestSwathKm;
  if (!Number.isFinite(narrowKm) || narrowKm === standardKm) return null;
  const name = sensor.modes?.find((mode) => mode.swathKm === narrowKm)?.name;
  return name ? name.split(' · ').at(-1) : null;
}

/**
 * The satellite's tightest zoom step at its live altitude. Only a swath
 * confirmed on a cited page opens steps past 8x.
 */
function orbitalMaxZoomFor(info) {
  return orbitalMaxZoom(
    info?.altitudeM,
    zoomableSwathKm(info?.sensor),
    viewAspect(this.viewer),
  );
}

function viewAspect(viewer) {
  const aspect = cameraOf(viewer).pose().aspectRatio;
  return Number.isFinite(aspect) && aspect > 0 ? aspect : canvasAspect(viewer);
}

/**
 * Move the zoom to `next`, animated from the magnification shown now unless
 * reduced motion is on.
 * @returns {boolean} True when the zoom changed.
 */
function goToZoom(next) {
  const state = this.orbital;
  if (!Number.isFinite(next) || next === state.zoom) return false;
  const nowMs = performance.now();
  const altitudeM = state.altitudeM ?? this.lastSubjectInfo?.altitudeM;
  const fromZoom = Number.isFinite(altitudeM)
    ? currentMagnification(state, orbitalBaseFovRad(altitudeM), nowMs)
    : state.zoom;
  state.zoom = next;
  state.transition = prefersReducedMotion(globalThis)
    ? null
    : { fromZoom, startMs: nowMs };
  presentNow.call(this);
  return true;
}

/**
 * Tilt the orbital view one arrow step off nadir (see `lookKeyStep`); each
 * axis stops at ±45°. The view eases there unless reduced motion is on.
 * @param {{axis: 'yaw'|'pitch', sign: number, stepDeg: number}} step
 * @returns {boolean} True in an orbital view.
 */
export function turnOrbitalLook(step) {
  if (!this.active || this.subjectKind !== 'satellite' || !this.orbital)
    return false;
  if (!step) return false;
  const state = this.orbital;
  // An arrow takes the view over from a ground focus where it is.
  releaseOrbitalFocus.call(this, { handOver: true });
  state.lookTarget = stepOrbitalLook(state.lookTarget, step);
  if (prefersReducedMotion(globalThis))
    state.lookView = { ...state.lookTarget };
  presentNow.call(this);
  return true;
}

/**
 * Bring the orbital view back to pure nadir (Home, 0 or the NADIR button).
 * @param {{immediate?: boolean}} [options] Jump instead of easing.
 * @returns {boolean} True in an orbital view.
 */
export function resetOrbitalLook({ immediate = false } = {}) {
  if (!this.active || this.subjectKind !== 'satellite' || !this.orbital)
    return false;
  const state = this.orbital;
  // Ends a ground focus too, easing back on its clock.
  releaseOrbitalFocus.call(this);
  state.lookTarget = { ...NADIR_LOOK };
  if (immediate || prefersReducedMotion(globalThis))
    state.lookView = { ...NADIR_LOOK };
  presentNow.call(this);
  return true;
}
