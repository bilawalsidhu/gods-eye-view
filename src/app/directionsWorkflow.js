/**
 * TOOLS ▸ Map tools ▸ Directions: a live workflow, as Recent Imagery is
 * (recentImageryWorkflow.js). Its Setup has From and To, each a place typed
 * or picked on the globe, and Travel; it opens waiting for From's pick and
 * runs once both are set (RunSetup.vue). The run drives the Directions layer:
 * it turns the layer on, sets the travel mode, places A and B, waits for the
 * route and frames it. Its panel in Context ▸ Runs is the turn list and FLY
 * (DirectionsRunPanel.vue), presented from the layer's snapshot. The layer's
 * own row stays out of TOOLS; switched off elsewhere, it lets the run go.
 * Where the layer can answer it (`areaWithin`), Setup also offers the area
 * within a time of From: the run draws it itself and the layer stays off.
 */
import { ringAreaM2 } from '../annotations/drawMode.js';
import { formatAreaText } from '../data/distanceFormat.js';
import { msg, onLocaleChange, t } from '../i18n/index.js';
import { directionsStats } from '../layers/directions/index.js';
import { directionsRunView } from '../ui/directionsRunView.js';
import { translateFeedError } from '../ui/statusText.js';
import {
  TRAVEL_MODES,
  WITHIN_DEFAULT,
  WITHIN_TIMES,
  withinTitle,
} from '../ui/withinText.js';
import DirectionsRunPanel from '../ui/views/panels/DirectionsRunPanel.vue';
import { placeIsSet } from '../workflows/registry.js';
import { runFrame } from './workflows.js';

/**
 * What a run keeps of its route to show it after a reload: the line, the
 * turns and the totals, as plain data. Null while the layer has no route.
 * @param {?object} state The layer's snapshot.
 */
export function keepRouteView(state) {
  const route = state?.route;
  if (!route) return null;
  return {
    route: route.geometry.map(([lon, lat]) => [lon, lat]),
    turns: route.steps.map((step) => ({ ...step })),
    stepsTruncated: route.stepsTruncated === true,
    distanceM: route.distanceM,
    durationS: route.durationS,
    travel: route.mode ?? state.mode ?? null,
  };
}

/** The map overlay of a kept route: its line. */
export function routeArtifacts(view) {
  if (!Array.isArray(view?.route) || view.route.length < 2) return [];
  return [
    {
      kind: 'track',
      positions: view.route.map(([lon, lat]) => ({ lat, lon })),
      label: '',
    },
  ];
}

export const DIRECTIONS_WORKFLOW = 'directions';
/** Setup's Avoid ticks, each the road kind the route avoids where it can. */
const AVOID_PARAMS = Object.freeze({
  avoid_motorways: 'motorways',
  avoid_tolls: 'tolls',
  avoid_ferries: 'ferries',
});
const DIRECTIONS_LAYER = 'directions';

/** The road kinds to avoid; the ticks are hidden, and count, only for Drive. */
const avoidOf = (params, mode) =>
  mode === 'car'
    ? Object.entries(AVOID_PARAMS)
        .filter(([param]) => params[param] === true)
        .map(([, kind]) => kind)
    : [];

/** Whether a run is of the area within a time, not of a route. */
const isArea = (run) => run?.resolvedInput?.params?.find === 'area';

/**
 * @param {{
 *   workflows: {registry: object, runs: object},
 *   dataManager: {layers: Map<string, {module: object}>, setEnabled: Function,
 *     isEnabled?: Function, subscribe?: Function},
 *   presentation?: ?{setRowHidden?: Function},
 *   publish: (view: ?object) => void,
 *   connect: (actions: object) => () => void,
 *   flyTo?: ?(frame: {lat: number, lon: number, rangeM: number}) => void,
 *   openSetup?: ?() => void,
 *   annotations?: ?{annotate: Function},
 * }} deps `flyTo` frames a route that has come (runFrame's framing);
 *   `openSetup` opens Directions' Setup when voice turns the layer on;
 *   `annotations` takes an area the person adds to Areas.
 * @returns {?{destroy: () => void}} null without a Directions layer.
 */
