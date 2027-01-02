import { toFunctionOutput } from '../tools/functions.js';
import { GEV_ACTION_SCHEMAS } from './actionSchemas.js';
import {
  LOADING_ZERO_REFUSAL,
  areaCoversTarget,
  createGevActionRunner,
} from './gevActions.js';
import { analystHeadline } from './speech.js';
import { createVoiceCommands } from './commands.js';
import { cameraPoseKey, createPointerTracker } from './pointerContext.js';
import { createPickKeeper, createPointerPicker } from './pointerPick.js';
import { createReferentRegistry } from './referents.js';
import { canvasOf } from '../render/rendererOf.js';
import { viewBounds as viewBoundsOf } from './viewBounds.js';
export * from './realtimeController.js';

const ACTION_NAMES = new Set(GEV_ACTION_SCHEMAS.map((schema) => schema.name));

/**
 * Run app actions through `runner` and every other tool the catalog has
 * through the catalog. `loadCatalog` resolves the catalog when first needed.
 */
export function withToolCatalog(runner, loadCatalog, { viewBounds } = {}) {
  if (typeof loadCatalog !== 'function') return runner;
  const runGevTool = async function runGevTool(name, args, options = {}) {
    if (ACTION_NAMES.has(name))
      return withLiveFeedCounts(
        await runner(name, args, options),
        () => loadCatalog({ viewBounds }),
        options,
      );
    const catalog = await loadCatalog({ viewBounds });
    if (!catalog?.get(name)) return runner(name, args, options);
    const result = await catalog.call(name, args ?? {}, {
      signal: options.signal,
    });
    return toFunctionOutput(name, result);
  };
  runGevTool.resetConversation = (...args) =>
    runner.resetConversation?.(...args);
  runGevTool.dispose = (...args) => runner.dispose?.(...args);
  return runGevTool;
}

/**
 * Whether a regional feed's own circle holds the whole area it counted. The
 * request is made around the area's centre, where the answer's view looks
 * straight down; the server reads the fallback around that point snapped to
 * 0.25° (as in layers/flights/ingestion.js). False when any of it is unknown.
 */
