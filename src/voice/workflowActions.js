/**
 * `run_workflow`: start an analysis workflow (src/workflows/) by voice or
 * typed chat on a named place, a spot, or here (the selected item, the newest
 * drawn shape or the view, as TOOLS ▸ Workflows offers them), and answer with
 * the run's summary once it ends, or on an area by id (one resolve_area
 * drew, or a drawn one) with a buffer. The run shows in Context ▸ Runs as
 * any other does; the camera stays where it is.
 */
import { displayParts } from '../data/areaGeometry.js';
import { bufferable } from '../workflows/bufferRules.js';
import {
  DRAWN_WORDS,
  drawnOption,
  namedAreaOption,
  placeScope,
} from '../workflows/placeScope.js';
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
  return `${def.title} cannot run on ${name}.`;
}

/** Whether a workflow's Setup has a satellite field (Satellite pass, Imaging passes). */
const takesSatellite = (def) =>
  (def.controls ?? []).some((control) => control.param === 'satellite');

/** The most vertices a resolved area keeps for a run, as a buffered outline does (workflows/buffer.js). */
const AREA_VERTICES = 4000;

/**
 * An area resolve_area drew, as a run's scope over every part it resolved,
 * not over its drawing (at most 24 parts), simplified to AREA_VERTICES; the
 * drawn scope when the area is no longer stored (the page reloaded since).
 */
function resolvedArea(scope, record) {
  if (!scope.resolvedAreaId || !record?.geometry) return scope;
  const { parts } = displayParts(record.geometry, {
    maxVertices: AREA_VERTICES,
    maxParts: Infinity,
  });
  if (!parts.length) return scope;
  const polygons = parts.map(({ outer, holes }) => [outer, ...holes]);
  return {
    ...scope,
    geometry: 'polygon',
    // A ring repeats its first point at the end.
    positions: parts.flatMap(({ outer }) =>
      outer.slice(0, -1).map(([lon, lat]) => ({ lat, lon })),
    ),
    outline:
      polygons.length === 1
        ? { type: 'Polygon', coordinates: polygons[0] }
        : { type: 'MultiPolygon', coordinates: polygons },
  };
}

/**
 * @param {?{registry: object, runs: object, scopes: Function, start: Function}} workflows
 *   The app's workflows (src/app/workflows.js `installWorkflows`).
 * @param {{workflow: string, place?: string, where?: string, areaId?: string, buffer_km?: number, satellite?: string}} args
 *   A place may be coordinates as said; the place search reads them. An
 *   `areaId` names an area on the map and wins over place and where.
 * @param {{placeSearch: {geocode: Function}, signal?: AbortSignal, origin?: 'voice' | 'chat',
 *   areaOf?: (areaId: string) => ?{geometry: Array}}} options `areaOf` gives
 *   the stored area resolve_area drew (src/data/areaStore.js).
 */
export async function runWorkflowAction(
  workflows,
  args,
  { placeSearch, signal, origin = 'voice', areaOf = null } = {},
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
  // A satellite named for the run: only a workflow whose Setup asks for one
  // takes it, before its place is looked up.
  const satellite = String(args.satellite ?? '').trim();
  if (satellite && !takesSatellite(def))
    return refusal('NO_SATELLITE', `${def.title} does not take a satellite.`);
  let scope;
  const areaId = String(args.areaId ?? '').trim();
  const said = String(args.place ?? '').trim();
  // "my area" or "the drawn area" sent as the place: the drawn shape.
  const saysDrawn = DRAWN_WORDS.test(said);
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
    if (typeof areaOf === 'function')
      scope = resolvedArea(scope, areaOf(scope.resolvedAreaId));
  } else if (said && !saysDrawn) {
    // An area the person named so comes before the map's place.
    const yours = namedAreaOption(workflows.scopes(), said)?.scope;
    if (yours) {
      scope =
        typeof areaOf === 'function' && yours.resolvedAreaId
          ? resolvedArea(yours, areaOf(yours.resolvedAreaId))
          : yours;
    } else {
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
    }
  } else {
    const options = workflows.scopes();
    const where = saysDrawn
      ? 'drawn'
      : args.where && args.where !== 'here'
        ? args.where
        : null;
    // Here: the first place the workflow takes (a moving item is no
    // observer for a satellite pass).
    // Drawn: the shape whose card is open, else the newest.
    scope = (
      where === 'drawn'
        ? drawnOption(options)
        : where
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
  // Told before it starts, in words the person can act on.
  if (!scopeFits(def, scope))
    return refusal('WRONG_PLACE', wrongPlace(def, scope));
  const params = defaultParams(def, args.workflow);
  // Over the phrase's own satellite ("next ISS pass").
  if (satellite) params.satellite = satellite;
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
    summary: record.toolSummary || record.summary,
    // A live run keeps no evidence: its summary says what it found.
    ...(record.live ? {} : { found: record.evidence.length }),
    say: record.toolSummary || record.summary || `${def.title} finished.`,
  };
}
