/**
 * @module starship/live
 * @description A live Starship flight on the globe, while the server relays
 * one (`/api/starship`, server/providers/space/starship.js; off unless the
 * operator sets `STARSHIP_FEED_URL`).
 *
 * With a position from the feed it draws the ship's model, its flown track,
 * ground track and the feed's predicted path. With the webcast telemetry it
 * takes hot staging, boostback, landing burns, engine cutoffs and relights
 * from the engine on/off log read off SpaceX's broadcast. A flight with no
 * position fix but a simulation (`sim.js`, Flight 16) flies the simulated
 * ship instead, labelled as such. Super Heavy after staging always flies an
 * estimated return to the tower, labelled as such. A card (StarshipCard.vue)
 * shows the mission clock, altitude, speed, phase, next event and engines,
 * with Go to, Follow and Hide.
 *
 * The ship is sampled once per drawn frame, as the tracked ISS is
 * (layers/satellites/tracking.js `_getTrackedFramePosition`): the follow
 * camera reads the sample on the frame's camera step and the model is posed
 * on the same sample in `preRender`, so camera and ship never part by a
 * frame of orbital motion. Nothing is drawn while no flight is on.
 */
import { reactive } from 'vue';
import { t } from '../i18n/index.js';
import {
  cameraOf,
  drawOf,
  findCamera,
  findFrame,
} from '../render/rendererOf.js';
import { followedOf, stopFollowing } from '../data/followed.js';
import { claimSelection, releaseSelection } from '../data/clickSelect.js';
import {
  clearOverlaySource,
  setOverlayEntries,
} from '../overlays/worldOverlay.js';
import { headingPitchRollOfAxes } from '../geo/frames.js';
import { createUiRuntime } from '../ui/vueRuntime.js';
import StarshipCard from '../ui/views/panels/StarshipCard.vue';
import { geodeticSurfaceNormal, toLonLatH } from '../geo/ellipsoid.js';
import {
  add,
  distance,
  magnitude,
  normalize,
  scale,
  sub,
} from '../geo/vector.js';
import {
  MODEL_MAX_DISTANCE_M,
  PAD,
  REAL_EVENT_LABELS,
  SIM_PHASES,
  boosterEstimate,
  boosterTimeline,
  ecef,
  inertialTurn,
  modelAxes,
  modelMinPixelSize,
  nextEvent,
  phaseOf,
  shipAttitude,
  simulationFor,
} from './sim.js';

const ROUTE = '/api/starship';
const FAST_MS = 5_000;
const SLOW_MS = 60_000;
const SOURCE = 'starship-live';
/**
 * "SpaceX Starship Block 3" by Clarence365 (CC BY 4.0), reduced and put in
 * the fleet frame at true size (52.1, 72.3, 124.4 m): public/models/README.md.
 */
const MODELS = {
  stack: '/models/starship/starship.glb',
  ship: '/models/starship/starship_ship.glb',
  booster: '/models/starship/super_heavy.glb',
};
const ORANGE = '#ff8a1f';
const STAGING_DEFAULT_S = 140;
/** How long a caught booster stays drawn, seconds after liftoff. */
const BOOSTER_SHOW_UNTIL_S = 900;
/** Extrapolate a feed position between polls by at most this, seconds. */
const EXTRAPOLATE_MAX_S = 10;
/** A feed sample older than this is not live, seconds. */
const LIVE_MAX_AGE_S = 120;
const STORE_HIDDEN = 'gev.starship.hidden';
const STORE_MIN = 'gev.starship.min';

const read = (key) => {
  try {
    return globalThis.localStorage?.getItem(key) === '1';
  } catch {
    return false;
  }
};
const write = (key, on) => {
  try {
    if (on) globalThis.localStorage?.setItem(key, '1');
    else globalThis.localStorage?.removeItem(key);
  } catch {
    // A blocked store only forgets the choice.
  }
};

/** Seconds since liftoff at a feed sample's time. */
function sampleMet(v, t0) {
  if (Number.isFinite(t0) && Math.abs(v.at - t0) < 86400) return v.at - t0;
  return Number.isFinite(v.met) ? v.met : NaN;
}

