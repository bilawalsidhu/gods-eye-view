/**
 * Runs of analysis workflows, kept for the session. A run freezes what it
 * was asked (the workflow's params and the resolved scope) when it starts,
 * calls the workflow's tool once through the tool catalog, and keeps what the
 * tool found: summary, steps, fallbacks, evidence and map overlays. Reopening
 * a run reads that record; it never calls the tool again.
 *
 * A live workflow's run (`def.live`, see registry.js) calls no tool: its
 * `start` puts something on the map (Recent Imagery's days over a place) and
 * the run holds it there until it is removed. One run per live workflow
 * holds the map (`liveOn`); a newer run of it takes over without `stop`, and
 * reopening an older one starts it again on its frozen place. `stop` is
 * called only when the map must let go: the holding run is removed or
 * cancelled.
 *
 * Every change replaces the run's record with a new frozen one, so a view can
 * hold records as they are and compare them by identity.
 */
import { TOOL_ERROR_CODES } from '../tools/catalog.js';
import { WORKFLOW_GEOMETRY } from './registry.js';
import { frozenCopy } from './frozenCopy.js';
import { placeOf } from './place.js';
import { englishText, msg } from '../i18n/marker.js';
import { bufferable, bufferProblem } from './bufferRules.js';

/** Where a run was started from. */
export const RUN_ORIGINS = Object.freeze([
  'ui',
  'omnibar',
  'chat',
  'voice',
  'mcp',
]);
/** A run's states; the last three are final. */
export const RUN_STATUSES = Object.freeze([
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
]);
/** Ended runs kept for the session, newest first; older ones are dropped. */
export const RUN_LIMIT = 50;

const ENDED = new Set(['succeeded', 'failed', 'cancelled']);
const MIN_POSITIONS = { point: 1, line: 2, polygon: 3 };

/** A request that cannot start: `code` is unknown_workflow, invalid_scope, invalid_request or busy. */
export class RunError extends Error {
  constructor(code, message, { runId = null } = {}) {
    super(message);
    this.name = 'RunError';
    this.code = code;
    this.runId = runId;
  }
}

const isPoint = (p) =>
  Number.isFinite(p?.lat) &&
  Number.isFinite(p?.lon) &&
  Math.abs(p.lat) <= 90 &&
  Math.abs(p.lon) <= 180;

/** Why a scope cannot start this workflow, or null when it can. */
function scopeProblem(def, scope) {
  const kind = scope?.kind;
  if (!def.appliesTo.scopes.includes(kind))
    return `${def.workflowId} starts from ${def.appliesTo.scopes.join(' or ')}, not ${kind}`;
  if (kind === 'entity') {
    if (typeof scope.layer !== 'string' || !scope.layer)
      return 'an entity scope needs its layer';
    if (typeof scope.id !== 'string' && !Number.isFinite(scope.id))
      return 'an entity scope needs its id';
    if (scope.position !== undefined && !isPoint(scope.position))
      return 'the entity position is not a point on the globe';
    if (
      def.appliesTo.layers.length &&
      !def.appliesTo.layers.includes(scope.layer)
    )
      return `${def.workflowId} does not start from an item of ${scope.layer}`;
    if (scope.moving === true && def.appliesTo.moving === false)
      return `${def.workflowId} does not start from a moving item`;
  }
  if (kind === 'aoi') {
    const { geometry, positions } = scope;
    if (!WORKFLOW_GEOMETRY.includes(geometry))
      return `an area scope is a ${WORKFLOW_GEOMETRY.join(', ')}`;
    if (
      def.appliesTo.geometry.length &&
      !def.appliesTo.geometry.includes(geometry)
    )
      return `${def.workflowId} does not start from a ${geometry}`;
    if (
      !Array.isArray(positions) ||
      positions.length < MIN_POSITIONS[geometry] ||
      !positions.every(isPoint)
    )
      return `a ${geometry} needs at least ${MIN_POSITIONS[geometry]} points on the globe`;
  }
  if (kind === 'scene') {
    const { west, south, east, north } = scope.bounds ?? {};
    if (
      !isPoint({ lat: south, lon: west }) ||
      !isPoint({ lat: north, lon: east }) ||
      south > north
    )
      return 'a scene scope needs its bounds';
  }
  return null;
}

const listOf = (value) => (Array.isArray(value) ? value : []);

/** JSON with object keys sorted, so equal data compares equal. */
const stableJson = (value) =>
  JSON.stringify(value, (key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((name) => [name, item[name]]),
        )
      : item,
  );

