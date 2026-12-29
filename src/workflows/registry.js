/**
 * Analysis workflows: each is one tool from the tool catalog
 * (src/tools/catalog.js), or a live run that holds something on the map
 * (`live`), plus what it applies to and how its Setup form asks for its
 * arguments. Core registers the workflows that run without a
 * server; a host registers its own through the same registry.
 */
import { formatCoordinateLabel } from '../search/coordinateParser.js';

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
/**
 * The Setup form's control kinds. `chips` picks any number of its options
 * (its value is a list), as does `picks`, a dropdown of ticks; `segmented`
 * and `slider` pick one of them, the slider stepping through them in order.
 * `place` is a place typed or picked on the globe, `{label, lat?, lon?}` or
 * null (Directions' From and To). A control's `labelContext` is the i18n
 * context its label is translated in (a route's "From", not a date range's).
 */
export const CONTROL_KINDS = Object.freeze([
  'number',
  'select',
  'toggle',
  'text',
  'date',
  'chips',
  'picks',
  'segmented',
  'slider',
  'place',
]);
/** A place field's name is cut to this many characters. */
const PLACE_LABEL_MAX = 200;
/**
 * How opening a run from the list frames the camera: its place, the district
 * around its point, the orbit above it, its item, or not at all.
 */
export const WORKFLOW_FRAMES = Object.freeze([
  'place',
  'district',
  'orbit',
  'item',
  'none',
]);
/**
 * The TOOLS sections that list a workflow's row outside Workflows, in panel
 * order: what the workflow looks at.
 */
export const WORKFLOW_SECTIONS = Object.freeze([
  'map',
  'imagery',
  'movement',
  'heat',
  'places',
  'cameras',
]);
/** The control kinds that pick among their `options`. */
const OPTION_KINDS = Object.freeze([
  'select',
  'chips',
  'picks',
  'segmented',
  'slider',
]);
/** The control kinds whose value is a list of their options. */
const LIST_KINDS = Object.freeze(['chips', 'picks']);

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
  if (
    control.labelContext !== undefined &&
    (typeof control.labelContext !== 'string' || !control.labelContext)
  )
    fail(id, `control ${param} labelContext must be text`);
  if (
    control.heading !== undefined &&
    (typeof control.heading !== 'string' || !control.heading)
  )
    fail(id, `control ${param} heading must be text`);
  if (
    control.pickOnOpen !== undefined &&
    (kind !== 'place' || typeof control.pickOnOpen !== 'boolean')
  )
    fail(id, `control ${param} pickOnOpen is for a place, true or false`);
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
      !['string', 'boolean'].includes(typeof when.value))
  )
    fail(id, `control ${param} when needs another control's param and a value`);
  if (OPTION_KINDS.includes(kind)) {
    if (
      !Array.isArray(options) ||
      !options.length ||
      options.some((o) => typeof o?.value !== 'string')
    )
      fail(id, `control ${param} needs options with a value`);
    // A slider steps between its options: one option has nowhere to go.
    if (kind === 'slider' && options.length < 2)
      fail(id, `control ${param} needs two or more options`);
    const values = options.map((o) => o.value);
    if (LIST_KINDS.includes(kind)) {
      if (
        initial !== undefined &&
        (!Array.isArray(initial) || initial.some((v) => !values.includes(v)))
      )
        fail(id, `control ${param} default must list its options' values`);
    } else if (kind !== 'select' && initial !== undefined) {
      if (!values.includes(initial))
        fail(id, `control ${param} default must be one of its options`);
    }
  }
  // A switch or a slider always shows one of its options, so a run takes
  // one too: the first, when the definition names none.
  const shownFirst =
    (kind === 'segmented' || kind === 'slider') && initial === undefined
      ? { default: options[0].value }
      : kind === 'place'
        ? { default: null }
        : {};
  return Object.freeze({
    ...control,
    ...shownFirst,
    ...(Array.isArray(initial) ? { default: Object.freeze([...initial]) } : {}),
    ...(options
      ? { options: Object.freeze(options.map((o) => Object.freeze({ ...o }))) }
      : {}),
  });
}

