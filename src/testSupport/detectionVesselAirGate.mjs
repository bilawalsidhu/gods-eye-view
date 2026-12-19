/**
 * Runs of the detection goldens' harness (`detectionGolden.mjs`) over seeded
 * scenes of aircraft, vessels and satellites, for the aircraft rectangles
 * vessel labels avoid (`detection.js`, `_vesselAir*`): between solves they
 * are measured only where a vessel label is tested near them
 * (`_vesselAirHits`).
 *
 * A run is one scene (`vesselAirScene(spec)`) on one code path, in a process
 * of its own as the goldens' are (no run inherits another's module state):
 * `runVesselAirScene(spec, variant)`. Its frames are the goldens' records,
 * each with how many times this paint read where an aircraft of a source is
 * (`positions`) and how big it is (`brackets`), and whether it solved.
 *
 * `mainLogicTree()` is this checkout with the aircraft measured for vessel
 * labels on every paint, as before the gate: the logic to compare against.
 *
 *   node src/testSupport/detectionVesselAirGate.mjs --emit --spec <json>
 *     --variant <code path> --out <file>
 *     The child's mode: one run, written as JSON to `--out`.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as Cesium from 'cesium';
import { UNIT_TEST_NODE_FLAGS } from '../../scripts/run-unit-tests.mjs';
import {
  canonicalCodePath,
  loadVariant,
  mutantTree,
} from './detectionGoldenRun.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');

/** The vessel layer and its labels' key prefix. */
export const VESSELS = 'ais-live-vessels';

const ICON = Object.freeze({
  symPx: 20,
  trueSizeM: 60,
  curve: Object.freeze({
    near: 100_000,
    nearValue: 1.6,
    far: 20_000_000,
    farValue: 0.6,
  }),
});

/** A contact at `lon`, `lat`, `h`, with what the harness reads of one. */
function contact(lon, lat, h, sourceId, type, fields) {
  const truth = Cesium.Cartesian3.fromDegrees(lon, lat, h);
  return {
    position: Cesium.Cartesian3.clone(truth),
    sourceId,
    id: sourceId.toUpperCase(),
    metric: type === 'SEA' ? '12 kn' : 'FL350',
    type,
    headingDeg: 0,
    altitudeM: h,
    _lon: lon,
    _lat: lat,
    _h: h,
    _truth: truth,
    _pos: Cesium.Cartesian3.clone(truth),
    _icon: ICON,
    ...fields,
  };
}

/**
 * A seeded scene (`seed` names it, and so seeds its contacts): `flights`
 * aircraft, `vessels` vessels and `satellites` satellites over a region
 * around the camera's start, and `pairs` vessels each with an aircraft just
 * beside it, where the vessel's label would go; the vessels `vesselShift`
 * and the aircraft `flightShift` degrees east, and `nearFlights` more
 * aircraft south-west of the camera's start; the camera at `height`,
 * panning `pan` degrees east a frame, coming down by `descent` of its
 * height a frame and turning a little. With `port`, every layer hands a
 * source (as Hosted's do), else objects (as Core's do). Aircraft fly on
 * lerps; one vessel is selected (its card, no label) when `selected`.
 *
 * And, for the paths between solves:
 * - `flightNorth`: the aircraft that many degrees north besides;
 * - `flightLayer`: the aircraft layer's id (`military`, `local-adsb`);
 * - `nearLayer`: the `nearFlights` handed as objects by a layer of that id;
 * - `satsInFlights`: satellites handed by the aircraft layer;
 * - `idless`: that many more satellites, with no `sourceId` and no `id`
 *   (named by their row's index), the satellites then handed as objects;
 * - `pairsAt`: the pairs' vessels handed from that frame on, their
 *   aircraft from `pairFlightsAt` on (`pairsAt` unless given);
 * - `pairsGoneAt`: the pairs' vessels no longer handed from that frame on;
 * - `pairLabelsOffAt`: the pairs' vessels take no label from that frame on;
 * - `cardAt`: from that frame on, each pair's vessel has its own card open
 *   (its label then gives way to it, `own-overlay-card`);
 * - `contenderAt`: from that frame on, an aircraft of high interest
 *   `contenderPx` south of each pair's vessel, to outrank its label;
 * - `nearHiddenAt`: the `nearFlights` no longer handed from that frame on;
 * - `toggles`: `[layer index, off frame, on frame]` each, a layer switched
 *   off and on again;
 * - `spotlight`: `[from, to]`, the flights spotlit (ids ending in 7), in
 *   `spotlightMode` (`spotlight` or `isolate`), with the vessels too when
 *   `spotlightVessels`;
 * - `density`: `[frame, percent]`, the density set at that frame;
 * - `slotShuffle`: a source gives an aircraft's id another slot
 *   (`runVesselAirScene` patches `slotOf`).
 * @param {{seed: number, frames: number, height: number, port?: boolean,
 *   flights?: number, vessels?: number, satellites?: number, pairs?: number,
 *   pairOffsetPx?: number, selected?: boolean, spread?: number,
 *   vesselShift?: number, flightShift?: number, pan?: number,
 *   descent?: number, pairRise?: number, pairsAt?: number,
 *   pairFlightsAt?: number, pairLabelsOffAt?: number, nearFlights?: number,
 *   nearHiddenAt?: number, flightLayer?: string, satsInFlights?: number,
 *   idless?: number, toggles?: number[][], spotlight?: number[], spotlightMode?: string,
 *   spotlightVessels?: boolean,
 *   density?: number[], contenderAt?: number, contenderPx?: number,
 *   cardAt?: number,
 *   slotShuffle?: boolean, nearLayer?: string,
 *   flightNorth?: number,
 *   pairsGoneAt?: number}} spec
 */