/** What a tool result holds for its run, unless the workflow says otherwise. */
const collectFromData = (result) => ({
  evidence: listOf(result?.data?.evidence),
  fallbacks: listOf(result?.data?.fallbacks),
  steps: listOf(result?.data?.steps),
  artifacts: listOf(result?.data?.artifacts),
});

const TOO_MANY_POINTS = msg(
  'This shape has too many points for a buffer. Simplify it, or run it without one.',
);
/** For a line or a point, which has no area without its buffer. */
const TOO_MANY_LINE_POINTS = msg(
  'This shape has too many points for a buffer. Simplify it first.',
);

/** A failure as a run shows it: a tool's own message, else only its kind. */
const failure = (error, scope) => {
  if (error?.name === 'ToolError' && TOOL_ERROR_CODES.includes(error.code))
    return { code: error.code, message: error.message };
  // The buffer's refusal (buffer.js), told as `nothingLeft` tells its own.
  if (error?.name === 'TooManyPointsError') {
    const text =
      scope?.geometry === 'polygon' ? TOO_MANY_POINTS : TOO_MANY_LINE_POINTS;
    return { code: 'refused', message: text, text, values: {} };
  }
  return { code: 'internal', message: 'The workflow stopped with an error.' };
};

/** How long a run may take, unless its workflow says otherwise. */
export const RUN_TIME_LIMIT_MS = 10 * 60_000;

const TOO_LONG = msg(
  'This run took longer than {minutes} minutes and was stopped. Try again, or run it on a smaller area.',
);
/** A run stopped by its time limit, told as `nothingLeft` tells its buffer. */
const tookTooLong = (limitMs) => {
  const minutes = Math.round(limitMs / 6_000) / 10;
  return {
    code: 'timeout',
    message: englishText(TOO_LONG, { minutes: String(minutes) }),
    text: TOO_LONG,
    values: { minutes },
  };
};

let fallbackSeq = 0;
const defaultId = () =>
  globalThis.crypto?.randomUUID?.() ??
  `run-${Date.now().toString(36)}-${(fallbackSeq += 1)}`;

/**
 * @param {object} options
 * @param {{get: (id: string) => ?object}} options.registry Workflows by id
 *   (src/workflows/registry.js).
 * @param {object|(() => (object|Promise<object>))} options.catalog The tool
 *   catalog (`get(name)`, `call(name, args, {signal})`), or a loader for it,
 *   called on the first run and again after a failed load.
 * @param {?object} [options.artifacts] Where runs keep their map overlays
 *   (src/workflows/artifacts.js); none: runs keep them as data only.
 * @param {number} [options.limit] Ended runs kept.
 */
