/**
 * Recent Imagery as a live workflow (src/workflows/registry.js `live`): TOOLS
 * ▸ Imagery opens its Setup, and a run sets the layer's area and settings,
 * turns it on and shows the layer's readout as the run's results in Context
 * ▸ Runs. The layer stays in the layer manager for share links, voice and
 * hosts; only its switch row goes while this is installed.
 *
 * One guard keeps "imagery on the map" and "one live run" in step: the layer
 * turned on with no live run (a share link, a reload, voice, the omnibar,
 * the chat's suggested view, a host's toggle) adopts a run on the layer's
 * own area; the layer turned off elsewhere releases the live run, which
 * stays listed. In Runs, only Remove takes the imagery off.
 */
import { msg, t } from '../i18n/index.js';
import { displayMetres } from '../layers/recentImagery/display.js';
import {
  PIN_BOX_SIDE_KM,
  dequantizeBox,
} from '../layers/recentImagery/model.js';
import { areaForPlace } from '../layers/recentImagery/placeArea.js';
import { keptThumbnailRequest } from '../ui/imageryHost.js';
import { mapViewInsets } from '../ui/mapViewInsets.js';
import {
  IMAGERY_LAYER,
  IMAGERY_WORKFLOW,
  passPickParams,
} from '../ui/imageryHere.js';
import { localizeNotice } from '../ui/recentImagery/notices.js';
import RecentImageryRunPanel from '../ui/views/panels/RecentImageryRunPanel.vue';

export const RECENT_IMAGERY_WORKFLOW = IMAGERY_WORKFLOW;

/** The run's place names for an area the layer already had. */
const ADOPTED_NAMES = {
  'share-restore': msg('Shared area'),
  'local-restore': msg('Saved area'),
};

/**
 * How far a kept box and the layer's box may differ, in degrees. The page
 * link keeps the box to 5 decimals, so the layer comes back rounded by up to
 * 5e-6 from the kept run's exact edges; 1e-5 (about 1 m) covers that.
 */
const BOX_TOLERANCE = 1e-5;
const SIDES = ['west', 'south', 'east', 'north'];
const closeBox = (a, b) =>
  Boolean(a && b) &&
  SIDES.every((side) => Math.abs(a[side] - b[side]) <= BOX_TOLERANCE);

const sameBox = (a, b) =>
  ['west', 'south', 'east', 'north'].every(
    (side) => Math.abs(a[side] - b[side]) < 1e-9,
  );

/**
 * What a run keeps of the readout to show it again after a reload: the days
 * the layer found, the one on the map, and the satellite and Max cloud its
 * list was filtered by, as plain data. A picture is a blob address that dies
 * with the page, so a day keeps what the thumbnail request needs instead
 * (`candidate`: its product, day and scenes) and the panel fetches the
 * picture again over `scene`.
 * @param {?object} snapshot The layer's snapshot.
 * @param {?Array<object>} [days] Every day the layer found, the ones its
 *   filters hide included (layer `unfilteredCandidates`); else the listed ones.
 * @returns {?object} Null when the layer holds no box.
 */
export function keepImageryView(snapshot, days = snapshot?.candidates) {
  const box = snapshot?.box;
  if (!box) return null;
  return {
    scene: {
      west: box.west,
      south: box.south,
      east: box.east,
      north: box.north,
    },
    days: (days ?? []).map((candidate) => ({
      id: candidate.key,
      date: candidate.day,
      cloud: Number.isFinite(candidate.cloud?.max) ? candidate.cloud.max : null,
      candidate: {
        key: candidate.key,
        product: candidate.product,
        day: candidate.day,
        granules: candidate.granules ?? [],
        // What the card's cloud words and bar read, as the live card does.
        cloud: candidate.cloud
          ? { min: candidate.cloud.min, max: candidate.cloud.max }
          : null,
        ...(Number.isFinite(candidate.siteCloud?.cloudPct) && {
          siteCloud: { cloudPct: candidate.siteCloud.cloudPct },
        }),
        ...(candidate.satellites && { satellites: [...candidate.satellites] }),
      },
    })),
    // Slot B alone shows while A is unpinned in a compare mode.
    shownDayId: snapshot.shown?.a ?? snapshot.shown?.b ?? null,
    kind: snapshot.kind ?? 'optical',
    preset: snapshot.show ?? '',
    // A satellite id (null for Any) and a percentage (null for Any).
    satellite: snapshot.satellite ?? null,
    maxCloud: snapshot.maxCloud ?? null,
  };
}

