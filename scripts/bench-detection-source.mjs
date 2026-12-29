/**
 * Detection over many aircraft, with their layer handing objects and with
 * it giving a detection source: per frame, what the layer's own placing and
 * sizing (objects only), the collection and the reading of rows cost, from
 * a CPU profile of the frames after a warm-up.
 *
 *   node scripts/bench-detection-source.mjs [count] [frames]
 *
 * The objects' layer places and sizes every contact each frame (`layerPlace`),
 * as a layer handing objects does; the source's layer writes its contacts'
 * columns once (their arcs hold) and then only starts each frame
 * (`sourceUpkeep`). `collect` and `readRows` are detection's own.
 */
import { Session } from 'node:inspector/promises';
import {
  runScene,
  portBenchScene,
} from '../src/testSupport/detectionGolden.mjs';

const count = Number(process.argv[2] ?? 50_000);
const frames = Number(process.argv[3] ?? 60);
const WARM = 20;

/** Self time (ms) by function over the profiled frames. */
async function profileRun(handObjects) {
  const session = new Session();
  session.connect();
  await session.post('Profiler.enable');
  await session.post('Profiler.setSamplingInterval', { interval: 100 });
  let profile = null;
  await runScene('bench', {
    scene: portBenchScene(count, frames),
    variant: {
      beforeInit(ctx) {
        ctx.world.handObjects = handObjects;
        // A source's layer moves nothing itself and writes its contacts
        // once: their arcs hold.
        ctx.world.placePorts = handObjects;
        ctx.world.portWritesOnce = !handObjects;
      },
      async afterFrame({ frame }) {
        if (frame === WARM - 1) await session.post('Profiler.start');
        if (frame === frames - 1)
          ({ profile } = await session.post('Profiler.stop'));
      },
    },
  });
  session.disconnect();
  const self = new Map();
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const dt = profile.timeDeltas;
  for (let i = 0; i < profile.samples.length; i++) {
    const node = byId.get(profile.samples[i]);
    const { functionName, url } = node.callFrame;
    const file = url.split('/').pop();
    const key = `${functionName || '(anon)'} ${file}`;
    self.set(key, (self.get(key) ?? 0) + (dt[i] ?? 0) / 1000);
  }
  return self;
}

const GROUPS = {
  // The layer's own work for objects: placing and sizing every contact.
  layerPlace: (k) =>
    /^(placePortLayer|sync|motionPosition|measure|measureRecede|drawn|motionCourse|headingFrame|eastNorthUpInto|sizeOrientedBracket|modelBracketHalfExtent|component|geodeticSurfaceNormalInto) /.test(
      k,
    ),
  // Detection's collection and row reading.
  collect: (k) =>
    /^(_collectDetectableObjects|_collectNonSolveDetectableObjects|_pushSourceRows|_pushSourceSlot|_collectSourceSlot|_visibleAt|_pushRow|_refreshSources|_sourceOf|add|trim|begin) detection(Source)?\.js$/.test(
      k,
    ),
  readRows: (k) =>
    /^(_readRow|pack|position|bracket|course|_measure|_turned|_fill|_rowBaseHalfExtents|_rowAboveHorizon|_projectRowAt|_rowRecord|_placeRecord|_rowObject|_fillRecord) detection(Source)?\.js$/.test(
      k,
    ),
  // Evaluating segments: the layer's (objects) or detection's (a source).
  motionEval: (k) => /^motionPositionAt /.test(k),
  sourceUpkeep: (k) =>
    /^(slotFor|setFlags|setType|setTier|setLabel|setMetric|setCard|setNumber|_commit|setMotion|setCourse|setIconSize|setFixedSize|setNoSize|setPoint|setOverride|setOrder|setRecede|setBracket|setHorizonCulls|beginFrame|_string|_code|_setString|touch) detectionSource\.js$/.test(
      k,
    ),
};

const measured = WARM < frames ? frames - WARM : 1;
for (const [label, handObjects] of [
  ['objects', true],
  ['source', false],
]) {
  const self = await profileRun(handObjects);
  const sums = {};
  let total = 0;
  for (const [k, ms] of self) {
    total += ms;
    for (const [g, test] of Object.entries(GROUPS))
      if (test(k)) sums[g] = (sums[g] ?? 0) + ms;
  }
  const perFrame = Object.fromEntries(
    Object.entries(sums).map(([g, ms]) => [g, +(ms / measured).toFixed(2)]),
  );
  console.log(
    `${label}: ${count} contacts, ms per frame:`,
    JSON.stringify({ ...perFrame, total: +(total / measured).toFixed(2) }),
  );
}