/**
 * Validate and freeze a workflow definition.
 *
 * - `workflowId`: stable, lowercase with `_`; runs and links keep it.
 * - `tool`: the catalog tool a run calls; or
 * - `live: {start, stop, panel}`: a run that holds something on the map
 *   until it is removed (see src/workflows/runs.js). `start({place, params,
 *   run, signal})` resolves `{summary?, artifacts?}` (overlays of its
 *   own, kept with the run), or `{refused}` with the reason the
 *   place cannot be used; `stop(run)` takes it off the map; `panel` is the
 *   component its run shows in place of the evidence list; `mapToggle`
 *   (optional boolean, default true) is false where Hide and Show on map
 *   would mean nothing, and the run card then leaves that action out;
 *   `badge` (optional boolean, default true) is false where the run's
 *   result is a moment, not a feed (a count), and its card and row then
 *   never read LIVE; `keep(run)` (optional) returns plain data, the
 *   readout the run keeps once it lets go of the map and across a reload
 *   (runs.js `keptView`), or null; `artifacts(keptView)` (optional) returns
 *   the map overlays Show draws for a kept run (src/workflows/artifacts.js);
 *   `tell(run, {signal})` (optional) resolves the English line chat and voice
 *   are told of a finished run, when its card needs none, or null. It may wait
 *   for what the run turned on (the run itself is over); `signal` aborts when
 *   the answer cannot wait longer, and `tell` then says what it knows.
 * - `phrases`: other English names a typed or spoken line may use for it
 *   ("cameras", "satellite pass"); its title always counts.
 * - `phraseParams`: `{phrase: params}`, phrases that also set params ("iss
 *   pass" asks for the ISS); each counts as a phrase (see defaultParams).
 * - `summary`: one English sentence on what a run finds, shown with its
 *   Setup (optional; `msg()`-marked for translation).
 * - `needs`: one English sentence on how to get a place it can run on, said
 *   after a refusal of one it cannot (optional; `msg()`-marked).
 * - `icon`: a Material Symbols name for its row (optional).
 * - `group`: one of WORKFLOW_GROUPS.
 * - `timeLimitMs`: how long a run may take before it is stopped (optional;
 *   ten minutes otherwise).
 * - `appliesTo.scopes`: what a run may start from (at least one).
 *   `appliesTo.layers` and `appliesTo.geometry`, when given, narrow where
 *   it is suggested (see workflowApplies) and which items and shapes a run
 *   starts from. `appliesTo.moving: false` keeps
 *   a moving item (an aircraft, a ship, a satellite) from being where it
 *   runs. `appliesTo.placeBox: true` runs a place found by name on the box
 *   around it, not on its boundary (ships off a port city, whose boundary
 *   ends at the shore).
 * - `controls`: Setup form hints, one per argument, `{param, kind, label?,
 *   min?, max?, step?, maxLength?, options?, default?, when?, head?}`.
 *   `maxLength` is the longest text `run_workflow` may set. `when: {param, value}`
 *   shows the control only while that other control holds that value (a
 *   string, or true or false for a toggle); `heading` is a line Setup shows
 *   above the control, for it and the controls after it (Directions' Avoid);
 *   `unbuffered: true` only while the run has no buffer; `head: true` shows
 *   its value in a run's head line (runHead.js).
 * - `frame`: how opening a run frames the camera, one of WORKFLOW_FRAMES
 *   (optional).
 * - `section`: the TOOLS section that lists its row, one of
 *   WORKFLOW_SECTIONS; without it, the row is under Workflows.
 * - `inTools`: false for a workflow that nothing in TOOLS can start (its runs
 *   come from a button elsewhere): it gets no row there. True by default.
 * - `runWhenSet`: for a workflow placed by its own `place` fields (its only
 *   scope is `global`; `placedByFields` on the definition), Setup runs it as
 *   soon as the last place is set, unless another field was changed first.
 * - `buffer`: false when a buffer round the area would change nothing (the
 *   workflow uses only its centre); true by default. `buffers` on the
 *   definition says whether Setup offers one: only where an area may run.
 * - `toArgs(params, scope)`: the tool's arguments; by default the params.
 * - `toolFor(params)`: the tool a run with these params calls, when it is
 *   not `tool` (a name typed into a control asks for another search);
 *   nothing returned means `tool`.
 * - `collect(result, {params, scope})`: `{summary, evidence, fallbacks,
 *   steps, artifacts}` from the tool's result and the run's frozen input; by
 *   default the same keys of `result.data`.
 * - `setupPanel: {component, params, inputs?}`: a panel of the workflow's own that
 *   Setup shows under its controls (a list of satellite passes to pick
 *   from), given `place` (the scope Runs on shows, or null), `params` (the
 *   values so far) and `setParam(name, value)`; it may set only the
 *   `params` it names, none of them a control's, and Run passes them on as
 *   they are. `inputs` describes, as a control, those of them that may also
 *   be set by name (`run_workflow`); `whole` keeps a number to whole ones.
 * - `warning(params)`: for params that ask for a slow run, `{title, detail}`
 *   (translated when asked) that Setup shows before it runs, with Cancel and Run
 *   anyway; null otherwise. An optional `exact(signal)` on it resolves to a
 *   more exact `{title?, detail?}` (a count read from a catalog) that Setup
 *   swaps in while the card is open, or null to keep it.
 * - `fromWords({said, where, params, scopeOf, scopes, signal})`: for a workflow that
 *   starts from things of its own a person names (a cable, one satellite
 *   pass), what a `run_workflow` request means by them; Setup never calls it.
 *   `said` is the place as said ('' for none, or the drawn shape), `where`
 *   the place it points at otherwise (here, selected, drawn, view), `params`
 *   the values given, and `scopes` the places a run can start now
 *   (src/app/workflows.js runScopes). `scopeOf(name)` resolves the scope of a
 *   place by name, `scopeOf('')` that of the area or place given beside the
 *   words, `scopeOf()` the one the usual rules would run on; each null when
 *   there is none. `fromWords` resolves
 *   null to go on as any workflow does; `{scope?, params?, note?}`, where to
 *   run and values to set, with a sentence that says what was picked;
 *   `{candidates, say}` when the person must choose, each `{id, name}` with
 *   an `id` that `said` may be; or `{refused}`, why not.
 * @returns {Readonly<object>}
 */