/** The map overlay of a kept readout: the area outline, as a run's buffer. */
export function imageryArtifacts(view) {
  const box = view?.scene;
  if (!box) return [];
  const { west, south, east, north } = box;
  return [
    {
      kind: 'outline',
      positions: [
        { lat: south, lon: west },
        { lat: south, lon: east },
        { lat: north, lon: east },
        { lat: north, lon: west },
      ],
      label: '',
    },
  ];
}

/** The layer's snapshot once its search is over, or as it is when `signal` aborts. */
function searchedSnapshot(layer, signal) {
  return new Promise((resolve) => {
    let off = null;
    let last = layer.getSnapshot();
    const end = () => {
      off?.();
      signal?.removeEventListener('abort', end);
      resolve(last);
    };
    const look = (snapshot) => {
      last = snapshot;
      if (!snapshot.searching && !snapshot.siteWaiting) end();
    };
    if (signal?.aborted || (!last.searching && !last.siteWaiting)) return end();
    signal?.addEventListener('abort', end, { once: true });
    off = layer.subscribe(look);
  });
}

/** What chat and voice are told of the days found (English, as a tool's summary). */
function daysFound({
  searching,
  error,
  candidates = [],
  cloudHiddenDays = 0,
  readout,
  lookback,
}) {
  if (searching)
    return 'The image days are still loading; they show on the map as they arrive.';
  const days = new Set(candidates.map(({ day }) => day)).size;
  // Beside its days, the layer's "error" is only advice (zoom in to compare).
  if (!days && error) return `No image days to show: ${error}`;
  if (!days && cloudHiddenDays)
    return `No image day is under the cloud limit asked for; ${cloudHiddenDays} cloudier ${cloudHiddenDays === 1 ? 'day is' : 'days are'} hidden.`;
  if (!days)
    return `No image days found in the last ${lookback?.days ?? 30} days.`;
  return `${days} image day${days === 1 ? '' : 's'} found.${readout ? ` On the map: ${readout}.` : ''}`;
}

/** What a run keeps of the readout, to reopen it as it was left. */
const VIEW_PARAMS = ['a', 'b', 'mode', 'split', 'satellite', 'kind', 'show'];

/**
 * @param {object} options
 * @param {{registry: object, runs: object}} options.workflows
 *   installWorkflows' registry and runs.
 * @param {object} options.dataManager The layer manager.
 * @param {object} options.layer The Recent Imagery layer module.
 * @param {?{setRowHidden?: Function}} [options.presentation] The layer
 *   panel's presentation, whose switch row this hides.
 * @returns {() => void} Uninstall: the definition, the guard and the row.
 */
