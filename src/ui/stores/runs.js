import { defineStore } from 'pinia';
import { markRaw, ref, shallowRef } from 'vue';

/**
 * Analysis runs and workflows as the views read them (src/workflows/). The
 * app connects the session's runs and registry, plus how a run's evidence
 * flies the camera or opens an item, and where a run can start (`scopes`).
 * Records are the runs' own frozen objects, held as they are.
 */
export const useRunsStore = defineStore('gev-runs', () => {
  /** Runs, newest first. */
  const runs = shallowRef([]);
  /** Registered workflows, in registration order. */
  const workflows = shallowRef([]);
  /** The Runs tab is Context's active tab while it has runs. */
  const shown = ref(false);
  /** The run whose detail shows, or null for the list. */
  const selectedRunId = ref(null);
  /** Bumped when something asks Context to come forward on Runs. */
  const revealRevision = ref(0);
  let host = null;
  let offs = [];

  /**
   * @param {?{runs: object, registry: object, flyTo?: Function,
   *   open?: Function, scopes?: Function}} next Null disconnects.
   */
  function connect(next) {
    for (const off of offs.splice(0)) off?.();
    host = next ? markRaw(next) : null;
    runs.value = host?.runs.list() ?? [];
    workflows.value = host?.registry.list() ?? [];
    if (!host) return;
    offs = [
      host.runs.subscribe((list) => {
        runs.value = list;
        if (!list.some((run) => run.runId === selectedRunId.value))
          selectedRunId.value = null;
      }),
      host.registry.subscribe((list) => {
        workflows.value = list;
      }),
    ];
  }

  /** Bring Context forward on Runs, on one run's detail or on the list. */
  function reveal(runId = null) {
    selectedRunId.value = runId;
    shown.value = true;
    revealRevision.value += 1;
  }

  /**
   * Start a run and show it in Context.
   * @returns {{run?: object, error?: Error}} The run, or why it could not
   *   start (a RunError, e.g. `busy`).
   */
  function start(request) {
    if (!host) return { error: new Error('Workflows are not available') };
    try {
      const run = host.runs.start(request);
      reveal(run.runId);
      return { run };
    } catch (error) {
      return { error };
    }
  }

  return {
    runs,
    workflows,
    shown,
    selectedRunId,
    revealRevision,
    connect,
    reveal,
    start,
    show: () => {
      shown.value = true;
    },
    leave: () => {
      shown.value = false;
    },
    select: (runId) => {
      selectedRunId.value = runId;
    },
    cancel: (runId) => host?.runs.cancel(runId) ?? false,
    clear: (runId) => host?.runs.clear(runId) ?? false,
    showArtifacts: (runId) => host?.runs.showArtifacts(runId) ?? 0,
    hideArtifacts: (runId) => host?.runs.hideArtifacts(runId),
    /** Fly the camera to `{lat, lon}`. */
    flyTo: (at) => host?.flyTo?.(at),
    /** Open an evidence item: `{layerId, id}`. */
    open: (target) => host?.open?.(target),
    /** Where a run can start now: `[{key, label, scope}]`, best first. */
    scopes: () => host?.scopes?.() ?? [],
    available: () => Boolean(host),
  };
});