export function vesselAirScene(spec) {
  const {
    frames,
    height,
    port = true,
    flights: flightCount = 400,
    vessels: vesselCount = 120,
    satellites: satCount = 60,
    pairs = 0,
    selected = false,
    spread = 40,
    vesselShift = 0,
    flightShift = 0,
    nearFlights = 0,
    pan = 0.01,
    descent = 0,
    pairsAt = 0,
    pairFlightsAt = pairsAt,
    pairLabelsOffAt = Infinity,
    nearHiddenAt = Infinity,
    flightLayer = 'flights',
    satsInFlights = 0,
    idless = 0,
    toggles = [],
    spotlight = null,
    density = null,
    contenderAt = Infinity,
    contenderPx = 24,
    cardAt = Infinity,
  } = spec;
  const lon0 = -40;
  const lat0 = 30;
  return {
    camera: { lon: lon0, lat: lat0, height },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames,
    dtMs: 27,
    build(random) {
      const at = (shift = 0) => [
        lon0 + shift + (random() - 0.5) * spread * 2,
        lat0 + (random() - 0.5) * spread,
      ];
      const flights = [];
      const vessels = [];
      for (let i = 0; i < flightCount; i++) {
        const [lon, lat] = at(flightShift);
        flights.push(
          contact(lon, lat + (spec.flightNorth ?? 0), 10_000, `f-${i}`, 'AIR'),
        );
      }
      const near = spec.nearLayer ? [] : flights;
      for (let i = 0; i < nearFlights; i++)
        near.push(
          contact(
            lon0 - 10 - random() * 10,
            lat0 - 10 - random() * 10,
            10_000,
            `f-n${i}`,
            'AIR',
          ),
        );
      for (let i = 0; i < satsInFlights; i++) {
        const [lon, lat] = at();
        flights.push(contact(lon, lat, 550_000, `fs-${i}`, 'SAT'));
      }
      for (let i = 0; i < vesselCount; i++) {
        const [lon, lat] = at(vesselShift);
        vessels.push(contact(lon, lat, 0, `v-${i}`, 'SEA'));
      }
      // About a pixel's metres at the screen's centre: the view is 60°
      // tall over 900 px.
      const offsetDeg =
        (height * 0.00128 * (spec.pairOffsetPx ?? 28)) / 111_320;
      for (let i = 0; i < pairs; i++) {
        const lon = lon0 + vesselShift + (random() - 0.5) * spread * 0.5;
        const lat = lat0 + (random() - 0.5) * spread * 0.25;
        vessels.push(
          contact(
            lon,
            lat,
            0,
            `pv-${i}`,
            'SEA',
            cardAt < Infinity
              ? { cardSourceId: 'vessel-cards', cardEntryId: `pv-${i}` }
              : {},
          ),
        );
        const dLon = offsetDeg / Math.cos((lat * Math.PI) / 180);
        flights.push(
          contact(
            lon + dLon,
            lat + offsetDeg * (spec.pairRise ?? 0.4),
            10_000,
            `pf-${i}`,
            'AIR',
          ),
        );
        // And a contender for its label, an aircraft `contenderPx` south.
        if (contenderAt < Infinity)
          flights.push(
            contact(
              lon,
              lat - (offsetDeg * contenderPx) / (spec.pairOffsetPx ?? 28),
              10_000,
              `pc-${i}`,
              'AIR',
              { salience: 3, interest: 9 },
            ),
          );
      }
      if (selected && vessels.length > 0)
        Object.assign(vessels[0], { skipLabel: true, selected: true });
      const sats = [];
      for (let i = 0; i < satCount; i++) {
        const [lon, lat] = at();
        sats.push(contact(lon, lat, 550_000, `s-${i}`, 'SAT'));
      }
      const layers = [
        { id: flightLayer, port, objects: flights },
        { id: VESSELS, port, objects: vessels },
        { id: 'satellites', port, objects: sats },
      ];
      if (spec.nearLayer)
        layers.push({ id: spec.nearLayer, port: false, objects: near });
      if (idless > 0) {
        const nameless = [];
        for (let i = 0; i < idless; i++) {
          const [lon, lat] = at();
          const obj = contact(lon, lat, 550_000, 'x', 'SAT');
          delete obj.sourceId;
          delete obj.id;
          nameless.push(obj);
        }
        layers[2] = {
          id: 'satellites',
          port: false,
          objects: [...sats, ...nameless],
        };
      }
      return layers;
    },
    cards:
      cardAt < Infinity
        ? (world) => {
            const anchored = world.layers[1].objects.filter((o) =>
              o.sourceId.startsWith('pv-'),
            );
            return {
              sourceId: 'vessel-cards',
              entries: (f) =>
                f < cardAt
                  ? []
                  : anchored.map((o) => ({
                      id: o.cardEntryId,
                      position: o._truth,
                      variant: 'card',
                      title: o.id,
                      placement: 'above',
                      collisionDomain: 'vessel-cards',
                      horizonCull: false,
                      edgeFade: 'none',
                    })),
            };
          }
        : undefined,
    after(world) {
      // Aircraft fly: a lerp from where each starts (a source's motion), or
      // moved each frame (`step`) where the layer hands objects.
      const t0 = world.clockMs();
      for (const obj of world.layers[0].objects) {
        obj._dLon = (Math.sin(obj._lon * 7.1) * 0.6) / 1000;
        obj._dLat = (Math.cos(obj._lat * 5.3) * 0.3) / 1000;
        if (!port) continue;
        obj._seg = {
          kind: 'lerp',
          from: Cesium.Cartesian3.fromDegrees(obj._lon, obj._lat, obj._h),
          to: Cesium.Cartesian3.fromDegrees(
            obj._lon + obj._dLon * 60_000,
            obj._lat + obj._dLat * 60_000,
            obj._h,
          ),
          t0,
          t1: t0 + 60_000,
        };
      }
    },
    step(f, world) {
      for (const layer of world.layers)
        for (const obj of layer.objects) {
          const id = obj.sourceId ?? '';
          if (id.startsWith('pv-')) {
            obj._hiddenByView =
              f < pairsAt || f >= (spec.pairsGoneAt ?? Infinity);
            obj.skipLabel = f >= pairLabelsOffAt;
          } else if (id.startsWith('pf-'))
            obj._hiddenByView = f < pairFlightsAt;
          else if (id.startsWith('pc-')) obj._hiddenByView = f < contenderAt;
          else if (id.startsWith('f-n')) obj._hiddenByView = f >= nearHiddenAt;
        }
      for (const [index, off, on] of toggles)
        if (f === off || f === on) {
          world.layers[index]._adapter._record = { enabled: f !== off };
          world.core.detection.markDetectionSourcesChanged();
        }
      if (density && f === density[0])
        world.core.detection.setDetectionTuning({ densityPct: density[1] });
      if (spotlight) {
        const spot = world.core.spotlight;
        if (f === spotlight[0])
          spot.setSpotlight({
            mode: spec.spotlightMode ?? 'spotlight',
            layers: spec.spotlightVessels
              ? [flightLayer, VESSELS]
              : [flightLayer],
            predicate: (_layerId, record) =>
              String(record?.sourceId ?? '').endsWith('7'),
          });
        if (f === spotlight[1]) spot.clearSpotlight();
      }
      if (!port && f > 0)
        for (const obj of world.layers[0].objects) {
          obj._lon += obj._dLon * 27;
          obj._lat += obj._dLat * 27;
          Cesium.Cartesian3.fromDegrees(
            obj._lon,
            obj._lat,
            obj._h,
            undefined,
            obj._truth,
          );
        }
      world.aim({
        lon: lon0 + f * pan,
        lat: lat0,
        height: height * (1 - descent) ** f,
        heading: f * 0.001,
      });
    },
  };
}

