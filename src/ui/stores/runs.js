import { defineStore } from 'pinia';
import { msg } from '../../i18n/index.js';
import { computed, markRaw, reactive, ref, shallowRef, toRaw } from 'vue';
import {
  defaultParams,
  scopeFits,
  workflowApplies,
} from '../../workflows/registry.js';
import { useDisplayStore } from './display.js';

/**
 * Analysis runs and workflows as the views read them (src/workflows/). The
 * app connects the session's runs and registry, plus how a run's evidence
 * flies the camera or opens an item, and where a run can start (`scopes`).
 * Records are the runs' own frozen objects, held as they are.
 */
/** The key of a place Setup was opened on that the app does not list. */
export const GIVEN_PLACE_KEY = 'given';

/**
 * The Draw shapes New area offers, Box first (it starts at once), with
 * Draw's own pictograms and names (DrawSettings.vue) and the geometry each
 * finishes as.
 */
const shapeOf = (shape, geometry, icon, label) =>
  Object.freeze({ shape, geometry, icon, label });
export const NEW_AREA_SHAPES = Object.freeze([
  shapeOf('rect', 'polygon', 'crop_square', msg('Box')),
  shapeOf('area', 'polygon', 'pentagon', msg('Area')),
  shapeOf('free', 'polygon', 'gesture', msg('Freehand')),
  shapeOf('line', 'line', 'timeline', msg('Line')),
  shapeOf('pin', 'point', 'location_on', msg('Point')),
]);

const going = (run) => run?.status === 'queued' || run?.status === 'running';

/** A drawn shape's outline as a key that changes when the shape does. */
const outlineKey = (scope) =>
  scope?.outline ? JSON.stringify(scope.outline) : null;