export function createRuns({
  registry,
  catalog,
  artifacts = null,
  now = () => Date.now(),
  newId = defaultId,
  limit = RUN_LIMIT,
}) {
  /** runId → record, oldest first. */
  const records = new Map();
  /** runId → {controller, done, settle}. */
  const live = new Map();
  /** requestId → runId. */
  const byRequest = new Map();
  /** workflowId → the runId it is running. */
  const busy = new Map();
  /** Live workflowId → the runId that holds the map, starting or on. */
  const holders = new Map();
  const listeners = new Set();
  let loading = null;

  const list = () => [...records.values()].reverse();
  const publish = () => {
    const snapshot = list();
    for (const fn of [...listeners]) fn(snapshot);
  };
  const update = (runId, patch) => {
    const record = records.get(runId);
    if (!record) return null;
    const next = Object.freeze({ ...record, ...patch });
    records.set(runId, next);
    publish();
    return next;
  };

  const loadCatalog = () => {
    if (typeof catalog !== 'function') return Promise.resolve(catalog);
    loading ??= Promise.resolve()
      .then(() => catalog())
      .catch((error) => {
        loading = null;
        throw error;
      });
    return loading;
  };

  const finish = (runId, patch) => {
    const record = records.get(runId);
    if (!record || ENDED.has(record.status)) return;
    if (busy.get(record.workflowId) === runId) busy.delete(record.workflowId);
    const before = beforeReopen.get(runId);
    beforeReopen.delete(runId);
    if (before && patch.status !== 'succeeded') putBack(runId, before, patch);
    else update(runId, { ...patch, endedAt: now() });
    const entry = live.get(runId);
    live.delete(runId);
    clearTimeout(entry?.timer);
    entry?.settle(records.get(runId));
  };

  /** Restored runs whose overlays the registry does not hold yet. */
  const unstored = new Set();
  /** Holding live runs → their readout as last read, as JSON (`readoutChanged`). */
  const readoutSeen = new Map();
  /** Reopened live runs → their last ended result, while the rerun goes. */
  const beforeReopen = new Map();

  /** What `reopen` overwrites, as the run's last ended result had it. */
  const endedResult = (record) => ({
    status: record.status,
    startedAt: record.startedAt,
    endedAt: record.endedAt,
    summary: record.summary,
    error: record.error,
    kept: record.kept,
    // A run on the map read its readout live: what it showed is its result.
    keptView: record.liveOn ? readout(record) : (record.keptView ?? null),
    artifactsShown: record.artifactsShown,
    mapArtifacts: record.mapArtifacts,
    runScope: record.runScope,
  });

  /**
   * A rerun that ended with no result of its own (refused, failed or
   * cancelled): the run is its earlier result again, with that result's
   * time, and its overlays as they were. It no longer holds the map. Why a
   * rerun failed stays beside it (`rerunError`); a cancel was the person's.
   */
  const putBack = (runId, before, ended) => {
    artifacts?.clear(runId);
    const record = update(runId, {
      ...before,
      liveOn: false,
      rerunError:
        ended.status === 'failed' && ended.error
          ? frozenCopy(ended.error)
          : null,
    });
    // A kept run's overlays are handed over again on Show, readout and all.
    if (record.kept) unstored.add(runId);
    else if (record.mapArtifacts.length)
      artifacts?.set(runId, record.mapArtifacts);
    if (before.artifactsShown) showArtifacts(runId);
  };

  /** What a kept live run's workflow draws from `view`; null when it cannot. */
  const keptArtifacts = (record, view) => {
    if (!view) return null;
    try {
      const draw = registry.get(record.workflowId)?.live?.artifacts;
      return draw ? frozenCopy(listOf(draw(view))) : null;
    } catch {
      return null;
    }
  };

  // The API's showArtifacts; also how a put-back run's overlays come back.
  function showArtifacts(runId) {
    // A restored run's overlays were never stored with the registry: its
    // first Show hands them over.
    if (unstored.delete(runId)) {
      const record = records.get(runId);
      // A kept live run also draws what its workflow draws from its readout.
      const kept = keptArtifacts(record, record?.keptView) ?? [];
      artifacts?.set(runId, [...(record?.mapArtifacts ?? []), ...kept]);
    }
    const count = artifacts?.show(runId) ?? 0;
    if (records.has(runId))
      update(runId, { artifactsShown: Boolean(artifacts?.shown(runId)) });
    return count;
  }

  const forget = (runId) => {
    const record = records.get(runId);
    if (!record) return;
    artifacts?.clear(runId);
    unstored.delete(runId);
    readoutSeen.delete(runId);
    beforeReopen.delete(runId);
    records.delete(runId);
    if (record.requestId) byRequest.delete(record.requestId);
  };

  const prune = () => {
    for (const [runId, record] of records) {
      if (records.size <= limit) return;
      // The run that holds the map stays while it does.
      if (ENDED.has(record.status) && holders.get(record.workflowId) !== runId)
        forget(runId);
    }
  };

  /**
   * What a live run shows, as its workflow reads it now (`live.keep`), else
   * what it kept before. Plain data or null; a readout that cannot be copied
   * is dropped, so keeping a run never throws.
   */
  const readout = (record) => {
    try {
      const view = registry.get(record.workflowId)?.live?.keep?.(record);
      return view == null ? (record.keptView ?? null) : frozenCopy(view);
    } catch {
      return null;
    }
  };

  /** A live run off the map: its buffer's outline goes with its imagery. */
  const offMap = (runId) => {
    const record = records.get(runId);
    if (!record) return;
    const patch = {};
    if (record.liveOn) {
      patch.liveOn = false;
      // The readout is taken as the map lets go, while the run still has it.
      if (record.live) patch.keptView = readout(record);
      readoutSeen.delete(runId);
    }
    if (record.artifactsShown) {
      artifacts?.hide(runId);
      patch.artifactsShown = false;
    }
    if (Object.keys(patch).length) update(runId, patch);
  };

  /** The live run `runId` lets go of the map: `stop` once, if it held it. */
  const letGo = (runId) => {
    const record = records.get(runId);
    if (!record?.live || holders.get(record.workflowId) !== runId) return;
    holders.delete(record.workflowId);
    offMap(runId);
    const stop = registry.get(record.workflowId)?.live?.stop;
    try {
      const stopping = stop?.(records.get(runId));
      if (typeof stopping?.catch === 'function')
        stopping.catch((error) =>
          console.warn('[Runs] a live run did not stop:', error),
        );
    } catch (error) {
      console.warn('[Runs] a live run did not stop:', error);
    }
  };

  /** Run `runId` takes the map over from its workflow's holder, without `stop`. */
  const hold = (workflowId, runId) => {
    const previous = holders.get(workflowId);
    if (previous && previous !== runId) offMap(previous);
    holders.set(workflowId, runId);
  };

  // The same workflow, settings and place: one run, the newest.
  const forgetRepeats = (workflowId, input) => {
    const params = stableJson(input.params);
    const scope = stableJson(input.scope);
    for (const [runId, record] of records)
      if (
        record.workflowId === workflowId &&
        ENDED.has(record.status) &&
        stableJson(record.resolvedInput.params) === params &&
        stableJson(record.resolvedInput.scope) === scope
      )
        forget(runId);
  };

  const cancel = (runId) => {
    const entry = live.get(runId);
    if (!entry) return false;
    entry.controller.abort();
    letGo(runId);
    artifacts?.clear(runId);
    finish(runId, { status: 'cancelled', artifactsShown: false });
    return true;
  };

  /**
   * The scope a run works on: its area grown by its buffer, or as given.
   * Null when the buffer leaves nothing; the record keeps the original.
   */
  async function runScope(def, params, scope) {
    const km = params?.buffer_km;
    if (!km || !bufferable(def, scope)) return scope;
    const { bufferedScope } = await import('./buffer.js');
    return bufferedScope(scope, km);
  }

  /** A buffered area's outer rings, to draw dashed round the run's place. */
  const bufferArtifacts = (area) => {
    if (!area?.buffer) return [];
    const { type, coordinates } = area.outline;
    const outers =
      type === 'Polygon'
        ? [coordinates[0]]
        : coordinates.map((polygon) => polygon[0]);
    return outers.map((ring) => ({
      kind: 'outline',
      positions: ring.slice(0, -1).map(([lon, lat]) => ({ lat, lon })),
      dashed: true,
      label: '',
    }));
  };

  /**
   * A run whose shrink leaves nothing, saying which buffer: English in
   * `message`, and `text` with `values` for the page language (runText.js).
   */
  const NOTHING_LEFT = msg('A {km} km buffer leaves nothing of this area');
  const nothingLeft = (km) => ({
    code: 'refused',
    message: englishText(NOTHING_LEFT, {
      km: `${km < 0 ? '−' : '+'}${Math.abs(km)}`,
    }),
    text: NOTHING_LEFT,
    values: { km },
  });

  /** A live run's start: no tool, the workflow's own `start` over its place. */
  async function executeLive(runId, def, controller) {
    // Settle after the caller has its queued record, as a tool run does.
    await null;
    if (controller.signal.aborted) return;
    update(runId, { status: 'running', startedAt: now() });
    const record = records.get(runId);
    const { params, scope } = record.resolvedInput;
    const lose = () => {
      if (holders.get(def.workflowId) === runId) holders.delete(def.workflowId);
    };
    // This run already took the map from the last one; failing before its
    // own `start` must not leave that run's layer on with nobody holding it.
    const abandon = () => {
      const held = holders.get(def.workflowId) === runId;
      lose();
      if (!held) return;
      try {
        const stopping = def.live.stop?.(records.get(runId));
        if (typeof stopping?.catch === 'function')
          stopping.catch((error) =>
            console.warn('[Runs] a live run did not stop:', error),
          );
      } catch (error) {
        console.warn('[Runs] a live run did not stop:', error);
      }
    };
    let started = false;
    try {
      const area = await runScope(def, params, scope);
      if (controller.signal.aborted) return;
      if (area?.buffer) update(runId, { runScope: frozenCopy(area) });
      if (!area) {
        abandon();
        return finish(runId, {
          status: 'failed',
          liveOn: false,
          runScope: null,
          error: nothingLeft(params.buffer_km),
        });
      }
      started = true;
      const result = await def.live.start({
        place: placeOf(area),
        params,
        run: record,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (result?.refused) {
        lose();
        return finish(runId, {
          status: 'failed',
          liveOn: false,
          error: Object.freeze({
            code: 'refused',
            message: String(result.refused),
          }),
        });
      }
      const outlines = bufferArtifacts(area);
      if (artifacts && outlines.length) {
        artifacts.set(runId, outlines);
        artifacts.show(runId);
      }
      finish(runId, {
        status: 'succeeded',
        liveOn: holders.get(def.workflowId) === runId,
        summary: String(result?.summary ?? ''),
        // What chat and voice are told, when the card itself needs no line.
        toolSummary: result?.toolSummary ? String(result.toolSummary) : null,
        error: null,
        ...(outlines.length
          ? {
              mapArtifacts: frozenCopy(outlines),
              artifactsShown: Boolean(artifacts?.shown(runId)),
            }
          : {}),
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (started) lose();
      else abandon();
      finish(runId, {
        status: 'failed',
        liveOn: false,
        error: Object.freeze(failure(error, scope)),
      });
    }
  }

  /** Track a run as going: its abort, its `done` promise and the busy mark. */
  const track = (runId, workflowId) => {
    const controller = new AbortController();
    const limitMs = registry.get(workflowId)?.timeLimitMs ?? RUN_TIME_LIMIT_MS;
    const timer = setTimeout(() => {
      controller.abort();
      letGo(runId);
      finish(runId, {
        status: 'failed',
        liveOn: false,
        error: Object.freeze(tookTooLong(limitMs)),
      });
    }, limitMs);
    // Node: a run nobody waits for does not keep the process open.
    timer.unref?.();
    let settle;
    const done = new Promise((resolve) => {
      settle = resolve;
    });
    live.set(runId, { controller, done, settle, timer });
    busy.set(workflowId, runId);
    return controller;
  };

  async function execute(runId, def, controller) {
    const started = now();
    let client;
    try {
      client = await loadCatalog();
    } catch {
      return finish(runId, {
        status: 'failed',
        error: {
          code: 'unavailable',
          message: 'The tools could not be loaded.',
        },
      });
    }
    if (controller.signal.aborted) return;
    const { params, scope: given } = records.get(runId).resolvedInput;
    let toolName;
    try {
      toolName = def.toolFor?.(params) || def.tool;
    } catch (error) {
      // A host's tool pick that throws fails its run, not the runner.
      return finish(runId, {
        status: 'failed',
        error: Object.freeze(failure(error)),
      });
    }
    const tool = client?.get?.(toolName);
    if (!tool)
      return finish(runId, {
        status: 'failed',
        error: {
          code: 'unsupported',
          message: `${def.title} is not available here.`,
        },
      });
    update(runId, { status: 'running', startedAt: now() });
    const callStep = (status) => ({
      label: { text: def.title },
      status,
      ms: now() - started,
    });
    try {
      const scope = await runScope(def, params, given);
      if (controller.signal.aborted) return;
      if (!scope)
        return finish(runId, {
          status: 'failed',
          error: nothingLeft(params.buffer_km),
        });
      if (scope.buffer) update(runId, { runScope: frozenCopy(scope) });
      // The buffer is the run's, applied to the scope: a tool never sees it.
      const { buffer_km: _buffer, ...toolParams } = params;
      const args = def.toArgs ? def.toArgs(params, scope) : toolParams;
      const result = await client.call(toolName, args, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const found = (def.collect ?? collectFromData)(result, { params, scope });
      const kept = frozenCopy({
        summary: found?.summary ?? String(result?.summary ?? ''),
        toolSummary: String(result?.summary ?? ''),
        data: result?.data ?? null,
        steps: [callStep('succeeded'), ...listOf(found?.steps)],
        fallbacks: listOf(found?.fallbacks),
        evidence: listOf(found?.evidence),
        mapArtifacts: [...bufferArtifacts(scope), ...listOf(found?.artifacts)],
        // How the run's results are laid out ('passList'), when not as a list.
        layout: typeof found?.layout === 'string' ? found.layout : null,
      });
      if (artifacts && kept.mapArtifacts.length) {
        artifacts.set(runId, kept.mapArtifacts);
        artifacts.show(runId);
      }
      finish(runId, {
        status: 'succeeded',
        ...kept,
        artifactsShown: Boolean(artifacts?.shown(runId)),
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      finish(runId, {
        status: 'failed',
        steps: Object.freeze([Object.freeze(callStep('failed'))]),
        error: Object.freeze(failure(error, given)),
      });
    }
  }

  return Object.freeze({
    /**
     * Start a run, or return the run this `requestId` already started.
     * @param {{workflowId: string, params?: object, scope: object,
     *   requestId?: string, origin?: string, replaces?: string}} request
     *   `replaces`: a run this one takes the place of (Edit); it is forgotten
     *   without `stop`, as the new run takes the map over.
     * @returns {Readonly<object>} The run's record, queued.
     * @throws {RunError} Before anything runs, for a bad request or while
     *   the workflow has a run going.
     */
    start({
      workflowId,
      params = {},
      scope,
      requestId = null,
      origin = 'ui',
      replaces = null,
    }) {
      if (requestId !== null && byRequest.has(requestId))
        return records.get(byRequest.get(requestId));
      const def = registry.get(workflowId);
      if (!def)
        throw new RunError(
          'unknown_workflow',
          `No workflow named ${workflowId}`,
        );
      if (!RUN_ORIGINS.includes(origin))
        throw new RunError('invalid_request', `Unknown run origin ${origin}`);
      if (requestId !== null && typeof requestId !== 'string')
        throw new RunError('invalid_request', 'requestId must be text');
      const problem = scopeProblem(def, scope);
      if (problem) throw new RunError('invalid_scope', problem);
      // A buffer only where it grows an area; elsewhere it is no setting.
      let runParams = params;
      if (params && Object.hasOwn(params, 'buffer_km')) {
        const shape = bufferable(def, scope);
        if (shape) {
          const wrong = bufferProblem(params.buffer_km, shape);
          if (wrong) throw new RunError('invalid_request', wrong);
        } else {
          const { buffer_km: _dropped, ...rest } = params;
          runParams = rest;
        }
      }
      let resolvedInput;
      try {
        resolvedInput = frozenCopy({ params: runParams, scope, at: now() });
      } catch {
        throw new RunError(
          'invalid_request',
          'params and scope must be plain data',
        );
      }
      if (busy.has(workflowId))
        throw new RunError('busy', `${def.title} is already running`, {
          runId: busy.get(workflowId),
        });
      // An update keeps the name the person gave the run it replaces.
      const keptName =
        replaces !== null ? (records.get(replaces)?.name ?? null) : null;
      if (replaces !== null && records.has(replaces)) forget(replaces);
      // Run again, or Run pressed twice: the earlier run and its marks go.
      forgetRepeats(workflowId, resolvedInput);
      const runId = newId();
      records.set(
        runId,
        Object.freeze({
          runId,
          workflowId,
          title: def.title,
          // The person's own name for the run, or null for the default
          // (runText.js runName: its place and workflow).
          name: keptName,
          // Its place's name, which follows a drawn shape's renames.
          placeName: typeof scope.name === 'string' ? scope.name : null,
          origin,
          requestId,
          resolvedInput,
          status: 'queued',
          createdAt: now(),
          startedAt: null,
          endedAt: null,
          summary: null,
          toolSummary: null,
          data: null,
          steps: Object.freeze([]),
          fallbacks: Object.freeze([]),
          evidence: Object.freeze([]),
          mapArtifacts: Object.freeze([]),
          layout: null,
          artifactsShown: false,
          // The evidence item whose path shows with the overlays, or null.
          pathShown: null,
          error: null,
          live: Boolean(def.live),
          // False for a live run whose workflow never reads LIVE (registry.js `badge`).
          liveBadge: def.live ? def.live.badge !== false : false,
          // A live run that holds the map now.
          liveOn: false,
          // A live run's own view of its results, kept to reopen it so.
          viewState: null,
          // Restored from an earlier visit: listed, not drawn until shown.
          kept: false,
          // A live run's readout once it let go of the map (`live.keep`).
          keptView: null,
          // Moves when a holding live run's readout changes (`readoutChanged`).
          readoutRev: 0,
          // Why its last Run again failed, this visit; the run is still its
          // earlier result (`reopen`). Never kept across a reload.
          rerunError: null,
          // The buffered area it ran on, when it took a buffer; else null.
          runScope: null,
        }),
      );
      const controller = track(runId, workflowId);
      if (def.live) hold(workflowId, runId);
      if (requestId !== null) byRequest.set(requestId, runId);
      prune();
      publish();
      void (def.live ? executeLive : execute)(runId, def, controller);
      return records.get(runId);
    },
    /**
     * Start an ended live run again on its frozen input: its place is
     * searched anew and it takes the map over. Null for a run that is not
     * live or still going.
     * @throws {RunError} `busy` while another run of its workflow starts.
     */
    reopen(runId) {
      const record = records.get(runId);
      const def = record && registry.get(record.workflowId);
      if (!record?.live || !def?.live || live.has(runId)) return null;
      if (busy.has(record.workflowId))
        throw new RunError('busy', `${def.title} is already running`, {
          runId: busy.get(record.workflowId),
        });
      // Its result until the rerun has one: one that ends without (refused,
      // failed, cancelled) puts it back whole, time and all.
      beforeReopen.set(runId, endedResult(record));
      const controller = track(runId, record.workflowId);
      hold(record.workflowId, runId);
      // What it kept goes from the map and the record meanwhile: a rerun
      // draws and keeps its own.
      artifacts?.clear(runId);
      unstored.delete(runId);
      update(runId, {
        // Searched anew, it is a live run again, not the kept result.
        kept: false,
        keptView: null,
        rerunError: null,
        artifactsShown: false,
        status: 'running',
        startedAt: now(),
        endedAt: null,
        summary: null,
        error: null,
      });
      void executeLive(runId, def, controller);
      return records.get(runId);
    },
    /** The live workflow's run that holds the map (starting or on), or null. */
    liveRun(workflowId) {
      const runId = holders.get(workflowId);
      return runId ? (records.get(runId) ?? null) : null;
    },
    /**
     * The map let go of a live workflow's run elsewhere (its layer turned
     * off): the run stays listed, no longer live, and `stop` is not called.
     * Returns whether a run held the map.
     */
    release(workflowId) {
      const runId = holders.get(workflowId);
      if (!runId) return false;
      holders.delete(workflowId);
      const entry = live.get(runId);
      if (entry) {
        entry.controller.abort();
        finish(runId, { status: 'cancelled', liveOn: false });
      }
      // Its outline goes too, shown since the run it restarts.
      offMap(runId);
      return true;
    },
    /**
     * The workflow of live run `runId` saw its readout change (days arrived,
     * another day shown): while the run holds the map, its `readoutRev` moves
     * if `live.keep` now reads differently, so a keep hook hears of it. A
     * change `keep` leaves out (a picture loading) moves nothing.
     */
    readoutChanged(runId) {
      const record = records.get(runId);
      if (
        !record?.live ||
        !record.liveOn ||
        !ENDED.has(record.status) ||
        holders.get(record.workflowId) !== runId
      )
        return;
      const seen = stableJson(readout(record));
      if (seen === readoutSeen.get(runId)) return;
      readoutSeen.set(runId, seen);
      update(runId, { readoutRev: (record.readoutRev ?? 0) + 1 });
    },
    /**
     * Draw a kept live run's overlays again from `view` (its `keptView`
     * unless given) through its workflow's `live.artifacts`: for a host whose
     * panel narrows what an earlier visit's result shows. A hidden run stays
     * hidden, and its next Show draws them. Returns whether they were set.
     */
    redrawKept(runId, view) {
      const record = records.get(runId);
      if (!artifacts || !record?.live || !record.kept) return false;
      const drawn = keptArtifacts(record, view ?? record.keptView);
      if (!drawn) return false;
      unstored.delete(runId);
      artifacts.set(runId, [...record.mapArtifacts, ...drawn]);
      return true;
    },
    /** Keep a live run's view of its results (plain data), to reopen it so. */
    saveViewState(runId, state) {
      const record = records.get(runId);
      if (!record?.live) return;
      const next = state == null ? null : frozenCopy(state);
      if (stableJson(next) === stableJson(record.viewState)) return;
      update(runId, { viewState: next });
    },
    /**
     * Give a run the person's own name; empty text gives it back its
     * default. The run's record, or null for an unknown run.
     */
    rename(runId, name) {
      if (!records.has(runId)) return null;
      const next = typeof name === 'string' && name.trim() ? name.trim() : null;
      return records.get(runId).name === next
        ? records.get(runId)
        : update(runId, { name: next });
    },
    /**
     * Drawn shape `markId` is now called `name`: every run on it takes the
     * new place name. Returns how many changed.
     */
    renamePlace(markId, name) {
      if (typeof name !== 'string' || !name) return 0;
      const changed = [];
      for (const [runId, record] of records)
        if (
          record.resolvedInput.scope?.markId === markId &&
          record.placeName !== name
        ) {
          records.set(runId, Object.freeze({ ...record, placeName: name }));
          changed.push(runId);
        }
      if (changed.length) publish();
      return changed.length;
    },
    /**
     * Take a live run off the map (Hide on map): `stop` is called and the
     * run stays listed, to be opened again. Returns whether it held the map.
     */
    stopLive(runId) {
      const record = records.get(runId);
      if (!record?.live || holders.get(record.workflowId) !== runId)
        return false;
      cancel(runId);
      letGo(runId);
      return true;
    },
    /**
     * The runs worth keeping across a reload, newest first, as plain data:
     * ended runs only, a live run that holds the map with its readout as it
     * is now. Runs still going, a live run still starting included, are left
     * out. Nothing is drawn.
     */
    keptRecords() {
      const out = [];
      for (const record of [...records.values()].reverse()) {
        if (!ENDED.has(record.status)) continue;
        const holding =
          record.live &&
          record.liveOn &&
          holders.get(record.workflowId) === record.runId;
        let keptView = record.keptView ?? null;
        if (holding) {
          keptView = readout(record);
          // What a keep hook saves: `readoutChanged` compares with it.
          readoutSeen.set(record.runId, stableJson(keptView));
        }
        try {
          out.push(
            frozenCopy({
              ...record,
              kept: true,
              requestId: null,
              artifactsShown: false,
              pathShown: false,
              liveOn: false,
              rerunError: null,
              ...(record.live && { keptView }),
            }),
          );
        } catch {
          // A record that cannot be copied as plain data is not kept.
        }
        if (out.length >= RUN_LIMIT) break;
      }
      return out;
    },
    /**
     * Add runs from `keptRecords`, hidden, with their own times. Unknown
     * workflows, ids already listed and non-objects are skipped. An earlier
     * run of the same place is not replaced. Returns the ids added.
     */
    restore(list) {
      const added = [];
      for (const given of Array.isArray(list) ? list : []) {
        if (!given || typeof given !== 'object') continue;
        const { runId, workflowId } = given;
        if (typeof runId !== 'string' || !runId || records.has(runId)) continue;
        const def = registry.get(workflowId);
        if (!def) continue;
        let record;
        try {
          record = frozenCopy({
            ...given,
            kept: true,
            requestId: null,
            artifactsShown: false,
            pathShown: false,
            liveOn: false,
            rerunError: null,
          });
        } catch {
          continue;
        }
        if (!ENDED.has(record.status) || !record.resolvedInput) continue;
        records.set(runId, record);
        unstored.add(runId);
        added.push(runId);
      }
      if (!added.length) return added;
      // Oldest first, as the list reads them, whatever order they came in.
      const ordered = [...records.values()].sort(
        (a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0),
      );
      records.clear();
      for (const record of ordered) records.set(record.runId, record);
      prune();
      publish();
      return added.filter((runId) => records.has(runId));
    },
    /** The run's final record once it ends; null for an unknown run. */
    done(runId) {
      const entry = live.get(runId);
      if (entry) return entry.done;
      return Promise.resolve(records.get(runId) ?? null);
    },
    /** Stop a queued or running run; false when there is none. */
    cancel,
    /** Forget a run and remove its overlays, cancelling it first if needed. */
    clear(runId) {
      if (!records.has(runId)) return false;
      cancel(runId);
      letGo(runId);
      forget(runId);
      publish();
      return true;
    },
    get: (runId) => records.get(runId) ?? null,
    /** Runs, newest first. */
    list,
    /** Draw a run's stored overlays again; returns how many are drawn. */
    showArtifacts,
    hideArtifacts(runId) {
      artifacts?.hide(runId);
      if (records.has(runId)) update(runId, { artifactsShown: false });
    },
    /**
     * Show evidence item `index`'s path (its `track`, with its `band`, the
     * ground its sensor covers beside it, and `inView`, the stretch from
     * rise to set its `trackView` names, with `before` or `after` where it
     * rises before the window searched or sets after it) with the run's
     * overlays, in place of any other item's; the shown one hides it again, unless Hide on map
     * took it off, when it draws it again. Returns whether a path now shows.
     */
    showPath(runId, index) {
      const record = records.get(runId);
      const track = record?.evidence[index]?.track;
      if (!artifacts || !record || !Array.isArray(track) || track.length < 2)
        return false;
      const next =
        record.pathShown === index && record.artifactsShown ? null : index;
      const { label, band, trackView, window, pass } = record.evidence[index];
      // The points from rise to set, with those times: a host may mark them.
      const inView =
        Array.isArray(trackView) &&
        trackView[0] >= 0 &&
        trackView[1] < track.length &&
        trackView[0] < trackView[1] &&
        window?.from &&
        window?.to
          ? {
              positions: track.slice(trackView[0], trackView[1] + 1),
              from: window.from,
              to: window.to,
              ...(pass?.before === true && { before: true }),
              ...(pass?.after === true && { after: true }),
            }
          : null;
      artifacts.set(runId, [
        ...record.mapArtifacts,
        ...(next === null
          ? []
          : [
              {
                kind: 'track',
                positions: track,
                label: typeof label === 'string' ? label : '',
                ...(Array.isArray(band) && band.length > 0 && { band }),
                ...(inView && { inView }),
              },
            ]),
      ]);
      artifacts.show(runId);
      update(runId, {
        pathShown: next,
        artifactsShown: Boolean(artifacts.shown(runId)),
      });
      return next !== null;
    },
    /** `fn(list)` after every change; returns its removal. */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  });
}