/**
 * This checkout with every aircraft row collected and measured for vessel
 * labels on every paint while vessels are on, none left to
 * `_vesselAirHits`: the main logic.
 */
export function mainLogicTree() {
  return mutantTree([
    [
      'trackVesselAir && isAircraftLayer\n            ? _pushHeldSourceRows(',
      'false\n            ? _pushHeldSourceRows(',
    ],
  ]);
}

/**
 * Run `spec`'s scene on the code path `variant` (`main`, `tree:<path>` or a
 * variant module) in a child process.
 * @returns {Promise<{frames: object[]}>}
 */
export function runVesselAirScene(spec, variant = 'main') {
  const dir = mkdtempSync(path.join(tmpdir(), 'detection-vessel-air-'));
  const out = path.join(dir, 'run.json');
  const args = [
    ...UNIT_TEST_NODE_FLAGS,
    fileURLToPath(import.meta.url),
    '--emit',
    '--spec',
    JSON.stringify(spec),
    '--variant',
    canonicalCodePath(variant),
    '--out',
    out,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: root,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const err = [];
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      try {
        if (code !== 0)
          throw new Error(`exited ${code}:\n${Buffer.concat(err)}`);
        resolve(JSON.parse(readFileSync(out, 'utf8')));
      } catch (error) {
        reject(error);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
}

/** A source's contact at `slot` is an aircraft (`f-…`, `pf-…`). */
const isAircraftId = (id) =>
  typeof id === 'string' && (id.startsWith('f-') || id.startsWith('pf-'));

async function emit(spec, variantSpec, out) {
  for (const name of ['log', 'info', 'debug'])
    console[name] = (...args) => console.error(...args);
  const { runScene } = await import('./detectionGolden.mjs');
  const variant = await loadVariant(variantSpec);
  const coreRoot = variant.root ?? root;
  const { DetectionRowReader, DetectionSource } = await import(
    pathToFileURL(path.join(coreRoot, 'src/data/detectionSource.js')).href
  );
  if (spec.slotShuffle) {
    // An aircraft's id at another slot than the one its source gives.
    const { slotOf } = DetectionSource.prototype;
    DetectionSource.prototype.slotOf = function (id) {
      const slot = slotOf.call(this, id);
      return slot >= 0 && isAircraftId(id) && this.high > 1
        ? (slot + 1) % this.high
        : slot;
    };
  }
  const phases = await import(
    pathToFileURL(path.join(coreRoot, 'src/data/detectionPhases.js')).href
  );
  const counts = { positions: 0, brackets: 0, solved: false };
  const { position, bracket } = DetectionRowReader.prototype;
  DetectionRowReader.prototype.position = function (cols, slot, xyz) {
    if (isAircraftId(cols.ids?.[slot])) counts.positions++;
    return position.call(this, cols, slot, xyz);
  };
  DetectionRowReader.prototype.bracket = function (cols, slot, xyz) {
    if (isAircraftId(cols.ids?.[slot])) counts.brackets++;
    return bracket.call(this, cols, slot, xyz);
  };
  let t = 0;
  phases.useDetectionPhaseTimeline({
    now: () => t++,
    measure(name) {
      if (name === 'detection:solve') counts.solved = true;
    },
    clearMeasures() {},
  });
  const perFrame = [];
  const result = await runScene(`vesselAir-${spec.seed}`, {
    scene: vesselAirScene(spec),
    variant: {
      ...variant,
      afterFrame(ctx) {
        perFrame.push({ ...counts });
        counts.positions = 0;
        counts.brackets = 0;
        counts.solved = false;
        return variant.afterFrame?.(ctx);
      },
    },
  });
  const frames = result.frames.map((frame, i) => ({
    ...frame,
    ...perFrame[i],
  }));
  writeFileSync(out, JSON.stringify({ frames }));
}

function option(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (!argv.includes('--emit')) {
    process.stderr.write(
      'Use --emit --spec <json> --variant <path> --out <file>\n',
    );
    process.exit(2);
  }
  await emit(
    JSON.parse(option(argv, '--spec')),
    option(argv, '--variant') ?? 'main',
    option(argv, '--out'),
  );
}
