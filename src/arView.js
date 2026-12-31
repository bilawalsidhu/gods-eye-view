/**
 * The AR view: the globe's layers over the phone's camera. The eye stands
 * where the phone is and looks where its back camera looks, so every layer
 * already on shows in its true direction, with nothing changed in the layers.
 *
 * The page draws the camera's video under the globe's canvas and blends the
 * canvas over it by `screen` (styles/ar.css), where black adds nothing. The
 * globe is covered in black rather than hidden: it cannot be seen, and it
 * still hides what is below the horizon.
 *
 * The phone's position stays out of the address: link writes are held from
 * before the eye moves there until it has gone back.
 */
import {
  angleBetween,
  compassOffset,
  coverFov,
  deviceLook,
  turnClockwise,
} from './arPose.js';
import {
  add,
  distance,
  eastNorthUp,
  frameVector,
  fromDegrees,
  norm180,
  normalize,
  scale,
} from './geo/index.js';
import { heightsOf } from './queries/heights.js';
import { canvasOf, findCamera, findGlobe } from './render/rendererOf.js';

/**
 * Degrees the user turned the view by. It also makes up for magnetic
 * declination: phones' compasses count from magnetic north, 20° and more from
 * true north in places.
 */
const STORAGE_KEY = 'godsEyeView.arCompassCorrection';
/** Eye height above the ground, metres. */
const EYE_M = 2;
/** Above the reported altitude while no terrain has loaded there. */
const NO_TERRAIN_LIFT_M = 100;
const GROUND_REFRESH_MS = 1000;
/** Moves smaller than this are the position's own noise: no new frame. */
const MOVE_STEP_M = 1;
/** Turns smaller than this are the sensor's own noise in a still hand. */
const TURN_STEP_DEG = 0.15;
/** How much of each new reading is taken: steadier against quicker. */
const SMOOTHING = 0.35;
const COMPASS_SMOOTHING = 0.1;
/** A device without motion sensors fires no event, or one without angles. */
const SENSOR_WAIT_MS = 4000;
/** Above every other imagery layer. */
const COVER_ORDER = 1e6;
/** What would paint over the video. The sun and moon stay, where they are. */
const SKY_OFF = Object.freeze({
  atmosphere: false,
  fog: false,
  lighting: false,
  stars: false,
  milkyWay: 0,
});

/** Whether this device can show the AR view: a phone or tablet over HTTPS. */
export function arSupported(win = globalThis.window) {
  return Boolean(
    win?.isSecureContext &&
    win.DeviceOrientationEvent &&
    win.navigator?.mediaDevices?.getUserMedia &&
    win.navigator.geolocation &&
    win.matchMedia?.('(pointer: coarse)').matches,
  );
}

/** Thrown inside start(); `problem` is what the view explains. */
class ArProblem extends Error {
  constructor(problem) {
    super(problem);
    this.problem = problem;
  }
}

/**
 * @param {object} viewer The scene host a renderer is bound to.
 * @param {object} options
 * @param {{publish: Function, connect: Function, detach: Function}} options.store
 *   The AR store.
 * @param {{holdWrites?: Function}|null} [options.links] The share link manager.
 * @param {() => void} [options.releaseFollow] Stop following a contact.
 * @param {() => {release: () => Promise<void>}|null} [options.leaseGlobe]
 *   Show the plain globe in place of Google 3D, whose buildings nothing covers,
 *   until released.
 * @param {() => boolean} [options.hasLayers] Whether any data layer is on.
 * @param {Window} [options.win]
 * @returns {{destroy: () => void}}
 */