function regionalFeedCovers({ coverage, view, counted_over: over }) {
  const radius = /^(\d+)nm regional fallback$/.exec(coverage || '');
  const { lat, lon } = view?.camera || {};
  if (!radius || !Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  const centre = { lat: Math.round(lat * 4) / 4, lon: Math.round(lon * 4) / 4 };
  const circle = { ...centre, radiusKm: Number(radius[1]) * 1.852 };
  if (over?.kind === 'radius')
    return areaCoversTarget(circle, { lat, lon, radiusKm: over.radius_km });
  if (!Array.isArray(over?.bbox)) return false;
  return areaCoversTarget(circle, { ...centre, bbox: over.bbox });
}

/**
 * A plain analyst count over the view's box, a named area or a radius, on a
 * layer that loads only around the view, that found nothing or is still
 * loading, or a flights count in a named region that its load does not cover
 * (`liveFeedSearches`): the catalog tool that reads the same live
 * feed in that area is asked too, and its count rides beside the analyst
 * answer (`liveFeed`), saying what area it covered. Beside a count that found
 * records (`foundPart`), a feed count that is itself regional is left out
 * unless its circle holds the whole area (`regionalFeedCovers`): otherwise
 * each would hold only part of it. The analyst answer itself is unchanged,
 * except a 0 from a layer still loading (LOADING_ZERO_REFUSAL): with no
 * number from the feed, one over a wider area than asked (`sameScope`
 * false), or a regional one that covers only part of it, its refusal is the
 * answer. A tool that counted a named
 * place inside its outline says so (`counted_over`): the feed count names
 * that outline, and inside the outline the analyst counted in it is the
 * area asked about, unless the feed is regional and covers only part of it.
 */
async function withLiveFeedCounts(result, loadCatalog, options) {
  const searches = result?.liveFeedSearches;
  if (!Array.isArray(searches)) return result;
  const {
    liveFeedSearches: _searches,
    [LOADING_ZERO_REFUSAL]: loadingZero,
    ...rest
  } = result;
  const unanswered = (liveFeed) =>
    loadingZero ? { ...loadingZero, ...(liveFeed ? { liveFeed } : {}) } : rest;
  const [search] = searches;
  const catalog = search ? await loadCatalog().catch(() => null) : null;
  if (!catalog?.get?.(search.tool)) return unanswered();
  const stale = () =>
    options.signal?.aborted || options.isCurrent?.() === false;
  let found;
  try {
    found = await catalog.call(search.tool, search.args, {
      signal: options.signal,
    });
  } catch (error) {
    if (stale()) return unanswered();
    const liveFeed = { tool: search.tool, error: error.message };
    return loadingZero ? unanswered(liveFeed) : { ...rest, liveFeed };
  }
  const total = found?.data?.total;
  if (stale() || !Number.isFinite(total)) return unanswered();
  // A regional fallback feed may cover only part of a large area.
  const partial =
    /regional/i.test(found.data.coverage || '') &&
    !regionalFeedCovers(found.data);
  if (search.foundPart && partial) return unanswered();
  const over = found.data.counted_over;
  const outline = over?.kind === 'place_outline' ? over : null;
  const sameOutline =
    !partial && outline?.area_id != null && outline.area_id === rest.areaId;
  const liveFeed = {
    layer: search.layerKey,
    count: total,
    countedOver: outline
      ? `the ${outline.source} outline of ${[outline.place, outline.country].filter(Boolean).join(', ')}${sameOutline ? ', the area asked about' : ''}`
      : search.countedOver,
    // Asked for by name, not a radius or the view: the reply says its area.
    ...(search.args.area.place ? { namedPlace: true } : {}),
    source: `${search.tool}, the live feed`,
    summary: found.summary,
  };
  if (!loadingZero) return { ...rest, liveFeed };
  // A feed count over a wider area than asked (a region's box), or over only
  // part of it, is no answer.
  if (partial || (!search.sameScope && !sameOutline))
    return unanswered(liveFeed);
  // The loaded 0 was provisional: the answer, its spoken line and its card
  // give the feed's count (the area it covered rides in liveFeed).
  const fed = { ...rest, count: total, loadedCount: rest.count, liveFeed };
  if (fed.summary && typeof fed.summary === 'object')
    fed.summary = { ...fed.summary, count: total };
  const note = 'counted by the live feed; the map is still loading';
  fed.say = `${analystHeadline(fed)}, ${note}.`;
  fed.display = {
    ...fed.display,
    caveat: fed.display?.caveat ? `${note}; ${fed.display.caveat}` : note,
  };
  return fed;
}

/** The tool catalog loader with the current view box, as place names need. */
export function viewCatalog(loadCatalog, viewer) {
  if (typeof loadCatalog !== 'function') return null;
  return () => loadCatalog({ viewBounds: () => viewBoundsOf(viewer) });
}

/** Compose the standalone action runner with the voice controls. */
export function initGevVoiceCommands(options) {
  const canvas = canvasOf(options.viewer);
  const cameraKey = () => cameraPoseKey(options.viewer);
  // Point-and-ask: the tracker and referents are shared by the runner (which
  // resolves 'pointer' and referent:n) and the controls (which snapshot the
  // pointer at turn start and clear both when the session ends).
  const pointer = canvas
    ? createPointerTracker({
        element: canvas,
        cameraKey,
        keepsEntity: createPickKeeper(options.dataManager),
        pick: createPointerPicker({
          viewer: options.viewer,
          dataManager: options.dataManager,
        }),
      })
    : null;
  const referents = createReferentRegistry();
  // The controller exists only after the runner, so its hooks bind late.
  const deixis = { pointer, referents, cameraKey };
  let commands;
  commands = createVoiceCommands({
    ...options,
    pointer,
    referents,
    runner: withToolCatalog(
      createGevActionRunner({
        ...options,
        // The aircraft lookup shares the catalog, so it needs the same view.
        toolCatalog: viewCatalog(options.toolCatalog, options.viewer),
        deixis,
        readVoicePanelOperation: () => commands?.captureVoicePanelOperation?.(),
      }),
      options.toolCatalog,
      // Place names in query tools (plan_route, search areas) are looked up
      // near the view at the moment of each lookup.
      { viewBounds: () => viewBoundsOf(options.viewer) },
    ),
  });
  deixis.imageFrame = () => commands.retainedImageFrame?.() || null;
  deixis.onPointerUsed = () => commands.announcePointer?.();
  const lifetime = commands.signal ?? commands.session?.signal;
  lifetime?.addEventListener('abort', () => pointer?.destroy(), { once: true });
  if (lifetime?.aborted) pointer?.destroy();
  return commands;
}
