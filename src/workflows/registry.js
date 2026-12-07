/**
 * Analysis workflows: each is one tool from the tool catalog
 * (src/tools/catalog.js), plus what it applies to and how its Setup form
 * asks for its arguments. Core registers the workflows that run without a
 * server; a host registers its own through the same registry.
 */

const WORKFLOW_ID = /^[a-z][a-z0-9_]{0,63}$/;
const PARAM = /^[a-z][A-Za-z0-9_]{0,63}$/;
/** Definitions made by defineWorkflow, so register() need not check them again. */
const DEFINED = new WeakSet();

/** What a run starts from: a picked entity, a drawn shape, the view, the world. */
export const WORKFLOW_SCOPES = Object.freeze([
  'entity',
  'aoi',
  'scene',
  'global',
]);
/** The ANALYSIS groups. */
export const WORKFLOW_GROUPS = Object.freeze(['verify', 'detect', 'monitor']);
/** The drawn shapes an `aoi` run can start from. */
export const WORKFLOW_GEOMETRY = Object.freeze(['point', 'line', 'polygon']);
/** The Setup form's control kinds. */
export const CONTROL_KINDS = Object.freeze([
  'number',
  'select',
  'toggle',
  'text',
  'date',
]);

const fail = (id, what) => {
  throw new TypeError(`Workflow ${id}: ${what}`);
};

const nameList = (id, value, allowed, what) => {
  if (value === undefined) return Object.freeze([]);
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string'))
    fail(id, `${what} must list names`);
  if (allowed && value.some((v) => !allowed.includes(v)))
    fail(id, `${what} must be among ${allowed.join(', ')}`);
  return Object.freeze([...new Set(value)]);
};

function defineControl(id, control) {
  const { param, kind, label, min, max, step, options } = control ?? {};
  const initial = control?.default;
  if (!PARAM.test(String(param))) fail(id, `a control needs a param name`);
  if (!CONTROL_KINDS.includes(kind))
    fail(id, `control ${param} has an unknown kind ${kind}`);
  if (label !== undefined && typeof label !== 'string')
    fail(id, `control ${param} label must be text`);
  if (kind === 'number') {
    for (const [key, value] of Object.entries({ min, max, step }))
      if (value !== undefined && !Number.isFinite(value))
        fail(id, `control ${param} ${key} must be a number`);
    if (min !== undefined && max !== undefined && min > max)
      fail(id, `control ${param} min is above max`);
    // The browser refuses to submit a number that is out of range or off
    // the step grid, which starts at min: the default must be one it takes.
    if (initial !== undefined) {
      if (!Number.isFinite(initial))
        fail(id, `control ${param} default must be a number`);
      if (
        (min !== undefined && initial < min) ||
        (max !== undefined && initial > max)
      )
        fail(id, `control ${param} default is out of range`);
      if (step !== undefined && min !== undefined) {
        const steps = (initial - min) / step;
        if (Math.abs(steps - Math.round(steps)) > 1e-9)
          fail(id, `control ${param} default is not on the step grid`);
      }
    }
  }
  const { when } = control;
  if (
    when !== undefined &&
    (!PARAM.test(String(when?.param)) ||
      when.param === param ||
      typeof when.value !== 'string')
  )
    fail(id, `control ${param} when needs another control's param and a value`);
  if (kind === 'select') {
    if (
      !Array.isArray(options) ||
      !options.length ||
      options.some((o) => typeof o?.value !== 'string')
    )
      fail(id, `control ${param} needs options with a value`);
  }
  return Object.freeze({
    ...control,
    ...(options
      ? { options: Object.freeze(options.map((o) => Object.freeze({ ...o }))) }
      : {}),
  });
}

/**
 * Validate and freeze a workflow definition.
 *
 * - `workflowId`: stable, lowercase with `_`; runs and links keep it.
 * - `tool`: the catalog tool a run calls.
 * - `phrases`: other English names a typed or spoken line may use for it
 *   ("cameras", "satellite pass"); its title always counts.
 * - `summary`: one English sentence on what a run finds, shown with its
 *   Setup (optional; `msg()`-marked for translation).
 * - `icon`: a Material Symbols name for its row (optional).
 * - `group`: one of WORKFLOW_GROUPS.
 * - `appliesTo.scopes`: what a run may start from (at least one).
 *   `appliesTo.layers` and `appliesTo.geometry`, when given, narrow where
 *   it is suggested (see workflowApplies). `appliesTo.moving: false` keeps
 *   a moving item (an aircraft, a ship, a satellite) from being where it
 *   runs.
 * - `controls`: Setup form hints, one per argument, `{param, kind, label?,
 *   min?, max?, step?, options?, default?, when?}`. `when: {param, value}`
 *   shows the control only while that other control holds that value.
 * - `toArgs(params, scope)`: the tool's arguments; by default the params.
 * - `collect(result, {params, scope})`: `{summary, evidence, fallbacks,
 *   steps, artifacts}` from the tool's result and the run's frozen input; by
 *   default the same keys of `result.data`.
 * @returns {Readonly<object>}
 */