export function defineWorkflow({
  workflowId,
  tool,
  title,
  summary,
  needs,
  icon,
  phrases = [],
  phraseParams = {},
  group,
  appliesTo,
  controls = [],
  toArgs,
  toolFor,
  collect,
  warning,
  setupPanel,
  fromWords,
  live,
  frame,
  section,
  inTools = true,
  buffer = true,
  runWhenSet = false,
  timeLimitMs,
}) {
  const id = String(workflowId);
  if (!WORKFLOW_ID.test(id))
    fail(id, 'workflowId must be lowercase words joined by _');
  if (live !== undefined) {
    if (tool !== undefined) fail(id, 'takes either a tool or live, not both');
    if (
      typeof live?.start !== 'function' ||
      typeof live.stop !== 'function' ||
      !live.panel ||
      typeof live.panel !== 'object'
    )
      fail(id, 'live needs start, stop and panel');
    if (live.mapToggle !== undefined && typeof live.mapToggle !== 'boolean')
      fail(id, 'live.mapToggle must be true or false');
    if (live.badge !== undefined && typeof live.badge !== 'boolean')
      fail(id, 'live.badge must be true or false');
    if (live.keep !== undefined && typeof live.keep !== 'function')
      fail(id, 'live.keep must be a function');
    if (live.tell !== undefined && typeof live.tell !== 'function')
      fail(id, 'live.tell must be a function');
    if (live.artifacts !== undefined && typeof live.artifacts !== 'function')
      fail(id, 'live.artifacts must be a function');
    if (toArgs !== undefined || collect !== undefined)
      fail(id, 'live workflows take no toArgs or collect');
    if (toolFor !== undefined) fail(id, 'live workflows take no toolFor');
  } else if (typeof tool !== 'string' || !tool)
    fail(id, 'needs a tool name or live');
  if (toolFor !== undefined && typeof toolFor !== 'function')
    fail(id, 'toolFor must be a function');
  // setTimeout fires at once above 2^31 - 1 ms.
  if (
    timeLimitMs !== undefined &&
    !(Number.isFinite(timeLimitMs) && timeLimitMs > 0 && timeLimitMs < 2 ** 31)
  )
    fail(id, 'timeLimitMs must be a time in milliseconds');
  if (frame !== undefined && !WORKFLOW_FRAMES.includes(frame))
    fail(id, `frame must be one of ${WORKFLOW_FRAMES.join(', ')}`);
  if (section !== undefined && !WORKFLOW_SECTIONS.includes(section))
    fail(id, `section must be one of ${WORKFLOW_SECTIONS.join(', ')}`);
  if (typeof inTools !== 'boolean') fail(id, 'inTools must be true or false');
  if (typeof title !== 'string' || !title) fail(id, 'needs a title');
  for (const [key, value] of Object.entries({ summary, needs, icon }))
    if (value !== undefined && (typeof value !== 'string' || !value))
      fail(id, `${key} must be text`);
  if (
    !Array.isArray(phrases) ||
    phrases.some((p) => typeof p !== 'string' || !p.trim())
  )
    fail(id, 'phrases must list words');
  if (
    !phraseParams ||
    typeof phraseParams !== 'object' ||
    Object.values(phraseParams).some((p) => !p || typeof p !== 'object')
  )
    fail(id, 'phraseParams must map phrases to params');
  const presets = Object.fromEntries(
    Object.entries(phraseParams).map(([p, values]) => [
      phraseKey(p),
      Object.freeze({ ...values }),
    ]),
  );
  if (Object.keys(presets).some((p) => !p))
    fail(id, 'phraseParams must map phrases to params');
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
  if (typeof buffer !== 'boolean') fail(id, 'buffer must be true or false');
  const params = new Set();
  const frozenControls = controls.map((control) => {
    const defined = defineControl(id, control);
    if (params.has(defined.param))
      fail(id, `control ${defined.param} is listed twice`);
    params.add(defined.param);
    return defined;
  });
  // Setup takes the place from the fields: no Runs on, no area, no buffer.
  const placedByFields =
    scopes.length === 1 &&
    scopes[0] === 'global' &&
    frozenControls.some((control) => control.kind === 'place');
  if (typeof runWhenSet !== 'boolean' || (runWhenSet && !placedByFields))
    fail(id, 'runWhenSet is for a workflow placed by its place fields');
  for (const { param, when } of frozenControls)
    if (when && !params.has(when.param))
      fail(id, `control ${param} when names no control ${when.param}`);
  if (setupPanel !== undefined) {
    const component = setupPanel?.component;
    if (
      !component ||
      (typeof component !== 'object' && typeof component !== 'function')
    )
      fail(id, 'setupPanel needs a component');
    if (
      !Array.isArray(setupPanel.params) ||
      !setupPanel.params.length ||
      setupPanel.params.some((p) => typeof p !== 'string' || !p)
    )
      fail(id, 'setupPanel must name its params');
    for (const param of setupPanel.params)
      if (params.has(param))
        fail(id, `${param} is both a control and a setupPanel param`);
      else if (param === 'buffer_km')
        fail(id, "buffer_km is Setup's own Buffer, not a setupPanel param");
    if (
      setupPanel.inputs !== undefined &&
      (!Array.isArray(setupPanel.inputs) ||
        setupPanel.inputs.some((i) => !setupPanel.params.includes(i?.param)))
    )
      fail(id, 'setupPanel.inputs must describe its params');
  }
  for (const [key, fn] of Object.entries({
    toArgs,
    collect,
    warning,
    fromWords,
  }))
    if (fn !== undefined && typeof fn !== 'function')
      fail(id, `${key} must be a function`);
  const def = Object.freeze({
    workflowId: id,
    ...(live
      ? {
          live: Object.freeze({
            start: live.start,
            stop: live.stop,
            panel: live.panel,
            mapToggle: live.mapToggle ?? true,
            badge: live.badge ?? true,
            ...(live.keep ? { keep: live.keep } : {}),
            ...(live.tell ? { tell: live.tell } : {}),
            ...(live.artifacts ? { artifacts: live.artifacts } : {}),
          }),
        }
      : { tool }),
    title,
    ...(summary ? { summary } : {}),
    ...(needs ? { needs } : {}),
    ...(icon ? { icon } : {}),
    phrases: Object.freeze([
      ...new Set([...phrases.map(phraseKey), ...Object.keys(presets)]),
    ]),
    phraseParams: Object.freeze(presets),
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
      ...(appliesTo?.placeBox === true ? { placeBox: true } : {}),
    }),
    controls: Object.freeze(frozenControls),
    // Setup offers a buffer round an area (src/workflows/bufferRules.js).
    buffers: buffer && scopes.includes('aoi'),
    // Kept, so a definition spread into a replacement keeps its buffer off.
    ...(buffer ? {} : { buffer: false }),
    placedByFields,
    runWhenSet,
    ...(timeLimitMs === undefined ? {} : { timeLimitMs }),
    ...(frame ? { frame } : {}),
    ...(section ? { section } : {}),
    ...(inTools ? {} : { inTools: false }),
    ...(toArgs ? { toArgs } : {}),
    ...(toolFor ? { toolFor } : {}),
    ...(collect ? { collect } : {}),
    ...(warning ? { warning } : {}),
    ...(fromWords ? { fromWords } : {}),
    ...(setupPanel
      ? {
          setupPanel: Object.freeze({
            component: setupPanel.component,
            params: Object.freeze([...new Set(setupPanel.params)]),
            ...(setupPanel.inputs
              ? {
                  inputs: Object.freeze(
                    setupPanel.inputs.map((input) => defineControl(id, input)),
                  ),
                }
              : {}),
          }),
        }
      : {}),
  });
  DEFINED.add(def);
  return def;
}