export function installRecentImageryWorkflow({
  workflows,
  dataManager,
  layer,
  presentation = null,
}) {
  const { registry, runs } = workflows;
  // Runs the guard started on an area the layer already had, until they start.
  const adopting = new Set();
  // The box the live run set: moved elsewhere, the run lets go of it.
  let owned = null;
  // The holding run's readout last read on its own box (`keep`).
  let lastRead = null;
  const own = (runId) => {
    const box = layer.getSnapshot?.()?.box;
    owned = box ? { runId, box: { ...box } } : null;
    // A run that takes the map again reads afresh, not its last time's days.
    lastRead = null;
  };
  // Turning the layer off for `stop` or a refusal is not "off elsewhere".
  let ownOff = 0;
  const turnOff = async () => {
    if (!dataManager.isEnabled?.(IMAGERY_LAYER)) return;
    ownOff += 1;
    try {
      await dataManager.setEnabled(IMAGERY_LAYER, false, { origin: 'user' });
    } catch (error) {
      console.warn(
        '[RecentImageryWorkflow] turning the layer off failed:',
        error,
      );
    } finally {
      ownOff -= 1;
    }
  };
  // A run is turning the layer on: it comes on for that run or for none.
  let ownOn = 0;
  const turnOn = async () => {
    if (dataManager.isEnabled?.(IMAGERY_LAYER)) return;
    ownOn += 1;
    try {
      await dataManager.setEnabled(IMAGERY_LAYER, true, { origin: 'user' });
    } catch (error) {
      console.warn(
        '[RecentImageryWorkflow] turning the layer on failed:',
        error,
      );
    } finally {
      ownOn -= 1;
    }
  };
  /** The layer's Detail and Max cloud as the run's settings. */
  const layerSettings = () => {
    const { detail, maxCloud } = layer.getParams?.() ?? {};
    return {
      detail: ['auto', '10m', '30m', '250m'].includes(detail) ? detail : 'auto',
      maxCloud: maxCloud ?? 'any',
    };
  };
  /**
   * Settings through the manager, so the saved state and the share link
   * follow them; straight to the layer where the manager cannot.
   */
  const applyParams = (params) =>
    dataManager.setLayerParams?.(IMAGERY_LAYER, params, { origin: 'user' }) ||
    layer.setParams(params);
  const refusal = () =>
    layer.getSnapshot?.()?.boxError || msg('That outline cannot anchor a box');

  /** The layer call for an area (placeArea.js `how`); false when refused. */
  const applyArea = (area) => {
    if (area.how === 'site') return layer.boxFromOutline(area.outline);
    if (area.how === 'pin') return layer.boxFromPinAt(area.lon, area.lat);
    return layer.setBox(area.box);
  };

  async function start({ place, params, run, signal }) {
    // No summary: the run's head line already says where.
    const summary = { summary: '' };
    // An area the layer turned on with: keep it, its pins and its settings.
    if (adopting.delete(run.runId) && dataManager.isEnabled?.(IMAGERY_LAYER)) {
      if (layer.getSnapshot?.()?.box) {
        own(run.runId);
        return summary;
      }
      const refused = refusal();
      void turnOff();
      return { refused: localizeNotice(refused) };
    }
    // A buffered area is already as wide as asked: no padding on top. A pin
    // keeps its own box until its buffer's disc is wider.
    const pin =
      run.resolvedInput?.scope?.geometry === 'point'
        ? run.resolvedInput.scope.positions?.[0]
        : null;
    const area =
      pin && 2 * (params.buffer_km ?? 0) < PIN_BOX_SIDE_KM
        ? { how: 'pin', lon: pin.lon, lat: pin.lat }
        : areaForPlace(place, { padded: !params.buffer_km });
    if (area.refused || !applyArea(area)) {
      const refused = area.refused ?? refusal();
      // An earlier run's imagery does not stay on without its run.
      void turnOff();
      return { refused: localizeNotice(refused) };
    }
    own(run.runId);
    const settings = {};
    if (typeof params.detail === 'string') settings.detail = params.detail;
    if (typeof params.maxCloud === 'string')
      settings.maxCloud = params.maxCloud;
    // A first open lets START HERE pick; a reopened run is as it was left.
    const view = run.viewState ?? {
      a: null,
      b: null,
      mode: 0,
      satellite: 'any',
    };
    const { alpha, clouds, byKind, ...viewParams } = view;
    // A first open, or a run saved before kinds existed, starts optical on
    // the default look: nothing carries over from the layer's last run.
    applyParams({ kind: 'optical', show: '', ...settings, ...viewParams });
    // The other kinds come back once the kind on screen is set.
    layer.restoreKindStashes?.(byKind ?? {});
    if (Number.isFinite(alpha)) layer.setAlpha?.(alpha);
    // Show clouds is the run's own: a first open starts with them hidden.
    layer.setShowClouds?.(clouds === true);
    if (params.pick && !run.viewState) {
      const now = layer.getParams();
      const pick = passPickParams(params.pick, dequantizeBox(now), now.detail);
      if (pick) applyParams(pick);
    }
    await turnOn();
    // Removed or replaced meanwhile: the map is no longer this run's.
    if (signal?.aborted) return summary;
    if (dataManager.isEnabled?.(IMAGERY_LAYER) === false)
      return {
        refused: t('{name} could not start.', { name: t('Recent imagery') }),
      };
    // Framing is a courtesy: imagery shows even where the camera cannot fly.
    try {
      await layer.flyToBox?.({ insetsFor: mapViewInsets });
    } catch (error) {
      console.warn('[RecentImageryWorkflow] framing the area failed:', error);
    }
    return summary;
  }

  /**
   * The readout as the run leaves it. The layer's own while it still shows
   * the run's box; once it holds the next box, or has cleared its days on
   * the way off, the one last read on the run's box (`lastRead`).
   */
  const keep = (record) => {
    const snapshot = layer.getSnapshot?.();
    const read = lastRead && lastRead.runId === record.runId ? lastRead : null;
    const box =
      owned && owned.runId === record.runId ? owned.box : (read?.box ?? null);
    const movedOn =
      box &&
      (!snapshot?.box ||
        !sameBox(box, snapshot.box) ||
        snapshot.enabled === false ||
        dataManager.isEnabled?.(IMAGERY_LAYER) === false);
    if (movedOn) return read?.view ?? null;
    const view = keepImageryView(
      snapshot,
      layer.unfilteredCandidates?.() ?? snapshot?.candidates,
    );
    if (view && box) lastRead = { runId: record.runId, box, view };
    return view;
  };

  const def = {
    workflowId: RECENT_IMAGERY_WORKFLOW,
    title: msg('Recent imagery'),
    icon: 'satellite_alt',
    group: 'monitor',
    section: 'imagery',
    frame: 'place',
    appliesTo: { scopes: ['entity', 'aoi', 'scene'], moving: false },
    controls: [
      {
        param: 'detail',
        kind: 'segmented',
        label: msg('Detail'),
        options: [
          { value: 'auto', label: msg('Auto') },
          { value: '10m', label: displayMetres(10) },
          { value: '30m', label: displayMetres(30) },
          { value: '250m', label: displayMetres(250) },
        ],
        default: 'auto',
      },
      {
        param: 'maxCloud',
        kind: 'slider',
        label: msg('Max cloud'),
        // Shown in a run's head, after its place and size.
        head: true,
        options: [
          { value: 'any', label: msg('Any') },
          { value: '50', label: '50%' },
          { value: '20', label: '20%' },
          { value: '10', label: '10%' },
        ],
        default: 'any',
      },
    ],
    live: {
      start,
      stop: () => turnOff(),
      // The days and outline as the run lets go of the map, to show later.
      keep,
      // The run is over once the layer is on: only the answer waits for its days.
      async tell(run, { signal }) {
        const snapshot = await searchedSnapshot(layer, signal);
        // Another run took the layer meanwhile: these days are not this one's.
        return owned?.runId === run.runId ? daysFound(snapshot) : null;
      },
      artifacts: imageryArtifacts,
      panel: RecentImageryRunPanel,
    },
  };
  const unregister = registry.register(def);
  presentation?.setRowHidden?.(IMAGERY_LAYER, true);
  if (typeof layer.requestThumbnail === 'function')
    keptThumbnailRequest.value = (...args) => layer.requestThumbnail(...args);

  /** A run for imagery the layer shows without one, named `name`. */
  const adopt = (name, restored = false) => {
    // A refused view still names the place the run was for; with no ground
    // in view there is none, and the imagery goes off without a run.
    const box = layer.getSnapshot?.()?.box ?? layer.viewBox?.();
    if (!box) {
      void turnOff();
      return;
    }
    try {
      const record = runs.start({
        workflowId: RECENT_IMAGERY_WORKFLOW,
        params: layerSettings(),
        scope: {
          kind: 'scene',
          bounds: {
            west: box.west,
            south: box.south,
            east: box.east,
            north: box.north,
          },
          name,
        },
        origin: 'ui',
      });
      adopting.add(record.runId);
      if (restored) pending = { runId: record.runId, box: { ...box } };
    } catch (error) {
      console.warn('[RecentImageryWorkflow] no run for the imagery:', error);
      void turnOff();
    }
  };

  /** The newest kept run of this workflow on `box`, or null. */
  const keptRunOn = (box) => {
    let best = null;
    for (const record of runs.list()) {
      if (record.kept !== true || record.workflowId !== RECENT_IMAGERY_WORKFLOW)
        continue;
      // The box the layer had: a site's outline bounds come back padded.
      const there =
        record.keptView?.scene ?? record.resolvedInput?.scope?.bounds;
      if (!closeBox(there, box)) continue;
      if (!best || (record.createdAt ?? 0) > (best.createdAt ?? 0))
        best = record;
    }
    return best;
  };

  /** Make a kept run the live one: it takes the layer as it is, no new box. */
  const reuse = (kept) => {
    adopting.add(kept.runId);
    try {
      if (runs.reopen(kept.runId)) return true;
    } catch (error) {
      console.warn(
        '[RecentImageryWorkflow] reopening the kept run failed:',
        error,
      );
    }
    adopting.delete(kept.runId);
    return false;
  };

  // The run adopted for a restored layer, until it is changed or replaced:
  // kept runs may arrive after the layer is on (the host restores them async).
  let pending = null;
  let replacing = false;
  const unchanged = (record) => {
    if (!record || record.name !== null) return false;
    if (runs.liveRun(RECENT_IMAGERY_WORKFLOW)?.runId !== record.runId)
      return false;
    if (!closeBox(pending.box, layer.getSnapshot?.()?.box)) return false;
    // The first save and the first start are the run's own; later ones are not.
    if (record.startedAt != null) {
      pending.startedAt ??= record.startedAt;
      if (record.startedAt !== pending.startedAt) return false;
    }
    if (record.viewState != null) {
      const view = JSON.stringify(record.viewState);
      pending.view ??= view;
      if (view !== pending.view) return false;
    }
    return true;
  };
  const offRuns = runs.subscribe?.(() => {
    if (!pending || replacing) return;
    const record = runs.get(pending.runId);
    if (!unchanged(record)) {
      pending = null;
      return;
    }
    const kept = keptRunOn(pending.box);
    if (!kept) return;
    // The kept run replaces the adopted one: the same area, nothing lost.
    replacing = true;
    try {
      // Reopen first: a failed reopen must not leave the layer with no run.
      if (!reuse(kept)) return;
      const adoptedId = pending.runId;
      pending = null;
      runs.clear(adoptedId);
    } finally {
      replacing = false;
    }
  });

  // The guard: the layer's switch and the live run move together.
  const offManager = dataManager.subscribe?.((change) => {
    if (change?.type !== 'visibility' || change.layerId !== IMAGERY_LAYER)
      return;
    if (change.enabled === false) {
      if (!ownOff) runs.release(RECENT_IMAGERY_WORKFLOW);
      return;
    }
    if (change.enabled !== true || runs.liveRun(RECENT_IMAGERY_WORKFLOW))
      return;
    // The run it was coming on for has gone: so does the imagery.
    if (ownOn) {
      void turnOff();
      return;
    }
    if (!layer.getSnapshot?.()?.box) layer.useCurrentView?.();
    const restored = change.origin in ADOPTED_NAMES;
    // A reload left the layer on with a kept run on its area: that run is
    // the live one, not a second "Saved area".
    const kept = restored ? keptRunOn(layer.getSnapshot?.()?.box) : null;
    if (kept && reuse(kept)) return;
    adopt(t(ADOPTED_NAMES[change.origin] ?? 'This view'), restored);
  });

  // While a run holds the map, it keeps the readout as the person leaves it.
  const offLayer = layer.subscribe?.((snapshot) => {
    const record = runs.liveRun(RECENT_IMAGERY_WORKFLOW);
    if (!record || record.status !== 'succeeded') return;
    // Another action moved the imagery (find_imagery, the panel's own box):
    // the run and its outline let go, and the new box gets a run of its own.
    const box = (snapshot ?? layer.getSnapshot?.())?.box;
    if (owned?.runId === record.runId && box && !sameBox(owned.box, box)) {
      // Released while it still owns its box, so it keeps that box's readout.
      runs.release(RECENT_IMAGERY_WORKFLOW);
      owned = null;
      adopt(t('This view'));
      return;
    }
    // Days arriving or another day shown: a keep hook hears of it.
    runs.readoutChanged?.(record.runId);
    const params = layer.getParams();
    const state = Object.fromEntries(
      VIEW_PARAMS.map((key) => [key, params[key]]),
    );
    state.byKind = layer.getKindStashes?.() ?? {};
    state.alpha = snapshot?.alpha ?? layer.getSnapshot?.()?.alpha ?? 1;
    state.clouds = Boolean((snapshot ?? layer.getSnapshot?.())?.showClouds);
    runs.saveViewState(record.runId, state);
  });

  return () => {
    offLayer?.();
    offManager?.();
    offRuns?.();
    unregister();
    keptThumbnailRequest.value = null;
    presentation?.setRowHidden?.(IMAGERY_LAYER, false);
  };
}