/** Velocity (m/s, Earth-fixed) from the flown track, or along the plan. */
function feedMotion(v) {
  const p = ecef(v.lat, v.lon, v.alt);
  let prev = null;
  for (let i = (v.trail?.length ?? 0) - 1; i >= 0; i--)
    if (Number.isFinite(v.trail[i][3]) && v.at - v.trail[i][3] >= 3) {
      prev = v.trail[i];
      break;
    }
  let vel = null;
  if (prev) {
    const dt = v.at - prev[3];
    const d = sub(p, ecef(prev[0], prev[1], prev[2]));
    if (dt > 0 && dt < 60 && magnitude(d) > 1) vel = scale(d, 1 / dt);
  } else if (v.plan?.length > 1) {
    const [a, b] = v.plan;
    const d = sub(ecef(b[0], b[1], b[2]), ecef(a[0], a[1], a[2]));
    if (magnitude(d) > 1) vel = scale(normalize(d), v.spd || 0);
  }
  return { p, vel, at: v.at };
}

/**
 * Attach the Starship layer to `viewer`.
 * @param {object} viewer The scene host the renderer is bound to.
 * @param {{fetch?: typeof fetch, now?: () => number,
 *   document?: Document}} [deps]
 * @returns {() => void} Detach.
 */
export function attachStarship(viewer, deps = {}) {
  const doc = deps.document ?? globalThis.document;
  const fetchImpl = deps.fetch ?? globalThis.fetch?.bind(globalThis);
  const wallNow = deps.now ?? (() => Date.now());
  const frame = findFrame(viewer);
  const draw = (() => {
    try {
      return drawOf(viewer);
    } catch {
      return null;
    }
  })();
  // A renderer without frames or drawing (a test stub, a headless host)
  // has nothing to show the flight on.
  if (!doc?.body || !frame?.on || !draw?.lines || !fetchImpl) return () => {};

  const models = draw.models?.({ id: 'starship-live-models' }) ?? null;
  const dots = draw.points({ id: 'starship-live-dots' });
  const lines = draw.lines({ id: 'starship-live-lines' });

  const state = reactive({
    show: false,
    hidden: read(STORE_HIDDEN),
    minimized: read(STORE_MIN),
    chip: null,
    name: '',
    status: null,
    clockS: NaN,
    altitudeKm: null,
    speedKmh: null,
    position: null,
    phase: null,
    next: null,
    booster: null,
    engines: null,
    last: null,
    following: false,
    canFollow: false,
  });

  let latest = null;
  let timer = null;
  let stopped = false;
  /** Feed position and motion per vehicle. */
  const motion = new Map();
  /** The simulation's altitude offset onto the broadcast reading. */
  const simAlt = { from: 0, to: 0, at: 0, set: false };
  /** One ship sample per drawn frame (see the module note). */
  let frameKey = 0;
  let sampleKey = -1;
  let sample = null;
  let followTarget = null;
  /** The continuous-frames hold while a ship is drawn. */
  let release = null;

  const sceneSeconds = () => (frame.time?.() ?? wallNow()) / 1000;
  const t0Of = () =>
    Number.isFinite(latest?.t0) ? latest.t0 : latest?.webcast?.t0;
  const liveVehicle = () =>
    latest?.vehicles?.find(
      (v) => v.live && v.veh === latest.focus && v.age <= LIVE_MAX_AGE_S,
    ) ??
    latest?.vehicles?.find((v) => v.live && v.age <= LIVE_MAX_AGE_S) ??
    null;

  function simAltOffset(seconds) {
    if (!simAlt.set) return 0;
    const f = Math.min(1, Math.max(0, (seconds - simAlt.at) / 300));
    return simAlt.from + (simAlt.to - simAlt.from) * f;
  }

  /** The simulated ship at `met`, with the broadcast altitude eased in. */
  function simPoint(simAt, met, seconds) {
    const p = simAt(met);
    if (!p) return null;
    const alt = p.alt + (p.phase === 'orbit' ? simAltOffset(seconds) : 0);
    return { ...p, alt, pos: ecef(p.lat, p.lon, alt) };
  }

  /**
   * The ship this frame: `{pos, hpr, url, met, simulated, heightM}`, taken
   * once per drawn frame at the scene time, or null.
   */
  function shipSample() {
    if (sampleKey === frameKey) return sample;
    sampleKey = frameKey;
    sample = null;
    if (state.hidden || !latest?.configured) return null;
    const seconds = sceneSeconds();
    const t0 = t0Of();
    const v = liveVehicle();
    const tl = boosterTimeline(latest.webcast);
    if (v) {
      const m = motion.get(v.veh);
      if (!m) return null;
      const dt = Math.min(EXTRAPOLATE_MAX_S, Math.max(0, seconds - m.at));
      const pos = m.vel ? add(m.p, scale(m.vel, dt)) : m.p;
      const up = geodeticSurfaceNormal(pos);
      const dir = m.vel && magnitude(m.vel) > 1 ? normalize(m.vel) : up;
      const met = sampleMet(v, t0) + dt;
      sample = {
        pos,
        hpr: headingPitchRollOfAxes(pos, modelAxes(pos, dir, null)),
        url: met < tl.staging ? MODELS.stack : MODELS.ship,
        met,
        simulated: false,
        heightM: toLonLatH(pos).height,
      };
      return sample;
    }
    const simAt = simulationFor(t0);
    if (!simAt) return null;
    const met = seconds - t0;
    const p = simPoint(simAt, met, seconds);
    if (!p) return null;
    const ahead = simPoint(simAt, met + 1, seconds);
    const up = geodeticSurfaceNormal(p.pos);
    const vel = ahead ? sub(ahead.pos, p.pos) : null;
    const dir = vel && magnitude(vel) > 0.1 ? normalize(vel) : up;
    const att = shipAttitude(met, dir, up, heldAt(simAt, t0, met));
    sample = {
      pos: p.pos,
      hpr: headingPitchRollOfAxes(p.pos, modelAxes(p.pos, att.nose, att.belly)),
      url: met < tl.staging ? MODELS.stack : MODELS.ship,
      met,
      simulated: true,
      phase: p.phase,
      lat: p.lat,
      lon: p.lon,
      heightM: p.alt,
    };
    return sample;
  }

  /** The cutoff attitude held fixed in space, at `met` (sim.js). */
  let heldRef = null;
  function heldAt(simAt, t0, met) {
    if (!heldRef) {
      const a = simAt(488);
      const b = simAt(489);
      if (!a || !b) return null;
      const pa = ecef(a.lat, a.lon, a.alt);
      heldRef = {
        nose: normalize(sub(ecef(b.lat, b.lon, b.alt), pa)),
        belly: scale(geodeticSurfaceNormal(pa), -1),
      };
    }
    return {
      nose: inertialTurn(heldRef.nose, met - 488),
      belly: inertialTurn(heldRef.belly, met - 488),
    };
  }

  /** Super Heavy after staging, on its estimated return, or null. */
  function boosterSample(met) {
    const tl = boosterTimeline(latest?.webcast);
    if (!(met >= tl.staging) || met >= BOOSTER_SHOW_UNTIL_S) return null;
    const t0 = t0Of();
    const v = liveVehicle();
    let stage = null;
    if (v && Number.isFinite(t0)) {
      let best = null;
      for (const p of v.trail ?? [])
        if (
          Number.isFinite(p[3]) &&
          (!best ||
            Math.abs(p[3] - t0 - tl.staging) <
              Math.abs(best[3] - t0 - tl.staging))
        )
          best = p;
      if (best && Math.abs(best[3] - t0 - tl.staging) < 30)
        stage = { lat: best[0], lon: best[1], alt: best[2] };
    } else {
      const simAt = simulationFor(t0);
      const s = simAt?.(tl.staging);
      if (s) stage = { lat: s.lat, lon: s.lon, alt: s.alt };
    }
    if (!stage) return null;
    const first = v?.trail?.[0];
    const site =
      first && first[2] < 1000 ? { lat: first[0], lon: first[1] } : PAD;
    const b = latest?.webcast?.on ? latest.webcast.booster?.alt : null;
    const now = boosterEstimate(
      stage,
      site,
      met,
      tl,
      Number.isFinite(b) ? b * 1000 : null,
    );
    const ahead = boosterEstimate(stage, site, met + 2, tl);
    const pos = ecef(now.lat, now.lon, now.alt);
    const up = geodeticSurfaceNormal(pos);
    const d = sub(ecef(ahead.lat, ahead.lon, ahead.alt), pos);
    // Engines first on the way down: the nose points against the motion.
    const nose =
      magnitude(d) > 0.5 && met > tl.apogee ? normalize(scale(d, -1)) : up;
    return {
      pos,
      hpr: headingPitchRollOfAxes(pos, modelAxes(pos, nose, null)),
      heightM: now.alt,
    };
  }

  /** The model's floor in drawing-buffer pixels at the eye's distance. */
  function minPixels(pos, heightM) {
    const eye = findCamera(viewer)?.pose?.()?.position;
    const d = eye ? distance(eye, pos) : MODEL_MAX_DISTANCE_M;
    return modelMinPixelSize(d, heightM) * (globalThis.devicePixelRatio || 1);
  }

  function drawFrame() {
    const ship = shipSample();
    const booster = ship ? boosterSample(ship.met) : null;
    if (models) {
      const items = [];
      if (ship)
        items.push({
          id: 'ship',
          pos: ship.pos,
          url: ship.url,
          orientation: ship.hpr,
          minPixelSize: minPixels(ship.pos, ship.heightM),
          maxScale: 200_000,
          displayRange: [0, MODEL_MAX_DISTANCE_M],
        });
      if (booster)
        items.push({
          id: 'booster',
          pos: booster.pos,
          url: MODELS.booster,
          orientation: booster.hpr,
          minPixelSize: minPixels(booster.pos, booster.heightM) * 0.8,
          maxScale: 200_000,
          displayRange: [0, MODEL_MAX_DISTANCE_M],
        });
      // Written for the frame already being drawn.
      models.upsert(items, { requestRender: false });
      const gone = ['ship', 'booster'].filter(
        (id) => !items.some((item) => item.id === id),
      );
      if (gone.length) models.remove(gone);
    }
    if (ship)
      dots.upsert(
        [
          {
            id: 'ship',
            pos: ship.pos,
            pixelSize: 8,
            color: ORANGE,
            outlineColor: '#ffffff',
            outlineWidth: 2,
            displayRange: [MODEL_MAX_DISTANCE_M * 0.78, Infinity],
            disableDepthTest: Infinity,
          },
        ],
        { requestRender: false },
      );
    else dots.remove(['ship']);
    // A moving ship needs every frame drawn; none, none.
    if (ship && !release) release = frame.holdContinuous('starship');
    else if (!ship && release) {
      release();
      release = null;
    }
    descentZoom(ship);
    frameKey += 1;
  }

  function labels() {
    const ship = shipSample();
    const entries = [];
    if (ship)
      entries.push({
        id: 'ship',
        position: () => shipSample()?.pos ?? ship.pos,
        variant: 'label',
        title: ship.simulated
          ? t('Starship (simulated from flight plan)')
          : state.name || t('Starship'),
      });
    const booster = ship ? boosterSample(ship.met) : null;
    if (booster)
      entries.push({
        id: 'booster',
        position: () => {
          const s = shipSample();
          return (s && boosterSample(s.met)?.pos) ?? booster.pos;
        },
        variant: 'label',
        title: t('Super Heavy (estimated)'),
      });
    setOverlayEntries(SOURCE, entries);
  }

  /** Lines: the flown track, its ground track and the paths ahead. */
  function drawLines() {
    const items = [];
    const v = liveVehicle();
    const t0 = t0Of();
    const seconds = sceneSeconds();
    if (v && !state.hidden) {
      const trail = v.trail?.length ? [...v.trail, [v.lat, v.lon, v.alt]] : [];
      if (trail.length > 1) {
        items.push({
          id: 'flown',
          positions: trail.map(([la, lo, h]) => ecef(la, lo, h)),
          widthPx: 3,
          mode: '3d',
          style: { kind: 'solid', color: ORANGE },
          depthFail: { kind: 'solid', color: [1, 0.54, 0.12, 0.7] },
        });
        items.push({
          id: 'ground',
          positions: trail.map(([la, lo]) => ecef(la, lo, 3000)),
          widthPx: 2,
          mode: 'geodesic',
          style: { kind: 'solid', color: [1, 0.54, 0.12, 0.55] },
        });
      }
      if (v.plan?.length > 1)
        items.push({
          id: 'plan',
          positions: v.plan.map(([la, lo, h]) => ecef(la, lo, h)),
          widthPx: 2,
          mode: '3d',
          style: { kind: 'dash', color: [1, 1, 1, 0.6], length: 14 },
          depthFail: { kind: 'dash', color: [1, 1, 1, 0.4], length: 14 },
        });
    } else if (!state.hidden) {
      const simAt = simulationFor(t0);
      const met = seconds - t0;
      if (simAt?.(met)) {
        // Every 5 s within 15 min of the ship (a 30 s chord sags about
        // 1 km under the orbit), every 30 s beyond.
        const track = (from, to) => {
          const pts = [];
          for (
            let t = Math.max(0, from);
            t <= to;
            t += Math.abs(t - met) < 900 ? 5 : 30
          ) {
            const p = simPoint(simAt, t, seconds);
            if (p) pts.push(p.pos);
          }
          return pts;
        };
        for (const [id, pts, alpha] of [
          ['past', track(met - 5400, met), 0.45],
          ['next', track(met, met + 5400), 0.75],
        ])
          if (pts.length > 1)
            items.push({
              id,
              positions: pts,
              widthPx: 2,
              mode: '3d',
              style: { kind: 'dash', color: [1, 1, 1, alpha], length: 14 },
              depthFail: {
                kind: 'dash',
                color: [1, 1, 1, alpha / 2],
                length: 14,
              },
            });
      }
    }
    lines.set(items);
  }

  /**
   * While following a descending ship below 120 km, ease the camera in to a
   * range equal to its height (600 m to 120 km): it only pulls in, so
   * orbiting and zooming closer still work.
   */
  function descentZoom(ship) {
    if (!ship || !following()) return;
    if (!(ship.heightM < 120_000)) return;
    const camera = findCamera(viewer);
    const offset = camera?.followOffset?.get?.();
    if (!offset) return;
    const range = magnitude(offset);
    const want = Math.min(120_000, Math.max(600, ship.heightM));
    if (!(range > want * 1.02)) return;
    camera.followOffset.set(
      scale(offset, (range + (want - range) * 0.03) / range),
    );
  }

  function following() {
    return Boolean(followTarget) && followedOf(viewer) === followTarget;
  }

  function releaseFollow() {
    if (following()) stopFollowing(viewer);
    if (followTarget) releaseSelection(SOURCE, 'ship');
    followTarget = null;
  }

  function startFollow() {
    if (!shipSample()) return;
    const camera = findCamera(viewer);
    if (!camera?.follow) return;
    followTarget = {
      key: `${SOURCE}:ship`,
      name: state.name || 'Starship',
      // The frame's sample, whatever instant is asked: as the ISS follow.
      position: () => shipSample()?.pos ?? null,
      frame: 'enu',
      viewFrom: { x: 0, y: -260_000, z: 110_000 },
    };
    claimSelection(SOURCE, 'ship', {
      subject: followTarget,
      origin: 'user',
      zoomAnchor: () => {
        const pos = shipSample()?.pos;
        return pos ? { position: pos } : null;
      },
    });
    camera.cancelFlight?.();
    camera.follow(followTarget);
  }

  function goTo() {
    const ship = shipSample();
    if (!ship) return;
    cameraOf(viewer).flyToBounds(
      { center: ship.pos, radius: 200 },
      {
        offset: { heading: 0, pitch: -0.95, range: 900_000 },
        durationS: 2.5,
        easing: 'cubicInOut',
      },
    );
  }

  /** The card's readings, once a second and after each poll. */
  function refreshCard() {
    const body = latest;
    const nowS = wallNow() / 1000;
    const wc = body?.webcast?.on ? body.webcast : null;
    const v = liveVehicle();
    const t0 = t0Of();
    const simAt = v ? null : simulationFor(t0);
    const simNow = simAt && Number.isFinite(t0) ? simAt(nowS - t0) : null;
    const showing = Boolean(body?.configured && (v || wc || simNow));
    const countdown =
      !showing && Number.isFinite(t0) && t0 > nowS && t0 - nowS < 6 * 3600;
    state.show = showing && !state.hidden;
    state.chip = showing
      ? state.hidden
        ? { kind: 'show', name: v?.name ?? body?.focusName ?? null }
        : null
      : countdown
        ? { kind: 'countdown', name: body?.focusName ?? null, inS: t0 - nowS }
        : null;
    state.canFollow = Boolean(v || simNow);
    state.following = following();
    if (!showing) return;
    const met =
      Number.isFinite(t0) && Math.abs(nowS - t0) < 86400 * 3
        ? nowS - t0
        : v
          ? (v.met ?? NaN) + v.age
          : (wc.met ?? NaN) + wc.age;
    const age = v ? v.age : wc ? wc.age : 0;
    state.name =
      v?.name ?? body?.focusName ?? (wc?.flight ? `Starship ${wc.flight}` : '');
    state.status =
      v || wc ? (age > 20 ? { stale: Math.round(age) } : 'live') : 'simulated';
    state.clockS = met;
    state.altitudeKm =
      v && Number.isFinite(v.alt)
        ? v.alt / 1000
        : (wc?.ship?.alt ?? (simNow ? simNow.alt / 1000 : null));
    state.speedKmh =
      v && Number.isFinite(v.spd) ? v.spd * 3.6 : (wc?.ship?.spd ?? null);
    state.position = v
      ? { lat: v.lat, lon: v.lon, simulated: false }
      : simNow
        ? { lat: simNow.lat, lon: simNow.lon, simulated: true }
        : null;
    state.phase =
      simNow && !wc
        ? SIM_PHASES[simNow.phase]
        : phaseOf(met, wc ?? body?.webcast);
    const next = Number.isFinite(met)
      ? nextEvent(met, wc ?? body?.webcast, t0)
      : null;
    state.next = next ? { label: next.label, inS: next.t - met } : null;
    const boo = wc?.booster;
    state.booster =
      boo && (Number.isFinite(boo.spd) || Number.isFinite(boo.alt))
        ? { altitudeKm: boo.alt, speedKmh: boo.spd }
        : null;
    state.engines = wc
      ? { booster: wc.engines?.booster ?? null, ship: wc.engines?.ship ?? null }
      : null;
    const seen = (wc?.events ?? []).filter((e) => e.met <= met);
    const last = seen[seen.length - 1];
    state.last = last
      ? { label: REAL_EVENT_LABELS[last.key] ?? null, met: last.met }
      : null;
  }

  function schedule() {
    if (stopped) return;
    clearTimeout(timer);
    const nowS = wallNow() / 1000;
    const t0 = t0Of();
    const soon = Number.isFinite(t0) && Math.abs(t0 - nowS) < 3600;
    const flying = simulationFor(t0)?.(nowS - t0);
    const wait =
      latest?.configured === false
        ? null
        : latest?.live || latest?.webcast?.on || soon || flying
          ? FAST_MS
          : SLOW_MS;
    if (wait !== null) timer = setTimeout(poll, wait);
  }

  async function poll() {
    if (doc.hidden) return schedule();
    try {
      const res = await fetchImpl(ROUTE, { cache: 'no-store' });
      if (res.ok) latest = await res.json();
    } catch {
      // Keep the last answer; a relay that stops answering stops updating.
    }
    for (const v of latest?.vehicles ?? [])
      if (v.live) motion.set(v.veh, feedMotion(v));
    const seconds = sceneSeconds();
    const t0 = t0Of();
    const simAt = simulationFor(t0);
    const p0 = simAt?.(seconds - t0);
    const real =
      p0?.phase === 'orbit' && latest?.webcast?.on
        ? latest.webcast.ship?.alt
        : null;
    const want = Number.isFinite(real) ? real * 1000 - p0.alt : 0;
    // The broadcast reads whole kilometres and flickers between two: follow
    // it only past that, over 5 min, so the ship never bobs on its orbit.
    if (!simAlt.set)
      Object.assign(simAlt, { from: want, to: want, at: seconds, set: true });
    else if (Math.abs(want - simAlt.to) > 1500)
      Object.assign(simAlt, {
        from: simAltOffset(seconds),
        to: want,
        at: seconds,
      });
    refreshCard();
    drawLines();
    labels();
    frame.requestRender('starship');
    schedule();
  }

  // The card.
  const host = doc.createElement('div');
  host.className = 'starship-live-host';
  doc.body.appendChild(host);
  const props = {
    state,
    actions: {
      goTo,
      follow: () => {
        if (following()) releaseFollow();
        else startFollow();
        refreshCard();
      },
      hide: () => {
        releaseFollow();
        state.hidden = true;
        write(STORE_HIDDEN, true);
        refreshCard();
        drawLines();
        labels();
      },
      show: () => {
        state.hidden = false;
        write(STORE_HIDDEN, false);
        refreshCard();
        drawLines();
        labels();
      },
      minimize: () => {
        state.minimized = !state.minimized;
        write(STORE_MIN, state.minimized);
      },
    },
  };
  const runtime = createUiRuntime();
  runtime.mount(StarshipCard, host, props);

  const offPreRender = frame.on('preRender', drawFrame);
  const clock = setInterval(() => {
    refreshCard();
    // Until frames are held, ask for one: the frame decides whether a ship
    // is drawn (and takes the hold) or not.
    if (!release) {
      frameKey += 1;
      frame.requestRender('starship');
    }
  }, 1_000);
  const onVisible = () => {
    if (!doc.hidden) poll();
  };
  doc.addEventListener('visibilitychange', onVisible);
  timer = setTimeout(poll, 3_000);

  return function detach() {
    stopped = true;
    clearTimeout(timer);
    clearInterval(clock);
    doc.removeEventListener('visibilitychange', onVisible);
    releaseFollow();
    offPreRender?.();
    release?.();
    models?.clear();
    dots.clear();
    lines.clear();
    clearOverlaySource(SOURCE);
    runtime.destroy();
    host.remove();
  };
}
