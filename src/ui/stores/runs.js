import { defineStore } from 'pinia';
import { markRaw, reactive, ref, shallowRef } from 'vue';
import { defaultParams, scopeFits } from '../../workflows/registry.js';

/**
 * Analysis runs and workflows as the views read them (src/workflows/). The
 * app connects the session's runs and registry, plus how a run's evidence
 * flies the camera or opens an item, and where a run can start (`scopes`).
 * Records are the runs' own frozen objects, held as they are.
 */
/** The key of a place Setup was opened on that the app does not list. */
export const GIVEN_PLACE_KEY = 'given';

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
  /**
   * Where a run can start, as TOOLS ▸ Workflows lists it: `[{key, label}]`,
   * best first, republished by the app as the selection, the drawn shapes
   * and the connection change. The scope itself is read when a run starts.
   */
  const scopeOptions = shallowRef([]);
  /**
   * The workflow whose Setup shows in Context ▸ Runs (its row in TOOLS is
   * pressed meanwhile), or null.
   */
  const setupWorkflowId = ref(null);
  /** The place key Setup runs on, of `scopeOptions`. */
  const setupScopeKey = ref('');
  /** Each workflow's settings as Setup last showed them, for the page's life. */
  const settings = reactive({});
  /**
   * A place Setup was opened on that the app does not list (a shared area,
   * a site's outline, a run's own place): `{key, label, detail, scope}`,
   * first among the places while that Setup shows.
   */
  const givenPlace = shallowRef(null);
  /** The run Setup edits (its Run takes that run's place), or null. */
  const editingRunId = ref(null);
  // The places the app last published, without the given one.
  let listed = [];
  let host = null;
  let offs = [];

  /**
   * @param {?{runs: object, registry: object, flyTo?: Function,
   *   framePath?: Function, showImagery?: Function, open?: Function,
   *   scopes?: Function}} next Null disconnects.
   */
  function connect(next) {
    for (const off of offs.splice(0)) off?.();
    host = next ? markRaw(next) : null;
    runs.value = host?.runs.list() ?? [];
    workflows.value = host?.registry.list() ?? [];
    publishScopes(host ? (host.scopes?.() ?? []) : []);
    if (!host) return;
    offs = [
      host.runs.subscribe((list) => {
        runs.value = list;
        if (!list.some((run) => run.runId === selectedRunId.value))
          selectedRunId.value = null;
      }),
      host.registry.subscribe((list) => {
        workflows.value = list;
        if (!list.some((def) => def.workflowId === setupWorkflowId.value))
          closeSetup();
      }),
    ];
  }

  const optionOf = ({ key, label, detail, markId }) => ({
    key,
    label,
    detail: detail || '',
    markId: markId ?? null,
  });

  /** Replace the listed places a run can start from, when they changed. */
  function publishScopes(list) {
    listed = (list ?? []).map(optionOf);
    showPlaces();
  }

  function showPlaces() {
    const next = givenPlace.value
      ? [optionOf(givenPlace.value), ...listed]
      : listed;
    const same =
      next.length === scopeOptions.value.length &&
      next.every((option, i) =>
        ['key', 'label', 'detail', 'markId'].every(
          (field) => option[field] === scopeOptions.value[i][field],
        ),
      );
    if (!same) scopeOptions.value = next;
  }

  /** Bring Context forward on Runs, on one run's detail or on the list. */
  function reveal(runId = null) {
    selectedRunId.value = runId;
    shown.value = true;
    revealRevision.value += 1;
  }

  /** A workflow's settings, its defaults until Setup changes them. */
  function settingsOf(def) {
    return (settings[def.workflowId] ??= defaultParams(def));
  }

  /**
   * Show a workflow's Setup in Context ▸ Runs. `params` (a run's, to set it
   * up again) replace its settings; `scopeKey` picks where it runs, or
   * `markId` the drawn shape it runs on, or `place` (`{label, scope,
   * detail?}`, a scope the app does not list) is added first and picked.
   * Opened again on the workflow it shows, Setup keeps the place it was
   * given until it closes. `editRunId`: the run this Setup edits; its Run
   * replaces that run.
   */
  function openSetup(
    workflowId,
    { params, scopeKey, markId, place, editRunId } = {},
  ) {
    const def = workflows.value.find((item) => item.workflowId === workflowId);
    if (!def) return false;
    // Only what Setup shows: a run's other params (a pass's picked day)
    // belong to that run, not to every later one.
    if (params) {
      const shown = Object.fromEntries(
        (def.controls ?? [])
          .filter((control) => params[control.param] !== undefined)
          .map((control) => [control.param, params[control.param]]),
      );
      settings[workflowId] = { ...defaultParams(def), ...shown };
    } else settingsOf(def);
    const given =
      place?.scope && typeof place.label === 'string' && place.label
        ? {
            key: GIVEN_PLACE_KEY,
            label: place.label,
            detail: place.detail || '',
            scope: place.scope,
          }
        : null;
    if (given || workflowId !== setupWorkflowId.value) {
      givenPlace.value = given;
      showPlaces();
    }
    if (given) scopeKey = GIVEN_PLACE_KEY;
    if (markId) {
      // The places as they are now: a shape drawn a moment ago is listed.
      publishScopes(host?.scopes?.() ?? []);
      scopeKey =
        scopeOptions.value.find((option) => option.markId === markId)?.key ??
        scopeKey;
    }
    if (scopeKey) setupScopeKey.value = scopeKey;
    editingRunId.value =
      typeof editRunId === 'string' && editRunId ? editRunId : null;
    setupWorkflowId.value = workflowId;
    reveal(null);
    return true;
  }

  function closeSetup() {
    setupWorkflowId.value = null;
    editingRunId.value = null;
    if (givenPlace.value) {
      givenPlace.value = null;
      showPlaces();
    }
  }

  /** The workflows that can run on drawn shape `markId`, as it is now. */
  function workflowsForMark(markId) {
    const option = host?.scopes?.().find((entry) => entry.markId === markId);
    return option
      ? workflows.value.filter((def) => scopeFits(def, option.scope))
      : [];
  }

  /**
   * Start a run and show it in Context.
   * @returns {{run?: object, error?: Error}} The run, or why it could not
   *   start (a RunError, e.g. `busy`).
   */
  function start(request) {
    if (!host) return { error: new Error('Workflows are not available') };
    const replaces = request?.replaces;
    try {
      const run = host.runs.start(
        replaces ? { ...request, replaces } : request,
      );
      // The run shows in place of its Setup.
      closeSetup();
      reveal(run.runId);
      return { run };
    } catch (error) {
      return { error };
    }
  }

  /**
   * Setup's Run: as `start`, and from an Edit's Setup it updates that run
   * in place. Other ways to start a run never replace the edited one.
   */
  function runFromSetup(request) {
    const editing = editingRunId.value;
    const replaces =
      editing && host?.runs.get(editing)?.workflowId === request?.workflowId
        ? editing
        : undefined;
    return start(replaces ? { ...request, replaces } : request);
  }

  /**
   * Start `workflowId` at once on `scope` with Setup's last settings for it,
   * `params` over them: an entry point that skips Setup (Context's imagery
   * row, a site card, a pass's Image). Null when the workflow is not
   * registered; else as `start`.
   */
  function startWith(workflowId, scope, params = {}) {
    const def = workflows.value.find((item) => item.workflowId === workflowId);
    if (!def || !scope) return null;
    return start({
      workflowId,
      params: { ...settingsOf(def), ...params },
      scope,
      origin: 'ui',
    });
  }

  /** `startWith` on the place listed under `scopeKey` now; null without it. */
  function startOn(workflowId, scopeKey, params = {}) {
    const option = host?.scopes?.().find((entry) => entry.key === scopeKey);
    return option ? startWith(workflowId, option.scope, params) : null;
  }

  return {
    runs,
    workflows,
    shown,
    selectedRunId,
    revealRevision,
    scopeOptions,
    setupWorkflowId,
    setupScopeKey,
    editingRunId,
    settings,
    startWith,
    startOn,
    settingsOf,
    openSetup,
    closeSetup,
    workflowsForMark,
    /** Open a workflow's Setup, or close it when it is the one showing. */
    toggleSetup: (workflowId) =>
      setupWorkflowId.value === workflowId && shown.value
        ? (closeSetup(), false)
        : openSetup(workflowId),
    connect,
    publishScopes,
    reveal,
    start,
    runFromSetup,
    show: () => {
      shown.value = true;
    },
    leave: () => {
      shown.value = false;
    },
    /**
     * Show a run's detail, or the list for null. A live run that no longer
     * holds the map starts again: its place is searched anew. A refused one
     * does not: it would be refused again, and take the map from the run
     * that holds it.
     */
    select: (runId) => {
      closeSetup();
      selectedRunId.value = runId;
      const record = runId ? host?.runs.get(runId) : null;
      if (
        record?.live &&
        !record.liveOn &&
        record.status !== 'queued' &&
        record.status !== 'running' &&
        record.error?.code !== 'refused'
      ) {
        try {
          host.runs.reopen?.(runId);
        } catch {
          // Another run of it is starting; its detail shows it as it is.
        }
      }
    },
    cancel: (runId) => host?.runs.cancel(runId) ?? false,
    clear: (runId) => host?.runs.clear(runId) ?? false,
    showArtifacts: (runId) => host?.runs.showArtifacts(runId) ?? 0,
    hideArtifacts: (runId) => host?.runs.hideArtifacts(runId),
    /**
     * Show or hide evidence item `index`'s path; a path that shows is framed
     * with the run's place. Returns whether it shows.
     */
    showPath(runId, index) {
      const shown = host?.runs.showPath?.(runId, index) ?? false;
      const frame = shown ? host?.framePath?.(runId, index) : null;
      if (frame) host?.flyTo?.(frame);
      return shown;
    },
    /**
     * Show evidence item `index`'s `imagery` (a satellite and day) in Recent
     * Imagery over the run's place. A Recent Imagery run that shows it
     * (`{run}` from the host) stays in Runs; the layer alone shows in
     * Inspect. Resolves to whether the layer took it.
     */
    async showImagery(runId, index) {
      const result = await host?.showImagery?.(runId, index);
      if (result && !result.run) shown.value = false;
      return Boolean(result);
    },
    /** Fly the camera to `{lat, lon}`, from `rangeM` when given. */
    flyTo: (at) => host?.flyTo?.(at),
    /** Open an evidence item: `{layerId, id}`. */
    open: (target) => host?.open?.(target),
    /** Where a run can start now: `[{key, label, scope}]`, best first. */
    scopes: () => host?.scopes?.() ?? [],
    /** Setup's places: the place it was given first, then `scopes()`. */
    setupScopes: () => [
      ...(givenPlace.value ? [givenPlace.value] : []),
      ...(host?.scopes?.() ?? []),
    ],
    available: () => Boolean(host),
  };
});