export const useRunsStore = defineStore('gev-runs', () => {
  const display = useDisplayStore();
  /** Runs, newest first. */
  const runs = shallowRef([]);
  /** Registered workflows, in registration order. */
  const workflows = shallowRef([]);
  /** The Runs tab is Context's active tab while it has runs. */
  const shown = ref(false);
  /**
   * A line the host puts at the top of Runs (a kept session came back, or
   * did not), `{text, action?: {label, run}}`, or null.
   */
  const hostNote = shallowRef(null);
  /** The run whose detail shows, or null for the list. */
  const selectedRunId = ref(null);
  /** Bumped when something asks Context to come forward on Runs. */
  const revealRevision = ref(0);
  /**
   * The item a pass's Open showed in Inspect and the run it came from,
   * `{runId, layerId, id}`, so that item's card can lead back; else null.
   */
  const openedFrom = shallowRef(null);
  // The latest pass Open, so an older one's late answer is ignored.
  let openCount = 0;
  /**
   * What each run's pass list shows, by run, kept while Context shows
   * something else (a pass's Open): the picked pass, Group by, the open
   * groups, and how many rows each part shows. Dropped with its run.
   */
  const listViews = new Map();
  /**
   * Where a run can start, as TOOLS ▸ Workflows lists it: `[{key, label}]`,
   * best first, republished by the app as the selection, the drawn shapes
   * and the connection change. The scope itself is read when a run starts.
   */
  const scopeOptions = shallowRef([]);
  /** Each drawn shape's outline as it is now (`outlineKey`), by its mark id. */
  const markOutlines = shallowRef(new Map());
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
   * What a workflow's own Setup panel picked, per place (a pass belongs to
   * the place it was picked for), never in `settings`: runs started without
   * Setup do not get it.
   */
  const panelPicks = reactive({});
  // A pick as plain values all the way down (a panel's reactive rows too),
  // so a run's frozen input can be copied.
  const plainOf = (value, seen = new Map()) => {
    const raw = toRaw(value);
    if (!raw || typeof raw !== 'object') return raw;
    if (seen.has(raw)) return seen.get(raw);
    if (Array.isArray(raw)) {
      const out = [];
      seen.set(raw, out);
      for (const each of raw) out.push(plainOf(each, seen));
      return out;
    }
    const proto = Object.getPrototypeOf(raw);
    if (proto !== Object.prototype && proto !== null) return raw;
    const out = {};
    seen.set(raw, out);
    for (const [key, each] of Object.entries(raw))
      out[key] = plainOf(each, seen);
    return out;
  };
  const pickKey = (workflowId, place) =>
    `${workflowId}
${place?.key ?? ''}
${place?.label ?? ''}`;
  /**
   * A place Setup was opened on that the app does not list (a shared area,
   * a site's outline, a run's own place): `{key, label, detail, scope}`,
   * first among the places while that Setup shows.
   */
  const givenPlace = shallowRef(null);
  /** The run Setup edits (its Run takes that run's place), or null. */
  const editingRunId = ref(null);
  /**
   * The open Setup's Buffer, kept while its panel is away (another Context
   * tab): `{place, km}`, `place` being Setup's own key for the place.
   */
  const setupBuffer = shallowRef(null);
  /**
   * New area while Draw takes its one shape: `{workflowId, shape}`, or null.
   */
  const drawing = ref(null);
  /** The shape New area drew last, marked "just drawn" in Setup's places. */
  const justDrawnMarkId = ref(null);
  // The colour New area draws in, once picked; until then Draw's own.
  const pickedColor = ref(null);
  const newAreaColor = computed(
    () => pickedColor.value ?? display.draw?.color ?? 'primary',
  );
  // Bumped by each New area, so an older one that ends late changes nothing.
  let drawSeq = 0;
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
        for (const runId of listViews.keys())
          if (!list.some((run) => run.runId === runId)) listViews.delete(runId);
      }),
      host.registry.subscribe((list) => {
        workflows.value = list;
        if (!list.some((def) => def.workflowId === setupWorkflowId.value))
          closeSetup();
      }),
    ];
  }

  // `geometry`: an area's, line's or point's, so Setup knows whether a
  // buffer fits; `bufferKm`: the buffer the place comes with (a run's own,
  // on Edit), or null.
  const optionOf = ({ key, label, detail, markId, scope, bufferKm }) => ({
    key,
    label,
    // The place's own name, untranslated, for a host matching typed names.
    name: scope?.name ?? null,
    detail: detail || '',
    markId: markId ?? null,
    geometry: scope?.kind === 'aoi' ? (scope.geometry ?? null) : null,
    bufferKm: Number.isFinite(bufferKm) ? bufferKm : null,
  });

  /** Replace the listed places a run can start from, when they changed. */
  function publishScopes(list) {
    listed = (list ?? []).map(optionOf);
    const outlines = new Map(
      (list ?? [])
        .filter((option) => option?.markId && option.scope)
        .map((option) => [option.markId, outlineKey(option.scope)]),
    );
    const before = markOutlines.value;
    if (
      outlines.size !== before.size ||
      [...outlines].some(([id, key]) => before.get(id) !== key)
    )
      markOutlines.value = outlines;
    showPlaces();
  }

  /**
   * True when the drawn shape a run ran on was moved or reshaped since:
   * its outline now differs from the run's. A removed or hidden
   * shape is not "modified".
   */
  function areaModified(run) {
    const scope = run?.resolvedInput?.scope;
    const now = scope?.markId ? markOutlines.value.get(scope.markId) : null;
    return Boolean(now) && now !== outlineKey(scope);
  }

  /** The drawn shape a run ran on as it is now, or null. */
  function currentScopeOf(run) {
    const markId = run?.resolvedInput?.scope?.markId;
    if (!markId) return null;
    return (
      host?.scopes?.().find((option) => option.markId === markId)?.scope ?? null
    );
  }

  function showPlaces() {
    const next = givenPlace.value
      ? [optionOf(givenPlace.value), ...listed]
      : listed;
    const same =
      next.length === scopeOptions.value.length &&
      next.every((option, i) =>
        [
          'key',
          'label',
          'name',
          'detail',
          'markId',
          'geometry',
          'bufferKm',
        ].every((field) => option[field] === scopeOptions.value[i][field]),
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

  /** What `workflowId`'s Setup panel picked for `place` (`{key, label}`). */
  function panelPicksOf(workflowId, place) {
    return panelPicks[pickKey(workflowId, place)] ?? {};
  }

  /** Keep a Setup panel's pick for `place`, as a plain value. */
  function setPanelPick(workflowId, place, name, value) {
    (panelPicks[pickKey(workflowId, place)] ??= {})[name] = plainOf(value);
  }

  /**
   * Show a workflow's Setup in Context ▸ Runs. `params` (a run's, to set it
   * up again) replace its settings; `scopeKey` picks where it runs, or
   * `markId` the drawn shape it runs on, or `place` (`{label, scope,
   * detail?, bufferKm?}`, a scope the app does not list, with the buffer it
   * starts with) is added first and picked.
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
    } else {
      const kept = settingsOf(def);
      // A workflow placed by its fields (Directions) opens with its places
      // empty, waiting for the first pick: the last run's places would make
      // one new pick run at once with the other old one. Its other settings
      // stay; opened again while it shows, it keeps what is typed.
      if (def.placedByFields && workflowId !== setupWorkflowId.value)
        for (const control of def.controls ?? [])
          if (control.kind === 'place') kept[control.param] = null;
    }
    const given =
      place?.scope && typeof place.label === 'string' && place.label
        ? {
            key: GIVEN_PLACE_KEY,
            label: place.label,
            detail: place.detail || '',
            scope: place.scope,
            bufferKm: place.bufferKm,
          }
        : null;
    if (given || workflowId !== setupWorkflowId.value) {
      givenPlace.value = given;
      showPlaces();
    }
    if (given) scopeKey = GIVEN_PLACE_KEY;
    if (markId || (scopeKey && scopeKey !== GIVEN_PLACE_KEY)) {
      // The places as they are now: a shape drawn or an item picked a
      // moment ago is listed.
      publishScopes(host?.scopes?.() ?? []);
      if (markId)
        scopeKey =
          scopeOptions.value.find((option) => option.markId === markId)?.key ??
          scopeKey;
    }
    // Opened with no place named: not on one this workflow cannot run on
    // while another place would do.
    if (!scopeKey) {
      const places = host?.scopes?.() ?? [];
      const now =
        places.find((option) => option.key === setupScopeKey.value) ??
        places[0];
      const fit = places.find((option) => scopeFits(def, option.scope));
      if (now && fit && !scopeFits(def, now.scope)) {
        publishScopes(places);
        scopeKey = fit.key;
      }
    }
    if (scopeKey) setupScopeKey.value = scopeKey;
    // A run's panel picks come back with its place.
    const picked = (params && def.setupPanel?.params) || [];
    if (picked.length) {
      const option =
        scopeOptions.value.find((item) => item.key === setupScopeKey.value) ??
        scopeOptions.value[0];
      panelPicks[pickKey(workflowId, option)] = Object.fromEntries(
        picked
          .filter(
            (name) => Object.hasOwn(params, name) && params[name] !== undefined,
          )
          .map((name) => [name, plainOf(params[name])]),
      );
    }
    setupBuffer.value = null;
    editingRunId.value =
      typeof editRunId === 'string' && editRunId ? editRunId : null;
    setupWorkflowId.value = workflowId;
    reveal(null);
    return true;
  }

  function closeSetup() {
    cancelDrawing();
    setupWorkflowId.value = null;
    setupBuffer.value = null;
    editingRunId.value = null;
    justDrawnMarkId.value = null;
    if (givenPlace.value) {
      givenPlace.value = null;
      showPlaces();
    }
  }

  /** The Draw shapes a workflow can run on, for Setup's New area. */
  function newAreaShapes(def) {
    if (!def?.appliesTo?.scopes.includes('aoi')) return [];
    const { geometry } = def.appliesTo;
    return NEW_AREA_SHAPES.filter(
      (entry) => !geometry.length || geometry.includes(entry.geometry),
    );
  }

  /**
   * New area: Draw takes one `shape` (Draw's own name for it), then Setup
   * shows again with that shape picked (a phone's Context sheet opens
   * again). Esc or Cancel drawing gives back the place picked before. Resolves to the drawn shape's id, or null.
   */
  async function drawNewArea(shape) {
    const workflowId = setupWorkflowId.value;
    if (!workflowId) return null;
    const before = setupScopeKey.value;
    const seq = (drawSeq += 1);
    drawing.value = { workflowId, shape };
    let markId = null;
    try {
      // A colour picked here is this shape's only: Draw keeps its own.
      const color = pickedColor.value ? { color: pickedColor.value } : {};
      markId =
        (await display.act('drawOnce', { shape, ...color, openCard: false })) ??
        null;
    } catch {
      markId = null;
    }
    if (seq !== drawSeq) return null;
    drawing.value = null;
    if (setupWorkflowId.value !== workflowId) return null;
    // On a phone the first tap on the map closed the Context sheet: Setup
    // shows again, drawn or not.
    reveal(null);
    if (markId) {
      // The places as they are now: the new shape is listed.
      publishScopes(host?.scopes?.() ?? []);
      const option = scopeOptions.value.find(
        (entry) => entry.markId === markId,
      );
      if (option) {
        setupScopeKey.value = option.key;
        justDrawnMarkId.value = markId;
        return markId;
      }
    }
    setupScopeKey.value = before;
    return null;
  }

  /**
   * Draw the waiting New area as another `shape` instead: Draw switches and
   * keeps waiting for the one shape.
   */
  function switchDrawingShape(shape) {
    if (!drawing.value || drawing.value.shape === shape) return;
    drawing.value = { ...drawing.value, shape };
    display.act('setDrawShape', shape);
  }

  /**
   * New area's colour, from Draw's swatches (Draw ignores any other); a
   * shape being drawn takes it too.
   */
  function setNewAreaColor(color) {
    if (typeof color !== 'string' || !color) return;
    pickedColor.value = color;
    if (drawing.value) display.act('setDrawColor', color);
  }

  /** Stop a New area that waits for its shape: Draw switches off. */
  function cancelDrawing() {
    if (!drawing.value) return;
    drawing.value = null;
    drawSeq += 1;
    if (display.draw?.active) display.act('toggleDraw');
  }

  /** The workflows that can run on drawn shape `markId`, as it is now. */
  function workflowsForMark(markId) {
    const option = host?.scopes?.().find((entry) => entry.markId === markId);
    return option
      ? workflows.value.filter((def) => scopeFits(def, option.scope))
      : [];
  }

  /**
   * The workflows that can run on the selected item, as it is now: those
   * its kind of place fits (a moving item is no observer) and, where a
   * workflow names layers, those of the item's layer.
   */
  function workflowsForSelected() {
    const option = host?.scopes?.().find((entry) => entry.key === 'selected');
    return option
      ? workflows.value.filter(
          (def) =>
            scopeFits(def, option.scope) &&
            workflowApplies(def, {
              scope: 'entity',
              layer: option.scope.layer,
            }),
        )
      : [];
  }

  /** The workflows that can run on `scope` (an imported area's, Areas). */
  function workflowsForScope(scope) {
    return scope ? workflows.value.filter((def) => scopeFits(def, scope)) : [];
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

  /**
   * Setup on the place listed under `scopeKey` now, nothing run until Run;
   * null without the workflow or that place. Setup lists the places as they
   * are now, and a New area still waiting for its shape ends.
   */
  function openSetupOn(workflowId, scopeKey) {
    const places = host?.scopes?.() ?? [];
    if (!workflows.value.some((item) => item.workflowId === workflowId))
      return null;
    if (!places.some((entry) => entry.key === scopeKey)) return null;
    cancelDrawing();
    publishScopes(places);
    return openSetup(workflowId, { scopeKey }) || null;
  }

  /** Show a run's detail; a live one off the map takes it again. */
  function select(runId) {
    closeSetup();
    selectedRunId.value = runId;
    const record = runId ? host?.runs.get(runId) : null;
    // A refused run would be refused again, and take the map from the run
    // that holds it.
    // A kept run shows the result it was left with; it never searches by itself.
    // Opening a hidden one puts it back on the map, as Show does.
    if (record?.kept && !record.artifactsShown && !going(record)) {
      host.runs.showArtifacts(runId);
    }
    if (
      record?.live &&
      !record.kept &&
      !record.liveOn &&
      !going(record) &&
      record.error?.code !== 'refused' &&
      record.rerunError?.code !== 'refused'
    ) {
      try {
        host.runs.reopen?.(runId);
      } catch {
        // Another run of it is starting; its detail shows it as it is.
      }
    }
  }

  /** Remove every run; live ones let go of the map. Returns how many. */
  function clearAll() {
    let count = 0;
    for (const record of host?.runs.list() ?? [])
      if (host.runs.clear(record.runId)) count += 1;
    selectedRunId.value = null;
    return count;
  }

  /**
   * Run `runId` again on its own place and settings: a live run searches
   * its place anew and stays the same run; a tool run starts a new one.
   * @returns {{run?: object, error?: Error}}
   */
  function runAgain(runId) {
    const record = host?.runs.get(runId);
    if (!record) return { error: new Error('No such run') };
    // Its area moved or changed shape: run again on the area as it is now,
    // in place of this run (as Edit's Run does).
    const moved = areaModified(record) ? currentScopeOf(record) : null;
    if (moved)
      return start({
        workflowId: record.workflowId,
        params: record.resolvedInput.params,
        scope: moved,
        origin: 'ui',
        replaces: runId,
      });
    if (record.live) return reopenLive(runId);
    const { workflowId, resolvedInput } = record;
    return start({
      workflowId,
      params: resolvedInput.params,
      scope: resolvedInput.scope,
      origin: 'ui',
    });
  }

  /** A live run searches its own place anew and stays the same run. */
  function reopenLive(runId) {
    try {
      const run = host.runs.reopen?.(runId) ?? null;
      reveal(runId);
      return run ? { run } : { error: new Error('The run is starting') };
    } catch (error) {
      return { error };
    }
  }

  /**
   * Hide on map / Show on map: a live run lets go of the map or takes it
   * again, on the place it ran on; a tool run hides or draws its overlays.
   */
  function toggleOnMap(runId) {
    const record = host?.runs.get(runId);
    if (!record) return;
    // A kept live run is not on the map by search; Show reads its kept result.
    if (record.live && !record.kept) {
      if (record.liveOn) host.runs.stopLive?.(runId);
      else if (!going(record)) reopenLive(runId);
      return;
    }
    if (record.artifactsShown) host.runs.hideArtifacts(runId);
    else host.runs.showArtifacts(runId);
  }

  /**
   * Setup on a run's own place and settings; its Run updates that run.
   * `label` names the place in Setup (the run's place name by default).
   */
  function editRun(runId, label) {
    const record = host?.runs.get(runId);
    if (!record) return false;
    const { workflowId, resolvedInput } = record;
    const name =
      label ||
      (typeof record.placeName === 'string' && record.placeName) ||
      (typeof resolvedInput.scope?.name === 'string' &&
        resolvedInput.scope.name) ||
      workflowId;
    return openSetup(workflowId, {
      params: resolvedInput.params,
      place: {
        label: name,
        scope: resolvedInput.scope,
        // A run with no buffer had none: Edit keeps it so, even for a pin.
        bufferKm: resolvedInput.params?.buffer_km ?? 0,
      },
      editRunId: runId,
    });
  }

  /** Leave an Edit's Setup unchanged: its run shows as it was. */
  function backToResults() {
    const runId = editingRunId.value;
    closeSetup();
    if (runId && host?.runs.get(runId)) reveal(runId);
  }

  return {
    runs,
    workflows,
    shown,
    hostNote,
    selectedRunId,
    revealRevision,
    scopeOptions,
    setupWorkflowId,
    setupScopeKey,
    editingRunId,
    drawing,
    justDrawnMarkId,
    settings,
    setupBuffer,
    keepSetupBuffer: (place, km) => {
      setupBuffer.value = { place, km };
    },
    newAreaShapes,
    newAreaColor,
    setNewAreaColor,
    drawNewArea,
    switchDrawingShape,
    cancelDrawing,
    clearAll,
    runAgain,
    areaModified,
    markOutlines,
    toggleOnMap,
    editRun,
    backToResults,
    /** Rename a run; empty text gives it back its default name. */
    rename: (runId, name) => host?.runs.rename?.(runId, name) ?? null,
    /** A list row: the run's detail, and the camera frames it. */
    openRun: (runId) => {
      select(runId);
      host?.frameRun?.(runId);
    },
    startWith,
    startOn,
    openSetupOn,
    settingsOf,
    panelPicksOf,
    setPanelPick,
    openSetup,
    closeSetup,
    workflowsForMark,
    workflowsForSelected,
    workflowsForScope,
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
     * does not.
     */
    select,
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
    /**
     * Open an evidence item: `{layerId, id}`. Given the run it is listed in
     * (a pass's Open), Context turns to Inspect, where the item's card leads
     * back to that run, once the host has followed it: one it could not
     * (`{ok: false}`, say with its layer off) keeps the run on screen, as
     * does a later Open or another run's detail meanwhile. Then resolves to
     * whether Context turned.
     */
    open: (target, runId = null) => {
      const result = host?.open?.(target);
      if (!runId || !target) return result;
      const count = (openCount += 1);
      return Promise.resolve(result).then(
        (outcome) => {
          if (
            outcome?.ok === false ||
            count !== openCount ||
            selectedRunId.value !== runId
          )
            return false;
          openedFrom.value = {
            runId,
            layerId: target.layerId,
            id: String(target.id),
          };
          shown.value = false;
          return true;
        },
        () => false,
      );
    },
    /**
     * Run `runId`'s pass list view (see listViews), made by `fresh()` the
     * first time.
     */
    listView: (runId, fresh) => {
      if (!listViews.has(runId)) listViews.set(runId, reactive(fresh()));
      return listViews.get(runId);
    },
    /** The run an item's Open came from, while that run is still listed. */
    openedFromRun: (layerId, id) => {
      const from = openedFrom.value;
      return from &&
        from.layerId === layerId &&
        from.id === String(id) &&
        runs.value.some((run) => run.runId === from.runId)
        ? from.runId
        : null;
    },
    /** Back from an opened item's card to the run it was opened from. */
    backToRun: () => {
      const from = openedFrom.value;
      openedFrom.value = null;
      if (!from || !runs.value.some((run) => run.runId === from.runId))
        return false;
      // A Setup opened meanwhile would stand in front of the run.
      closeSetup();
      reveal(from.runId);
      return true;
    },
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