export function createArView(
  viewer,
  {
    store,
    links = null,
    releaseFollow = () => {},
    leaseGlobe = () => null,
    hasLayers = () => true,
    win = globalThis.window,
  } = {},
) {
  const camera = findCamera(viewer);
  const globe = findGlobe(viewer);
  const supported = Boolean(camera && globe && arSupported(win));
  let session = null;
  let correction = readCorrection();

  function readCorrection() {
    try {
      const saved = Number(win?.localStorage?.getItem(STORAGE_KEY));
      return Number.isFinite(saved) ? norm180(saved) : 0;
    } catch {
      return 0;
    }
  }

  function publish(change = {}) {
    store.publish({
      supported,
      phase: 'off',
      problem: null,
      empty: false,
      stream: session?.stream ?? null,
      correction,
      ...change,
    });
  }

  /** A camera command of this view's own, told apart from anyone else's. */
  function ownCommand(run) {
    if (!session) return run();
    session.commanding = true;
    try {
      return run();
    } finally {
      session.commanding = false;
    }
  }

  async function start() {
    if (session || !supported) return;
    const mine = { undo: [], stream: null, offset: null, look: null };
    session = mine;
    publish({ phase: 'starting' });
    try {
      // iOS asks for the sensors only inside the tap itself, so every request
      // is made before anything is awaited.
      const asked = [askMotion(), askCamera(mine), askPosition()];
      const refused = (await Promise.allSettled(asked)).find(
        ({ status }) => status === 'rejected',
      );
      if (session !== mine) return;
      if (refused) throw refused.reason;
      takePosition(mine, await asked[2]);
      enter(mine);
      await firstReading(mine);
      if (session === mine) publishPhase(mine);
    } catch (error) {
      if (session !== mine) return;
      if (!error?.problem) console.warn('[AR] could not start', error);
      stop({ problem: error?.problem ?? 'failed' });
    }
  }

  async function askMotion() {
    const ask = win.DeviceOrientationEvent.requestPermission;
    if (typeof ask !== 'function') return;
    const answer = await ask
      .call(win.DeviceOrientationEvent)
      .catch(() => 'denied');
    if (answer !== 'granted') throw new ArProblem('motion');
  }

  async function askCamera(mine) {
    let stream;
    try {
      stream = await win.navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
      });
    } catch {
      throw new ArProblem('camera');
    }
    // Left while the browser was asking: the camera must not stay on.
    if (session !== mine) {
      stopStream(stream);
      return;
    }
    mine.stream = stream;
    // Another app took the camera, or its permission was withdrawn.
    stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      if (session === mine) stop({ problem: 'camera' });
    });
  }

  function askPosition() {
    return new Promise((resolve, reject) => {
      win.navigator.geolocation.getCurrentPosition(
        resolve,
        () => reject(new ArProblem('location')),
        { enableHighAccuracy: true, timeout: 20_000, maximumAge: 60_000 },
      );
    });
  }

  function stopStream(stream) {
    for (const track of stream?.getTracks?.() ?? []) track.stop();
  }

  function takePosition(mine, { coords }) {
    mine.at = { lon: coords.longitude, lat: coords.latitude };
    mine.altitudeM = Number.isFinite(coords.altitude) ? coords.altitude : 0;
    mine.groundAt = -Infinity;
  }

  /** Take the view over; every step has its way back in `undo`. */
  function enter(mine) {
    const { undo } = mine;
    releaseFollow();
    links?.holdWrites?.(true, 'ar');
    undo.push(() => links?.holdWrites?.(false, 'ar'));

    const { position, direction, up } = camera.pose();
    undo.push(() => {
      // Another owner's flight starts from the globe, never from the phone.
      ownCommand(() =>
        camera.setView({
          destination: position,
          orientation: { direction, up },
        }),
      );
    });
    undo.push(camera.controls.suspend('ar'));
    undo.push(() => camera.setFov(null));

    const sky = globe.sky.get();
    globe.sky.set(SKY_OFF);
    undo.push(() => globe.sky.set(sky));
    const cover = globe.imagery.add({
      kind: 'single-image',
      image: blackCanvas(),
      zOrder: COVER_ORDER,
    });
    undo.push(() => cover.remove());
    undo.push(takeGlobe());

    const { body } = win.document;
    // Until the first direction is known the globe is still seen from afar.
    body.classList.add('ar-mode', 'ar-waiting');
    undo.push(() => body.classList.remove('ar-mode', 'ar-waiting'));

    // A search, a followed contact or a scene moves the camera: it wins.
    undo.push(
      camera.onCommand(() => {
        if (session === mine && !mine.commanding) stop();
      }),
    );

    const watch = win.navigator.geolocation.watchPosition(
      (fix) => takePosition(mine, fix),
      () => {},
      { enableHighAccuracy: true },
    );
    undo.push(() => win.navigator.geolocation.clearWatch(watch));

    const listen = (target, type, listener) => {
      target.addEventListener(type, listener);
      undo.push(() => target.removeEventListener(type, listener));
    };
    for (const type of ['deviceorientationabsolute', 'deviceorientation'])
      listen(win, type, (event) => turn(mine, event, type));
    // Turned on its side: the lens is fitted with the next reading.
    listen(win, 'resize', () => (mine.groundAt = -Infinity));
    // The camera is never on behind another tab or app.
    listen(win.document, 'visibilitychange', () => {
      if (win.document.hidden) stop();
    });
  }

  /** Lease the plain globe; without the lease the view goes on as it is. */
  function takeGlobe() {
    try {
      const lease = leaseGlobe();
      lease?.ready?.catch(() => {});
      return () => void lease?.release().catch(() => {});
    } catch {
      return () => {};
    }
  }

  function blackCanvas() {
    const canvas = win.document.createElement('canvas');
    canvas.width = canvas.height = 2;
    const ink = canvas.getContext('2d');
    ink.fillStyle = '#000';
    ink.fillRect(0, 0, 2, 2);
    return canvas;
  }

  function firstReading(mine) {
    return new Promise((resolve, reject) => {
      const timer = win.setTimeout(
        () => reject(new ArProblem('motion')),
        SENSOR_WAIT_MS,
      );
      mine.onReading = () => {
        win.clearTimeout(timer);
        mine.onReading = null;
        resolve();
      };
      mine.undo.push(() => win.clearTimeout(timer));
    });
  }

  /** `compass`: angles arrive, but not yet which way is north. */
  function publishPhase(mine) {
    if (session !== mine || mine.onReading) return;
    mine.empty = !hasLayers();
    publish({
      phase: mine.offset === null ? 'compass' : 'on',
      empty: mine.empty,
    });
  }

  function turn(mine, event, type) {
    if (session !== mine || event.alpha === null || event.beta === null) return;
    const absolute = type === 'deviceorientationabsolute' || event.absolute;
    if (absolute) mine.absolute = true;
    // Where both kinds arrive, only the one that counts from north is used.
    else if (mine.absolute) return;
    const known = mine.offset !== null;
    if (absolute) mine.offset = 0;
    else if ('webkitCompassHeading' in event) {
      const read = compassOffset(event, event.webkitCompassHeading);
      if (read !== null)
        mine.offset = known
          ? norm180(
              mine.offset + COMPASS_SMOOTHING * norm180(read - mine.offset),
            )
          : read;
    } else mine.offset ??= 0; // No compass at all: the slider finds north.
    mine.onReading?.();
    if (known !== (mine.offset !== null)) publishPhase(mine);
    if (mine.offset === null) return;
    const look = deviceLook(
      event,
      win.screen?.orientation?.angle ?? win.orientation ?? 0,
    );
    mine.look = mine.look
      ? {
          direction: blend(mine.look.direction, look.direction),
          up: blend(mine.look.up, look.up),
        }
      : look;
    place(mine);
  }

  const blend = (from, to) =>
    normalize(add(scale(from, 1 - SMOOTHING), scale(to, SMOOTHING)));

  /** Stand the eye at the phone, looking as it looks, if that has changed. */
  function place(mine, { force = false } = {}) {
    if (!mine.look || mine.offset === null) return;
    const now = win.performance.now();
    let moved = false;
    if (now - mine.groundAt >= GROUND_REFRESH_MS) {
      mine.groundAt = now;
      moved = stand(mine);
      if (mine.empty !== !hasLayers()) publishPhase(mine);
    }
    const by = mine.offset + correction;
    const direction = turnClockwise(mine.look.direction, by);
    const up = turnClockwise(mine.look.up, by);
    if (
      !force &&
      !moved &&
      mine.drawn &&
      angleBetween(direction, mine.drawn.direction) < TURN_STEP_DEG &&
      angleBetween(up, mine.drawn.up) < TURN_STEP_DEG
    )
      return;
    mine.drawn = { direction, up };
    ownCommand(() =>
      camera.setView({
        destination: mine.eye,
        orientation: {
          direction: frameVector(mine.frame, direction),
          up: frameVector(mine.frame, up),
        },
      }),
    );
    win.document.body.classList.remove('ar-waiting');
  }

  /** Put the eye on the ground and fit the lens; whether either changed. */
  function stand(mine) {
    const ground = heightsOf(viewer)?.now(mine.at, { against: 'terrain' });
    const eye = fromDegrees(
      mine.at.lon,
      mine.at.lat,
      Number.isFinite(ground)
        ? ground + EYE_M
        : mine.altitudeM + NO_TERRAIN_LIFT_M,
    );
    const lens = lensFov(mine);
    const stays = mine.eye && distance(eye, mine.eye) < MOVE_STEP_M;
    if (stays && lens === mine.lens) return false;
    if (!stays) {
      mine.eye = eye;
      mine.frame = eastNorthUp(eye);
    }
    if (lens !== mine.lens) {
      mine.lens = lens;
      camera.setFov({ vertical: lens });
    }
    return true;
  }

  /** The field of view of the part of the video that shows, or the last one. */
  function lensFov(mine) {
    const canvas = canvasOf(viewer);
    const video = mine.stream?.getVideoTracks()[0]?.getSettings();
    if (!canvas?.clientHeight || !video?.width || !video.height)
      return mine.lens;
    const box = { width: canvas.clientWidth, height: canvas.clientHeight };
    // Some browsers report the sensor's own size, not turned with the phone.
    const [short, long] = [video.width, video.height].sort((a, b) => a - b);
    return coverFov(
      box,
      box.height >= box.width
        ? { width: short, height: long }
        : { width: long, height: short },
    );
  }

  function stop({ problem = null } = {}) {
    const ended = session;
    if (!ended) {
      publish();
      return;
    }
    stopStream(ended.stream);
    // Last in, first out: the eye leaves the phone before links are written.
    for (const undo of ended.undo.reverse()) undo();
    session = null;
    publish({ problem });
  }

  function correct(degrees) {
    const value = Number(degrees);
    if (!Number.isFinite(value)) return;
    correction = norm180(value);
    try {
      win.localStorage?.setItem(STORAGE_KEY, String(correction));
    } catch {
      // Private mode: the correction lasts the visit.
    }
    if (!session) {
      publish();
      return;
    }
    place(session, { force: true });
    publishPhase(session);
  }

  const token = store.connect({ start, stop: () => stop(), correct });
  publish();

  return {
    destroy() {
      stop();
      store.detach(token);
      store.publish(null);
    },
  };
}