export function defineWorkflow({
  workflowId,
  tool,
  title,
  summary,
  icon,
  phrases = [],
  group,
  appliesTo,
  controls = [],
  toArgs,
  collect,
}) {
  const id = String(workflowId);
  if (!WORKFLOW_ID.test(id))
    fail(id, 'workflowId must be lowercase words joined by _');
  if (typeof tool !== 'string' || !tool) fail(id, 'needs a tool name');
  if (typeof title !== 'string' || !title) fail(id, 'needs a title');
  for (const [key, value] of Object.entries({ summary, icon }))
    if (value !== undefined && (typeof value !== 'string' || !value))
      fail(id, `${key} must be text`);
  if (
    !Array.isArray(phrases) ||
    phrases.some((p) => typeof p !== 'string' || !p.trim())
  )
    fail(id, 'phrases must list words');
  if (!WORKFLOW_GROUPS.includes(group))
    fail(id, `group must be one of ${WORKFLOW_GROUPS.join(', ')}`);
  const scopes = nameList(
    id,
    appliesTo?.scopes,
    WORKFLOW_SCOPES,
    'appliesTo.scopes',
  );
  if (!scopes.length) fail(id, 'appliesTo.scopes must name at least one');
  if (!Array.isArray(controls)) fail(id, 'controls must be a list');
  const params = new Set();
  const frozenControls = controls.map((control) => {
    const defined = defineControl(id, control);
    if (params.has(defined.param))
      fail(id, `control ${defined.param} is listed twice`);
    params.add(defined.param);
    return defined;
  });
  for (const { param, when } of frozenControls)
    if (when && !params.has(when.param))
      fail(id, `control ${param} when names no control ${when.param}`);
  for (const [key, fn] of Object.entries({ toArgs, collect }))
    if (fn !== undefined && typeof fn !== 'function')
      fail(id, `${key} must be a function`);
  const def = Object.freeze({
    workflowId: id,
    tool,
    title,
    ...(summary ? { summary } : {}),
    ...(icon ? { icon } : {}),
    phrases: Object.freeze([
      ...new Set(phrases.map((p) => p.trim().toLowerCase())),
    ]),
    group,
    appliesTo: Object.freeze({
      layers: nameList(id, appliesTo?.layers, null, 'appliesTo.layers'),
      geometry: nameList(
        id,
        appliesTo?.geometry,
        WORKFLOW_GEOMETRY,
        'appliesTo.geometry',
      ),
      scopes,
      moving: appliesTo?.moving !== false,
    }),
    controls: Object.freeze(frozenControls),
    ...(toArgs ? { toArgs } : {}),
    ...(collect ? { collect } : {}),
  });
  DEFINED.add(def);
  return def;
}

/**
 * The workflow a name means, or null: its id ("live_cameras", "live
 * cameras"), its English title or one of its phrases, in any case.
 */
export function findWorkflow(defs, name) {
  const wanted = String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  if (!wanted) return null;
  return (
    defs.find(
      (def) =>
        def.workflowId === wanted.replace(/ /g, '_') ||
        def.title.toLowerCase() === wanted ||
        def.phrases.includes(wanted),
    ) ?? null
  );
}

/**
 * Whether a run of this workflow may start from a scope: its kind, a drawn
 * shape's geometry, and whether a moving item will do.
 */
export function scopeFits(def, scope) {
  if (!scope || !def?.appliesTo.scopes.includes(scope.kind)) return false;
  if (
    scope.kind === 'aoi' &&
    def.appliesTo.geometry.length &&
    !def.appliesTo.geometry.includes(scope.geometry)
  )
    return false;
  return !(scope.moving === true && def.appliesTo.moving === false);
}

/** A workflow's params as its controls start: each control's `default`. */
export function defaultParams(def) {
  return Object.fromEntries(
    (def?.controls ?? [])
      .filter((control) => control.default !== undefined)
      .map((control) => [control.param, control.default]),
  );
}

/**
 * Whether a workflow fits where the user is: the scope kind, plus the drawn
 * shape's geometry and the layer of the entity or the layers that are on,
 * where the workflow names them.
 * @param {object} def A defined workflow.
 * @param {{scope: string, geometry?: string, layer?: string,
 *   layers?: Iterable<string>}} where
 */
export function workflowApplies(def, { scope, geometry, layer, layers } = {}) {
  const { appliesTo } = def;
  if (!appliesTo.scopes.includes(scope)) return false;
  if (appliesTo.geometry.length && geometry !== undefined)
    if (!appliesTo.geometry.includes(geometry)) return false;
  if (!appliesTo.layers.length) return true;
  const on = new Set(layers ?? []);
  if (layer !== undefined) on.add(layer);
  return appliesTo.layers.some((name) => on.has(name));
}

/**
 * The workflows an application offers, in registration order.
 * @returns {{register: (def: object) => () => void, get: (id: string) =>
 *   (object|undefined), list: () => object[], subscribe: (fn: (list:
 *   object[]) => void) => () => void}} `register` takes a definition or the
 *   fields for one and returns its removal.
 */
export function createWorkflowRegistry() {
  const byId = new Map();
  const listeners = new Set();
  const list = () => [...byId.values()];
  const notify = () => {
    const snapshot = list();
    for (const fn of [...listeners]) fn(snapshot);
  };
  return Object.freeze({
    register(fields) {
      const def = DEFINED.has(fields) ? fields : defineWorkflow(fields);
      if (byId.has(def.workflowId))
        throw new TypeError(`Workflow ${def.workflowId} is already registered`);
      byId.set(def.workflowId, def);
      notify();
      return () => {
        if (byId.get(def.workflowId) !== def) return;
        byId.delete(def.workflowId);
        notify();
      };
    },
    get: (workflowId) => byId.get(workflowId),
    list,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  });
}
