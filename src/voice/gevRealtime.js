import { toFunctionOutput } from '../tools/functions.js';
import { GEV_ACTION_SCHEMAS } from './actionSchemas.js';
import { createGevActionRunner } from './gevActions.js';
import { createVoiceCommands } from './commands.js';
import { cameraPoseKey, createPointerTracker } from './pointerContext.js';
import { createPointerPicker } from './pointerPick.js';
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
 * A plain analyst count over a named area or radius, on a layer that loads
 * only around the view, where the view had nothing (`liveFeedSearches`): the
 * catalog tool that reads the same live feed in that area counts it, and the
 * answer is that count, saying what area it covered, with the view's own
 * answer beside it.
 */
async function withLiveFeedCounts(result, loadCatalog, options) {
  const searches = result?.liveFeedSearches;
  if (!Array.isArray(searches)) return result;
  const { liveFeedSearches: _searches, ...rest } = result;
  const [search] = searches;
  const catalog = search ? await loadCatalog().catch(() => null) : null;
  if (!catalog?.get?.(search.tool)) return rest;
  let found;
  try {
    found = await catalog.call(search.tool, search.args, {
      signal: options.signal,
    });
  } catch (error) {
    options.signal?.throwIfAborted?.();
    return { ...rest, liveFeedError: `${search.tool}: ${error.message}` };
  }
  const total = found?.data?.total;
  if (!Number.isFinite(total)) return rest;
  return {
    ok: true,
    action: 'analyst_query',
    layers: [search.layerKey],
    count: total,
    countedOver: search.countedOver,
    source: `${search.tool}, the live feed`,
    summary: found.summary,
    viewAnswer: {
      ok: rest.ok,
      ...(Number.isFinite(rest.count) ? { count: rest.count } : {}),
      ...(rest.code ? { code: rest.code } : {}),
      ...(rest.error ? { error: rest.error } : {}),
      ...(rest.loadedAroundView ? { note: rest.loadedAroundView } : {}),
    },
  };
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