export function installDirectionsWorkflow({
  workflows,
  dataManager,
  presentation = null,
  publish,
  connect,
  flyTo = null,
  openSetup = null,
  annotations = null,
}) {
  const layer = dataManager.layers.get(DIRECTIONS_LAYER)?.module;
  if (!workflows || typeof layer?.subscribe !== 'function') return null;
  const { registry, runs } = workflows;
  const areas = typeof layer.areaWithin === 'function';

  // The holding run's route as the layer last showed it: switched off
  // elsewhere, the layer clears it before the manager says so.
  let lastRoute = null;
  // Turning the layer off for `stop` or a refusal is not "off elsewhere".
  let ownOff = 0;
  const turnOff = async () => {
    lastRoute = null;
    layer.setParams({ clear: true });
    if (!dataManager.isEnabled?.(DIRECTIONS_LAYER)) return;
    ownOff += 1;
    try {
      await dataManager.setEnabled(DIRECTIONS_LAYER, false, { origin: 'user' });
    } finally {
      ownOff -= 1;
    }
  };

  /** The layer's route request ending: its snapshot once it is not routing. */
  const routed = (signal) =>
    new Promise((resolve) => {
      let stop = () => {};
      const check = () => {
        const state = layer.getSnapshot();
        if (state.status === 'routing' && !signal.aborted) return;
        stop();
        signal.removeEventListener('abort', check);
        resolve(state);
      };
      stop = layer.subscribe(check);
      signal.addEventListener('abort', check);
      check();
    });

  async function route({ params, signal }) {
    const { from, to } = params;
    // Setup sets both; a run asked for elsewhere may not have.
    if (!placeIsSet(from))
      return {
        refused: t('Set {name} first.', {
          name: t('From', { context: 'route' }),
        }),
      };
    if (!placeIsSet(to))
      return {
        refused: t('Set {name} first.', {
          name: t('To', { context: 'route' }),
        }),
      };
    await dataManager.setEnabled(DIRECTIONS_LAYER, true, { origin: 'user' });
    if (signal.aborted) return {};
    if (dataManager.isEnabled?.(DIRECTIONS_LAYER) === false)
      return {
        refused: t('{name} could not start.', { name: t('Directions') }),
      };
    // A route already shown goes; A then B makes one route request.
    const mode = params.mode ?? 'car';
    lastRoute = null;
    layer.setParams({ clear: true, mode, avoid: avoidOf(params, mode) });
    layer.placeEndpoint('a', { lat: from.lat, lon: from.lon });
    layer.placeEndpoint('b', { lat: to.lat, lon: to.lon });
    const state = await routed(signal);
    if (signal.aborted) return {};
    if (state.status !== 'ready' || !state.route) {
      const error = directionsStats(state).error ?? msg('No route found');
      return { refused: translateFeedError(error) || t(error) };
    }
    // The whole route in view, as a run opened from the list frames its
    // places; FLY, the drive along it, stays the person's to press.
    const frame = runFrame('place', {
      resolvedInput: {
        scope: {
          kind: 'global',
          positions: state.route.geometry.map(([lon, lat]) => ({ lat, lon })),
        },
      },
    });
    if (frame) flyTo?.(frame);
    return { summary: directionsStats(state).coverage };
  }

  /** The area within a time of From, as the run's own dashed overlay. */
  async function area({ params, signal }) {
    const { from } = params;
    if (!placeIsSet(from))
      return {
        refused: t('Set {name} first.', {
          name: t('From', { context: 'route' }),
        }),
      };
    // A route the last run left on goes.
    await turnOff();
    if (signal.aborted) return {};
    const mode = params.mode ?? 'car';
    const minutes = Number(params.minutes ?? WITHIN_DEFAULT);
    const { ring, error } = await layer.areaWithin(
      {
        mode,
        at: { lat: from.lat, lon: from.lon },
        minutes,
        avoid: avoidOf(params, mode),
      },
      { signal },
    );
    if (signal.aborted) return {};
    if (!ring) return { refused: translateFeedError(error) || t(error) };
    // The overlay closes itself: no closing point.
    const positions = ring.slice(0, -1).map(([lon, lat]) => ({ lat, lon }));
    const travel = t(TRAVEL_MODES.find(({ value }) => value === mode).label);
    const frame = runFrame('place', {
      resolvedInput: { scope: { kind: 'global', positions } },
    });
    if (frame) flyTo?.(frame);
    return {
      summary: formatAreaText(ringAreaM2(positions)),
      artifacts: [
        {
          kind: 'outline',
          positions,
          dashed: true,
          label: withinTitle({ place: from.label, minutes, travel }),
        },
      ],
    };
  }

  // The run takes the map before `start` runs (runs.js), from a run that
  // may have a route drawn: a refusal or an error leaves the layer off,
  // never a route that no run holds.
  async function start(context) {
    try {
      const outcome = await (areas && context.params.find === 'area'
        ? area(context)
        : route(context));
      if (outcome.refused) await turnOff();
      return outcome;
    } catch (error) {
      if (!context.signal.aborted) await turnOff();
      throw error;
    }
  }

  const def = {
    workflowId: DIRECTIONS_WORKFLOW,
    title: msg('Directions'),
    summary: areas
      ? msg(
          'A street route from one place to another, with its turns, distance and time, or the area you can reach from one place within a time.',
        )
      : msg(
          'A street route from one place to another, with its turns, distance and time.',
        ),
    icon: 'directions',
    group: 'monitor',
    section: 'map',
    frame: 'place',
    runWhenSet: true,
    appliesTo: { scopes: ['global'] },
    controls: [
      ...(areas
        ? [
            {
              param: 'find',
              kind: 'segmented',
              label: msg('Show'),
              options: [
                { value: 'route', label: msg('Route') },
                { value: 'area', label: msg('Area within') },
              ],
              default: 'route',
            },
          ]
        : []),
      // A route's ends, not a date range's: Setup translates them as
      // t('From', { context: 'route' }), the catalog's `route|From`.
      {
        param: 'from',
        kind: 'place',
        // i18n-ignore: translated with its labelContext
        label: 'From',
        labelContext: 'route',
        pickOnOpen: true,
      },
      {
        param: 'to',
        kind: 'place',
        // i18n-ignore: translated with its labelContext
        label: 'To',
        labelContext: 'route',
        ...(areas ? { when: { param: 'find', value: 'route' } } : {}),
      },
      ...(areas
        ? [
            {
              param: 'minutes',
              kind: 'slider',
              label: msg('Within'),
              head: true,
              options: WITHIN_TIMES,
              default: WITHIN_DEFAULT,
              when: { param: 'find', value: 'area' },
            },
          ]
        : []),
      {
        param: 'mode',
        kind: 'select',
        label: msg('Travel'),
        head: true,
        options: TRAVEL_MODES,
        default: 'car',
      },
      // A drive only, as the agreed Setup shows them: three ticks under one
      // heading, none ticked to begin with.
      ...[
        ['avoid_motorways', msg('Motorways (interstates)')],
        ['avoid_tolls', msg('Toll roads')],
        ['avoid_ferries', msg('Ferries')],
      ].map(([param, label], index) => ({
        param,
        kind: 'toggle',
        label,
        default: false,
        when: { param: 'mode', value: 'car' },
        ...(index === 0 ? { heading: msg('Avoid (Drive)') } : {}),
      })),
    ],
    live: {
      start,
      stop: () => turnOff(),
      keep: () => keepRouteView(layer.getSnapshot()) ?? lastRoute,
      artifacts: routeArtifacts,
      panel: DirectionsRunPanel,
    },
  };
  const unregister = registry.register(def);
  presentation?.setRowHidden?.(DIRECTIONS_LAYER, true);

  // The layer switched off elsewhere (voice, a share link) lets the run go.
  // Switched on with no run to hold it (voice, a saved state, a run removed
  // while it came on), it goes off again: its row is hidden, so nothing could
  // set A and B or switch it off. A person who asked for it gets Setup.
  const offManager = dataManager.subscribe?.((change) => {
    if (
      change?.type !== 'visibility' ||
      change.layerId !== DIRECTIONS_LAYER ||
      ownOff
    )
      return;
    const holder = runs.liveRun(DIRECTIONS_WORKFLOW);
    if (change.enabled === false) runs.release(DIRECTIONS_WORKFLOW);
    else if (change.enabled && (!holder || isArea(holder))) {
      void turnOff().catch(() => {});
      if (change.origin === 'voice') openSetup?.();
    }
  });

  const present = () => publish(directionsRunView(layer.getSnapshot()));
  const onLayer = () => {
    lastRoute = keepRouteView(layer.getSnapshot()) ?? lastRoute;
    // A route changed after the run succeeded: a keep hook hears of it.
    const holder = runs.liveRun(DIRECTIONS_WORKFLOW);
    if (holder) runs.readoutChanged?.(holder.runId);
    present();
  };
  const stopLayer = layer.subscribe(onLayer);
  const stopLocale = onLocaleChange(present);
  // The panel's turns and FLY come back as the layer's params.
  const disconnect = connect({
    setDirectionsParams: (params) => layer.setParams(params),
    // As a shape of the person's own: every workflow can then run on it.
    addDirectionsArea: async (runId) => {
      const drawn = runs.get(runId)?.mapArtifacts?.[0];
      if (!drawn || !annotations) return false;
      const result = await annotations.annotate(
        [
          {
            type: 'area',
            manual: true,
            ring: drawn.positions.map(({ lat, lon }) => [lon, lat]),
            label: drawn.label,
            approximate: true,
            color: 'cyan',
          },
        ],
        { persist: true, flyTo: false },
      );
      return Boolean(result?.results?.[0]?.ok);
    },
  });
  present();

  return {
    destroy() {
      offManager?.();
      stopLayer();
      stopLocale();
      disconnect();
      publish(undefined);
      unregister?.();
      presentation?.setRowHidden?.(DIRECTIONS_LAYER, false);
    },
  };
}
