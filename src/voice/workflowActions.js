/**
 * `run_workflow`: start an analysis workflow (src/workflows/) by voice or
 * typed chat on a named place, a spot, or here (the selected item, the newest
 * drawn shape or the view, as TOOLS ▸ Workflows offers them), and answer with
 * the run's summary once it ends, or on an area by id (one resolve_area
 * drew, or a drawn one) with a buffer. The run shows in Context ▸ Runs as
 * any other does; the camera stays where it is.
 */
import { bufferable } from '../workflows/bufferRules.js';
import { placeScope } from '../workflows/placeScope.js';
import {
  defaultParams,
  findWorkflow,
  scopeFits,
} from '../workflows/registry.js';

const ACTION = 'run_workflow';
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
  drawn: 'No shape is drawn.',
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
    extent: !spot && sw && ne ? [sw.lng, ne.lat, ne.lng, sw.lat] : null,
  };
}

/**
 * @param {?{registry: object, runs: object, scopes: Function, start: Function}} workflows
 *   The app's workflows (src/app/workflows.js `installWorkflows`).
 * @param {{workflow: string, place?: string, where?: string, areaId?: string, buffer_km?: number}} args
 *   A place may be coordinates as said; the place search reads them. An
 *   `areaId` names an area on the map and wins over place and where.
 * @param {{placeSearch: {geocode: Function}, signal?: AbortSignal, origin?: 'voice' | 'chat'}} options
 */
export async function runWorkflowAction(
  workflows,
  args,
  { placeSearch, signal, origin = 'voice' } = {},
) {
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
  let scope;
  const areaId = String(args.areaId ?? '').trim();
  if (areaId) {
    scope = workflows
      .scopes()
      .find(
        ({ scope: each }) =>
          each &&
          [each.resolvedAreaId, each.areaId, each.markId].includes(areaId),
      )?.scope;
    if (!scope)
      return refusal(
        'AREA_NOT_FOUND',
        'That area is not on the map: draw it first.',
      );
  } else if (String(args.place ?? '').trim()) {
    const said = String(args.place).trim();
    let place = null;
    try {
      ({ place } = await placeSearch.geocode(said, { signal }));
    } catch {
      if (signal?.aborted)
        return refusal('CANCELLED', 'This request was superseded.', {
          cancelled: true,
        });
    }
    if (signal?.aborted)
      return refusal('CANCELLED', 'This request was superseded.', {
        cancelled: true,
      });
    scope = place ? placeScope(foundPlace(place, said)) : null;
    if (!scope) return refusal('PLACE_NOT_FOUND', `I couldn't find ${said}.`);
  } else {
    const options = workflows.scopes();
    const where = args.where && args.where !== 'here' ? args.where : null;
    // Here: the first place the workflow takes (a moving item is no
    // observer for a satellite pass).
    scope = (
      where
        ? options.find(
            (o) => o.key === where || (where === 'selected' && o.selected),
          )
        : options.find((o) => scopeFits(def, o.scope))
    )?.scope;
    if (!scope)
      return refusal(
        'NO_PLACE',
        NO_SCOPE[where] ??
          'There is nowhere to run it yet: name a place, select something or draw a shape.',
      );
  }
  const params = defaultParams(def, args.workflow);
  // A buffer only where it applies: an area, line or pin, on a workflow that
  // takes one; the run checks its limits.
  if (
    typeof args.buffer_km === 'number' &&
    args.buffer_km !== 0 &&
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
  // A superseded turn stops waiting; the run carries on in Context.
  let stopWaiting = () => {};
  const aborted = new Promise((resolve) => {
    stopWaiting = () => resolve(null);
    if (signal?.aborted) stopWaiting();
    signal?.addEventListener('abort', stopWaiting, { once: true });
  });
  const ended = await Promise.race([
    workflows.runs.done(run.runId),
    aborted,
  ]).finally(() => signal?.removeEventListener('abort', stopWaiting));
  const record = ended ?? workflows.runs.get(run.runId) ?? run;
  const base = {
    action: ACTION,
    workflow: def.workflowId,
    runId: run.runId,
    status: record.status,
    place: scope.name || '',
  };
  if (!ended)
    return {
      ...base,
      ok: true,
      say: `${def.title} is still running; it shows in Context, under Runs.`,
    };
  if (record.status !== 'succeeded')
    return {
      ...base,
      ok: false,
      code: String(record.error?.code ?? record.status).toUpperCase(),
      error: record.error?.message ?? `${def.title} stopped.`,
      say: record.error?.message ?? `${def.title} stopped.`,
    };
  return {
    ...base,
    ok: true,
    summary: record.toolSummary,
    found: record.evidence.length,
    say: record.toolSummary || `${def.title} finished.`,
  };
}
