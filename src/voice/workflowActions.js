/**
 * `run_workflow`: start an analysis workflow (src/workflows/) by voice or
 * typed chat on a named place, a spot, or here (the selected item, the newest
 * drawn shape or the view, as TOOLS ▸ Workflows offers them), and answer with
 * the run's summary once it ends, or on an area by id (one resolve_area
 * drew, or a drawn one) with a buffer. The run shows in Context ▸ Runs as
 * any other does; the camera stays where it is, unless the workflow itself
 * frames what it found (Directions). `params` sets the workflow's own
 * controls by name. A workflow that starts from things of its own (a cable,
 * a satellite pass) reads their names itself (registry.js `fromWords`).
 */
import { exactPlace } from '../search/partialMatch.js';
import { bufferable, bufferProblem } from '../workflows/bufferRules.js';
import { namedPlaceScope, outlinedScope } from '../workflows/placeOutline.js';
import {
  DRAWN_WORDS,
  drawnOption,
  namedAreaOption,
  outlineKey,
  viewArea,
} from '../workflows/placeScope.js';
import {
  cleanControlValue,
  controlProblem,
  defaultParams,
  findWorkflow,
  controlShown,
  placeIsSet,
  scopeFits,
} from '../workflows/registry.js';

const ACTION = 'run_workflow';
/**
 * How long an answer waits for its run, from the call. Below CALL_TURN_MS (35 s,
 * realtimeProtocol.js): past that the call reads as failed while the run goes on.
 */
const ANSWER_WAIT_MS = 25_000;
/** How long a workflow's `tell` has to say what it knows, once the answer can wait no longer. */
const LAST_WORD_MS = 100;

