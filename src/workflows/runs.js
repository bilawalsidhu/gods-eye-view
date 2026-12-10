/**
 * Runs of analysis workflows, kept for the session. A run freezes what it
 * was asked (the workflow's params and the resolved scope) when it starts,
 * calls the workflow's tool once through the tool catalog, and keeps what the
 * tool found: summary, steps, fallbacks, evidence and map overlays. Reopening
 * a run reads that record; it never calls the tool again.
 *
 * Every change replaces the run's record with a new frozen one, so a view can
 * hold records as they are and compare them by identity.
 */
import { TOOL_ERROR_CODES } from '../tools/catalog.js';
import { WORKFLOW_GEOMETRY } from './registry.js';
import { frozenCopy } from './frozenCopy.js';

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
  constructor(code, message, { runId = null, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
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

/** A failure as a run shows it: a tool's own message, else only its kind. */
const failure = (error) =>
  error?.name === 'ToolError' && TOOL_ERROR_CODES.includes(error.code)
    ? { code: error.code, message: error.message }
    : { code: 'internal', message: 'The workflow stopped with an error.' };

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
    update(runId, { ...patch, endedAt: now() });
    const entry = live.get(runId);
    live.delete(runId);
    entry?.settle(records.get(runId));
  };

  const forget = (runId) => {
    const record = records.get(runId);
    if (!record) return;
    artifacts?.clear(runId);
    records.delete(runId);
    if (record.requestId) byRequest.delete(record.requestId);
  };

  const prune = () => {
    for (const [runId, record] of records) {
      if (records.size <= limit) return;
      if (ENDED.has(record.status)) forget(runId);
    }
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
    artifacts?.clear(runId);
    finish(runId, { status: 'cancelled', artifactsShown: false });
    return true;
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
    const tool = client?.get?.(def.tool);
    if (!tool)
      return finish(runId, {
        status: 'failed',
        error: {
          code: 'unsupported',
          message: `${def.title} is not available here.`,
        },
      });
    update(runId, { status: 'running', startedAt: now() });
    const { params, scope } = records.get(runId).resolvedInput;
    const callStep = (status) => ({
      label: { text: def.title },
      status,
      ms: now() - started,
    });
    try {
      const args = def.toArgs ? def.toArgs(params, scope) : { ...params };
      const result = await client.call(def.tool, args, {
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
        mapArtifacts: listOf(found?.artifacts),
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
        error: Object.freeze(failure(error)),
      });
    }
  }

  return Object.freeze({
    /**
     * Start a run, or return the run this `requestId` already started.
     * @param {{workflowId: string, params?: object, scope: object,
     *   requestId?: string, origin?: string}} request
     * @returns {Readonly<object>} The run's record, queued.
     * @throws {RunError} Before anything runs, for a bad request or while
     *   the workflow has a run going.
     */
    start({ workflowId, params = {}, scope, requestId = null, origin = 'ui' }) {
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
      let resolvedInput;
      try {
        resolvedInput = frozenCopy({ params, scope, at: now() });
      } catch (cause) {
        throw new RunError(
          'invalid_request',
          'params and scope must be plain data',
          { cause },
        );
      }
      if (busy.has(workflowId))
        throw new RunError('busy', `${def.title} is already running`, {
          runId: busy.get(workflowId),
        });
      // Run again, or Run pressed twice: the earlier run and its marks go.
      forgetRepeats(workflowId, resolvedInput);
      const runId = newId();
      const controller = new AbortController();
      let settle;
      const done = new Promise((resolve) => {
        settle = resolve;
      });
      records.set(
        runId,
        Object.freeze({
          runId,
          workflowId,
          title: def.title,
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
          artifactsShown: false,
          // The evidence item whose path shows with the overlays, or null.
          pathShown: null,
          error: null,
        }),
      );
      live.set(runId, { controller, done, settle });
      busy.set(workflowId, runId);
      if (requestId !== null) byRequest.set(requestId, runId);
      prune();
      publish();
      void execute(runId, def, controller);
      return records.get(runId);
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
      forget(runId);
      publish();
      return true;
    },
    get: (runId) => records.get(runId) ?? null,
    /** Runs, newest first. */
    list,
    /** Draw a run's stored overlays again; returns how many are drawn. */
    showArtifacts(runId) {
      const count = artifacts?.show(runId) ?? 0;
      if (records.has(runId))
        update(runId, { artifactsShown: Boolean(artifacts?.shown(runId)) });
      return count;
    },
    hideArtifacts(runId) {
      artifacts?.hide(runId);
      if (records.has(runId)) update(runId, { artifactsShown: false });
    },
    /**
     * Show evidence item `index`'s path (its `track`, with its `band`, the
     * ground its sensor covers beside it) with the run's overlays, in place
     * of any other item's; the shown one hides it again, unless Hide on map
     * took it off, when it draws it again. Returns whether a path now shows.
     */
    showPath(runId, index) {
      const record = records.get(runId);
      const track = record?.evidence[index]?.track;
      if (!artifacts || !record || !Array.isArray(track) || track.length < 2)
        return false;
      const next =
        record.pathShown === index && record.artifactsShown ? null : index;
      const { label, band } = record.evidence[index];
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