/**
 * The workflow a name means, or null: its id ("live_cameras", "live
 * cameras"), its English title or one of its phrases, in any case.
 */
export function findWorkflow(defs, name) {
  const wanted = phraseKey(name);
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
  // A workflow that names its layers reads those items and no others.
  if (
    scope.kind === 'entity' &&
    def.appliesTo.layers.length &&
    !def.appliesTo.layers.includes(scope.layer)
  )
    return false;
  return !(scope.moving === true && def.appliesTo.moving === false);
}

/** A phrase as phrases are kept: trimmed, lowercase, single spaces. */
function phraseKey(phrase) {
  return String(phrase ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * A workflow's params as its controls start: each control's `default` (a
 * list as a copy the form may replace), with the params of the phrase the
 * line used, when it sets any.
 */
export function defaultParams(def, phrase) {
  const copy = (value) => (Array.isArray(value) ? [...value] : value);
  const params = Object.fromEntries(
    (def?.controls ?? [])
      .filter((control) => control.default !== undefined)
      .map((control) => [control.param, copy(control.default)]),
  );
  const preset = phrase ? def?.phraseParams?.[phraseKey(phrase)] : null;
  for (const [param, value] of Object.entries(preset ?? {}))
    params[param] = copy(value);
  return params;
}

/**
 * A control's value as a run takes it: a number clamped to its range (an
 * emptied field gives its default), a segmented or slider choice kept only
 * if it is one of the control's options, a chips or picks list kept to its
 * options in their order (a picks value saved as one word is that one).
 */
export function cleanControlValue(control, value) {
  if (control.kind === 'number') {
    if (value === '' || value == null) return control.default;
    let number = Number(value);
    if (!Number.isFinite(number)) return control.default;
    if (control.min !== undefined) number = Math.max(control.min, number);
    if (control.max !== undefined) number = Math.min(control.max, number);
    return number;
  }
  if (control.kind === 'place') return cleanPlace(value);
  // A select keeps what it holds, as it always has.
  if (!OPTION_KINDS.includes(control.kind) || control.kind === 'select')
    return value;
  const values = control.options.map((option) => option.value);
  if (LIST_KINDS.includes(control.kind)) {
    const list = Array.isArray(value)
      ? value
      : control.kind === 'picks' && typeof value === 'string'
        ? [value]
        : [];
    const picked = new Set(list);
    return values.filter((v) => picked.has(v));
  }
  return values.includes(value) ? value : control.default;
}

/** Whether a text is a day as a date field holds one, "2026-02-28". */
function isDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  // A day past its month's end (30 February) comes back as another one.
  const time = Date.parse(`${value}T00:00:00Z`);
  return (
    Number.isFinite(time) && new Date(time).toISOString().startsWith(value)
  );
}

function numberProblem({ min, max, whole }, value) {
  if (!Number.isFinite(value)) return 'must be a number';
  if (whole && !Number.isInteger(value)) return 'must be a whole number';
  if (!(value < min) && !(value > max)) return null;
  if (min === undefined) return `must be ${max} or less`;
  if (max === undefined) return `must be ${min} or more`;
  return `must be from ${min} to ${max}`;
}

/**
 * Why a value given by name (`run_workflow`'s params) is not one the control
 * takes, as "must be from 1 to 50", or null when it is. Where the form cleans
 * a value (cleanControlValue), a caller is told: a changed value would answer
 * another question. A place may be a name, still to be looked up.
 */
export function controlProblem(control, value) {
  const { kind } = control;
  if (kind === 'number') return numberProblem(control, value);
  if (kind === 'toggle')
    return typeof value === 'boolean' ? null : 'must be true or false';
  if (kind === 'date')
    return isDay(value) ? null : 'must be a date, YYYY-MM-DD';
  if (kind === 'text') {
    if (typeof value !== 'string') return 'must be text';
    return value.length > control.maxLength
      ? `must be at most ${control.maxLength} characters`
      : null;
  }
  if (kind === 'place') {
    const name = typeof value === 'string' ? value : value?.label;
    const named = typeof name === 'string' && name.length <= PLACE_LABEL_MAX;
    const taken =
      typeof value === 'string'
        ? named && value.trim() !== ''
        : placeIsSet(value) && (name === undefined || named);
    return taken ? null : 'must be a place name or {label, lat, lon}';
  }
  const values = control.options.map((option) => option.value);
  const listed = values.join(', ');
  if (LIST_KINDS.includes(kind))
    return Array.isArray(value) && value.every((v) => values.includes(v))
      ? null
      : `must be a list of any of ${listed}`;
  return values.includes(value) ? null : `must be one of ${listed}`;
}

/** Whether a control shows with these settings: its `when`, where it has one. */
export const controlShown = ({ when }, params) =>
  !when || params?.[when.param] === when.value;

/** Whether a place field's value has its point on the globe. */
export function placeIsSet(value) {
  return (
    Number.isFinite(value?.lat) &&
    Number.isFinite(value?.lon) &&
    Math.abs(value.lat) <= 90 &&
    Math.abs(value.lon) <= 180
  );
}

/**
 * A place field's value as a run takes it: its name, trimmed and cut, and
 * its point when it is one on the globe; a point with no name is named by
 * its coordinates. Null for no place.
 */
function cleanPlace(value) {
  if (!value || typeof value !== 'object') return null;
  const point = placeIsSet(value) ? { lat: value.lat, lon: value.lon } : null;
  let label =
    typeof value.label === 'string'
      ? value.label.trim().slice(0, PLACE_LABEL_MAX)
      : '';
  if (!label && point) label = formatCoordinateLabel(point.lat, point.lon);
  if (!label) return null;
  return { label, ...point };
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
 * @returns {{register: (def: object) => () => void, replace: (def: object)
 *   => () => void, get: (id: string) => (object|undefined), list: () =>
 *   object[], subscribe: (fn: (list: object[]) => void) => () => void}}
 *   `register` takes a definition or the fields for one and returns its
 *   removal. `replace` puts one in the place of the registered workflow
 *   with its id (a host's own version of it) and returns the undo.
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
    replace(fields) {
      const def = DEFINED.has(fields) ? fields : defineWorkflow(fields);
      const before = byId.get(def.workflowId);
      if (!before)
        throw new TypeError(`Workflow ${def.workflowId} is not registered`);
      byId.set(def.workflowId, def);
      notify();
      return () => {
        if (byId.get(def.workflowId) !== def) return;
        byId.set(def.workflowId, before);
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