/** What a live run's `tell` says of it, or null: its line is never worth failing the answer. */
async function toldOf(def, run, signal, left) {
  let timer;
  const tooLate = left.then(
    () =>
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), LAST_WORD_MS);
      }),
  );
  try {
    return (
      (await Promise.race([def.live.tell(run, { signal }), tooLate])) || null
    );
  } catch (error) {
    console.warn(`[RunWorkflow] ${def.workflowId} could not say more:`, error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const refusal = (code, say, extra = {}) => ({
  ok: false,
  action: ACTION,
  code,
  error: say,
  say,
  ...extra,
});
const NO_SCOPE = {
  selected: 'Nothing with a position is selected.',
  drawn: 'Draw or select a shape first.',
};

/** Answers that are a spot, not an area: typed coordinates, a landmark. */
const SPOT_TYPES = new Set(['coordinate', 'point_of_interest']);

/**
 * A geocoded place as `placeScope` reads it: a city or region with its
 * viewport (a bundled city is exact too), a spot as a point.
 */
function foundPlace(place, said) {
  const { southwest: sw, northeast: ne } = place.viewport ?? {};
  const spot =
    place.exact === true &&
    (place.types ?? []).some((type) => SPOT_TYPES.has(type));
  return {
    name: place.label || place.name || said,
    latitude: place.lat,
    longitude: place.lng,
    types: place.types,
    extent: !spot && sw && ne ? [sw.lng, ne.lat, ne.lng, sw.lat] : null,
  };
}

/** Why a workflow cannot run on this place, and what would do instead. */
function wrongPlace(def, scope) {
  const { scopes, geometry } = def.appliesTo;
  const name = scope.name || 'this place';
  if (scope.moving === true && def.appliesTo.moving === false)
    return `${def.title} cannot run on something that moves. Name a place instead.`;
  if (scopes.includes('aoi') && geometry.includes('polygon'))
    return scope.kind === 'aoi' && scope.geometry === 'point'
      ? `${def.title} needs an area, and ${name} is a single spot. Draw an area around it, or name a city or region.`
      : `${def.title} needs an area. Draw one, or name a city or region.`;
  const refusal = `${def.title} cannot run on ${name}.`;
  return def.needs ? `${refusal} ${def.needs}` : refusal;
}

/** Whether a workflow's Setup has a satellite field (Satellite pass, Imaging passes). */
const takesSatellite = (def) =>
  (def.controls ?? []).some((control) => control.param === 'satellite');

/** A workflow's controls as a refusal lists them, for the next try. */
const takesOf = (controls) =>
  controls.map(({ param, kind, min, max, whole, maxLength, options }) => ({
    param,
    kind,
    ...(min !== undefined && { min }),
    ...(max !== undefined && { max }),
    ...(whole && { whole }),
    ...(maxLength !== undefined && { maxLength }),
    ...(options && { options: options.map((option) => option.value) }),
  }));

/** Why `params` cannot set these controls, as a refusal, or null. */
function paramsRefusal(def, controls, params) {
  const takes = takesOf(controls);
  if (typeof params !== 'object' || Array.isArray(params))
    return refusal(
      'INVALID_PARAM',
      `${def.title}: params must be values by name.`,
      { takes },
    );
  const unknown = Object.keys(params).filter(
    (name) => !controls.some((control) => control.param === name),
  );
  if (unknown.length) {
    const names = takes.map(({ param }) => param).join(', ');
    return refusal(
      'UNKNOWN_PARAM',
      `${def.title} does not take ${unknown.join(', ')}. ${names ? `It takes ${names}.` : 'It takes no params.'}`,
      { takes },
    );
  }
  for (const control of controls) {
    if (!Object.hasOwn(params, control.param)) continue;
    const problem = controlProblem(control, params[control.param]);
    if (problem)
      return refusal(
        'INVALID_PARAM',
        `${def.title}: ${control.param} ${problem}.`,
        { param: control.param, takes },
      );
  }
  return null;
}

/**
 * The places given by name, looked up together and set in `params` as
 * `{label, lat, lon}`; the refusal when one is not found, else null.
 */
async function lookUpPlaces(places, params, { placeSearch, signal }) {
  const named = places.filter(({ param }) => typeof params[param] === 'string');
  if (!named.length) return null;
  const found = await Promise.all(
    named.map(async ({ param }) => {
      const said = params[param].trim();
      try {
        const { place } = exactPlace(
          await placeSearch.geocode(said, { signal }),
          said,
        );
        return {
          label: place.label || place.name || said,
          lat: place.lat,
          lon: place.lng,
        };
      } catch {
        return null;
      }
    }),
  );
  if (signal?.aborted) return superseded();
  for (const [index, control] of named.entries()) {
    const { param } = control;
    if (!placeIsSet(found[index]))
      return refusal(
        'PLACE_NOT_FOUND',
        `I couldn't find ${params[param].trim()} (${param}).`,
        { param },
      );
    params[param] = cleanControlValue(control, found[index]);
  }
  return null;
}

const superseded = () =>
  refusal('CANCELLED', 'This request was superseded.', { cancelled: true });

/**
 * An area resolve_area drew, as a run's scope over every part it resolved,
 * not over its drawing (at most 24 parts); the drawn scope when the area is
 * no longer stored (the page reloaded since).
 */
function resolvedArea(scope, record) {
  const outlined = scope.resolvedAreaId ? outlinedScope(scope, record) : scope;
  return outlined === scope
    ? scope
    : // Changed since only when the drawing is, not for its simpler outline.
      { ...outlined, drawnKey: outlineKey(scope) };
}

/** Whether a workflow starts from an area. */
const takesArea = ({ appliesTo: { scopes, geometry } }) =>
  scopes.includes('aoi') && (!geometry.length || geometry.includes('polygon'));

/**
 * The scope a workflow of areas runs on for a point or a line with a buffer
 * asked for: the buffer's own shape. Any other scope is as it was.
 */
async function asArea(def, scope, km) {
  const grows =
    typeof km === 'number' &&
    km !== 0 &&
    scope.kind === 'aoi' &&
    ['point', 'line'].includes(scope.geometry) &&
    !scopeFits(def, scope) &&
    takesArea(def);
  if (!grows) return { scope };
  const problem = bufferProblem(km, scope.geometry);
  if (problem) return { refusal: refusal('INVALID_BUFFER', `${problem}.`) };
  // The geometry library loads only when a buffer is asked for.
  const { bufferedScope, TooManyPointsError } =
    await import('../workflows/buffer.js');
  try {
    return { scope: await bufferedScope(scope, km) };
  } catch (error) {
    if (!(error instanceof TooManyPointsError)) throw error;
    return {
      refusal: refusal(
        'INVALID_BUFFER',
        'That shape has too many points for a buffer. Simplify it first.',
      ),
    };
  }
}

/** Where a request says to run, as `{scope}`, or `{refusal}` when that is nowhere. */
async function askedScope(
  workflows,
  def,
  args,
  { placeSearch, signal, areaOf, findArea },
) {
  const refuse = (...reason) => ({ refusal: refusal(...reason) });
  const areaId = String(args.areaId ?? '').trim();
  const said = String(args.place ?? '').trim();
  // "my area" or "the drawn area" sent as the place: the drawn shape.
  const saysDrawn = DRAWN_WORDS.test(said);
  if (areaId) {
    const scope = workflows
      .scopes()
      .find(
        ({ scope: each }) =>
          each &&
          [each.resolvedAreaId, each.areaId, each.markId].includes(areaId),
      )?.scope;
    if (!scope)
      return refuse(
        'AREA_NOT_FOUND',
        'That area is not on the map: draw it first.',
      );
    return {
      scope:
        typeof areaOf === 'function'
          ? resolvedArea(scope, areaOf(scope.resolvedAreaId))
          : scope,
    };
  }
  if (said && !saysDrawn) {
    // An area the person named so comes before the map's place.
    const yours = namedAreaOption(workflows.scopes(), said)?.scope;
    if (yours)
      return {
        scope:
          typeof areaOf === 'function' && yours.resolvedAreaId
            ? resolvedArea(yours, areaOf(yours.resolvedAreaId))
            : yours,
      };
    let found = null;
    try {
      ({ place: found } = await placeSearch.geocode(said, { signal }));
    } catch {
      // Not found, or superseded: told apart below.
    }
    if (signal?.aborted) return { refusal: superseded() };
    const { place } = exactPlace({ place: found }, said);
    const { scope = null, boxed = false } = place
      ? await namedPlaceScope(
          def,
          foundPlace(place, said),
          findArea && ((ask) => findArea(ask, { signal })),
        )
      : {};
    if (signal?.aborted) return { refusal: superseded() };
    if (scope)
      return {
        scope,
        ...(boxed && {
          note: `The boundary of ${said} was not found, so this is for the box around it.`,
        }),
      };
    const other = found && !place ? found.label || found.name : '';
    return refuse(
      'PLACE_NOT_FOUND',
      other
        ? `I couldn't find ${said}. The search found only ${other}.`
        : `I couldn't find ${said}.`,
    );
  }
  const options = workflows.scopes();
  const where = saysDrawn
    ? 'drawn'
    : args.where && args.where !== 'here'
      ? args.where
      : null;
  // Here: the first place the workflow takes (a moving item is no
  // observer for a satellite pass).
  // Drawn: the shape whose card is open, else the newest.
  const option =
    where === 'drawn'
      ? drawnOption(options)
      : where
        ? options.find(
            (o) => o.key === where || (where === 'selected' && o.selected),
          )
        : options.find((o) => scopeFits(def, o.scope));
  let scope = option?.scope;
  // The view is an area too, but never in place of something selected.
  if (
    (where === 'view' ||
      (!where && !scope && !options.some(({ key }) => key === 'selected'))) &&
    takesArea(def) &&
    !def.appliesTo.scopes.includes('scene')
  ) {
    const view = options.find(({ key }) => key === 'view')?.scope;
    scope = viewArea(view) ?? scope;
  }
  return scope
    ? { scope }
    : refuse(
        'NO_PLACE',
        NO_SCOPE[where] ??
          'There is nowhere to run it yet: name a place, select something or draw a shape.',
      );
}

/**
 * What a workflow with names of its own (registry.js `fromWords`) makes of a
 * request: `{scope?, params?, note?}` or `{refusal}`; null when it leaves the
 * request to the usual rules.
 */
async function readWords(workflows, def, args, params, look, own) {
  if (!def.fromWords) return null;
  const said = String(args.place ?? '').trim();
  const drawn = DRAWN_WORDS.test(said);
  let words;
  try {
    words = await def.fromWords({
      said: drawn ? '' : said,
      where: drawn ? 'drawn' : (args.where ?? 'here'),
      params: { ...params },
      scopeOf: async (name) => {
        if (name === undefined) return (await own()).scope ?? null;
        // Beside the words: an area, or a place other than here.
        if (!name && said && !args.areaId && (args.where ?? 'here') === 'here')
          return null;
        const asked = name ? { place: name } : { ...args, place: '' };
        return (await askedScope(workflows, def, asked, look)).scope ?? null;
      },
      scopes: workflows.scopes(),
      signal: look.signal,
    });
  } catch {
    return {
      refusal: refusal(
        'LOOKUP_FAILED',
        `${def.title} could not look that up. Try again.`,
      ),
    };
  }
  if (words?.refused) return { refusal: refusal('WRONG_PLACE', words.refused) };
  if (words?.candidates)
    return {
      refusal: refusal('NEEDS_CLARIFICATION', words.say, {
        needsClarification: true,
        query: said,
        candidates: words.candidates,
        then: 'After the user picks, call run_workflow again with place set to that candidate id.',
      }),
    };
  return words ?? null;
}

/**
 * @param {?{registry: object, runs: object, scopes: Function, start: Function}} workflows
 *   The app's workflows (src/app/workflows.js `installWorkflows`).
 * @param {{workflow: string, place?: string, where?: string, areaId?: string, buffer_km?: number, satellite?: string, params?: object}} args
 *   A place may be coordinates as said; the place search reads them. An
 *   `areaId` names an area on the map and wins over place and where.
 *   `params` sets the workflow's controls by name, a place as its name or
 *   `{label, lat, lon}`; `satellite` and `buffer_km` win over it. A name or
 *   value the workflow does not take is refused with what it takes.
 * @param {{placeSearch: {geocode: Function}, signal?: AbortSignal, origin?: 'voice' | 'chat',
 *   areaOf?: (areaId: string) => ?{geometry: Array},
 *   findArea?: (ask: {query: string, level?: string}, options: {signal?: AbortSignal}) => Promise<?object>, waitMs?: number}} options
 *   `areaOf` gives the stored area resolve_area drew (src/data/areaStore.js),
 *   `findArea` the boundary of a place by its name, stored there too, or null.
 */
export async function runWorkflowAction(
  workflows,
  args,
  {
    placeSearch,
    signal,
    origin = 'voice',
    areaOf = null,
    findArea = null,
    waitMs = ANSWER_WAIT_MS,
  } = {},
) {
  const waitUntil = performance.now() + waitMs;
  if (!workflows?.registry || typeof workflows.start !== 'function')
    return refusal('UNAVAILABLE', 'Workflows are unavailable in this host.', {
      unavailable: true,
    });
  const defs = workflows.registry.list();
  const def = findWorkflow(defs, args.workflow);
  if (!def)
    return refusal(
      'UNKNOWN_WORKFLOW',
      `There is no workflow called ${args.workflow}.`,
      {
        workflows: defs.map((each) => each.workflowId),
      },
    );
  // A satellite named for the run: only a workflow whose Setup asks for one
  // takes it, before its place is looked up.
  const satellite = String(args.satellite ?? '').trim();
  if (satellite && !takesSatellite(def))
    return refusal('NO_SATELLITE', `${def.title} does not take a satellite.`);
  const controls = [...(def.controls ?? []), ...(def.setupPanel?.inputs ?? [])];
  const given = args.params ?? {};
  const refused = paramsRefusal(def, controls, given);
  if (refused) return refused;
  const params = defaultParams(def, args.workflow);
  // Checked above, so cleaning only orders a list and trims a place's name.
  for (const control of controls)
    if (Object.hasOwn(given, control.param))
      params[control.param] =
        typeof given[control.param] === 'string'
          ? given[control.param]
          : cleanControlValue(control, given[control.param]);
  // Over the phrase's own satellite ("next ISS pass").
  if (satellite) params.satellite = satellite;
  const places = controls.filter(
    (control) => control.kind === 'place' && controlShown(control, params),
  );
  if (def.placedByFields) {
    const missing = places
      .map(({ param }) => param)
      .filter(
        (param) =>
          typeof params[param] !== 'string' && !placeIsSet(params[param]),
      );
    if (missing.length)
      return refusal(
        'MISSING_PARAM',
        `${def.title} needs a place for ${missing.join(' and ')}.`,
        { missing, takes: takesOf(controls) },
      );
  }
  let scope;
  let note = '';
  if (def.placedByFields) {
    // Its own places are where it runs, so no other is looked for.
    scope = { kind: 'global' };
  } else {
    const look = { placeSearch, signal, areaOf, findArea };
    // The request's own place, looked up once.
    let place = null;
    const own = () => (place ??= askedScope(workflows, def, args, look));
    const words = await readWords(workflows, def, args, params, look, own);
    if (signal?.aborted) return superseded();
    if (words?.refusal) return words.refusal;
    note = words?.note ?? '';
    Object.assign(params, words?.params);
    const asked = words?.scope ? { scope: words.scope } : await own();
    if (asked.refusal) return asked.refusal;
    if (asked.note) note = [note, asked.note].filter(Boolean).join(' ');
    const area = await asArea(def, asked.scope, args.buffer_km);
    if (area.refusal) return area.refusal;
    scope = area.scope;
  }
  // Told before it starts, in words the person can act on.
  if (!scopeFits(def, scope))
    return refusal('WRONG_PLACE', wrongPlace(def, scope));
  const notPlaced = await lookUpPlaces(places, params, { placeSearch, signal });
  if (notPlaced) return notPlaced;
  // Named and framed by its places, as its Setup starts it.
  if (def.placedByFields) {
    const set = places.map(({ param }) => params[param]);
    scope = {
      kind: 'global',
      name: set.map(({ label }) => label).join(' → '),
      positions: set.map(({ lat, lon }) => ({ lat, lon })),
    };
  }
  // A buffer only where it applies: an area, line or pin, on a workflow that
  // takes one; the run checks its limits.
  if (
    typeof args.buffer_km === 'number' &&
    args.buffer_km !== 0 &&
    // A spot already grown into its area.
    !scope.buffer &&
    bufferable(def, scope)
  )
    params.buffer_km = args.buffer_km;
  const { run, error } = workflows.start({
    workflowId: def.workflowId,
    params,
    scope,
    origin,
  });
  if (error?.code === 'busy')
    return refusal('BUSY', `${def.title} is already running.`);
  // The run's own reason (its limits, its step), for the model to say.
  if (error?.code === 'invalid_request' && 'buffer_km' in params)
    return refusal('INVALID_BUFFER', `${error.message}.`);
  if (error) return refusal('NOT_STARTED', `${def.title} could not start.`);
  // A superseded turn, or a long run, stops the waiting; the run carries on in Context.
  let stopWaiting = () => {};
  let timer;
  const over = new AbortController();
  const left = new Promise((resolve) => {
    stopWaiting = () => {
      over.abort();
      resolve(null);
    };
    if (signal?.aborted) stopWaiting();
    signal?.addEventListener('abort', stopWaiting, { once: true });
    timer = setTimeout(stopWaiting, Math.max(0, waitUntil - performance.now()));
  });
  let ended;
  let line = null;
  try {
    ended = await Promise.race([workflows.runs.done(run.runId), left]);
    if (ended?.status === 'succeeded' && def.live?.tell)
      line = await toldOf(def, ended, over.signal, left);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stopWaiting);
  }
  const record = ended ?? workflows.runs.get(run.runId) ?? run;
  const base = {
    action: ACTION,
    workflow: def.workflowId,
    runId: run.runId,
    status: record.status,
    place: scope.name || '',
    ...(note && { note }),
  };
  // What the workflow picked for the words comes first.
  const told = (line) => (note ? `${note} ${line}` : line);
  if (!ended)
    return {
      ...base,
      ok: true,
      say: told(
        `${def.title} is still running; its result will show in Context, under Runs.`,
      ),
      next: 'Not a failure: do not start it again.',
    };
  if (record.status !== 'succeeded')
    return {
      ...base,
      ok: false,
      code: String(record.error?.code ?? record.status).toUpperCase(),
      error: record.error?.message ?? `${def.title} stopped.`,
      say: told(record.error?.message ?? `${def.title} stopped.`),
    };
  const summary = line || record.toolSummary || record.summary;
  return {
    ...base,
    ok: true,
    summary,
    // A live run keeps no evidence: its summary says what it found.
    ...(record.live ? {} : { found: record.evidence.length }),
    say: told(summary || `${def.title} finished.`),
  };
}
