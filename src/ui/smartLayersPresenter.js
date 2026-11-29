import { watch } from 'vue';
import { getLocale, msg, t } from '../i18n/index.js';
import { panelLayerName } from './layerNames.js';
import { useSmartLayersStore } from './stores/smartLayers.js';
import { useStatusStore } from './stores/status.js';
import { createToast } from './toast.js';
import { applicationPinia } from './vueRuntime.js';

const SMART_TOAST_DURATION_MS = 7_000;
const OTHER_TOAST_WAIT_MS = 2_500;
const MAX_NAMED_LAYERS = 3;

const BAND_LABEL_KEYS = Object.freeze([
  msg('Globe view'),
  msg('Continental view'),
  msg('Country view'),
  msg('Regional view'),
  msg('Metro view'),
  msg('City view'),
  msg('District view'),
]);

const TOAST_LAYER_NAME_KEYS = Object.freeze({
  earthquakes: msg('Earthquakes'),
  'weather-radar': msg('Weather Radar'),
  transit: msg('Live Transit'),
  'air-quality': msg('Air Quality'),
  traffic: msg('Live Traffic'),
});

function toastLayerName(id) {
  return Object.hasOwn(TOAST_LAYER_NAME_KEYS, id)
    ? t(TOAST_LAYER_NAME_KEYS[id])
    : panelLayerName(id);
}

function formatLayerList(layerIds, maxNamed = MAX_NAMED_LAYERS) {
  const names = layerIds.map((id) => toastLayerName(id));
  const head = names.slice(0, maxNamed);
  const extra = names.length - head.length;
  let joined;
  try {
    joined = new Intl.ListFormat(getLocale(), {
      style: 'short',
      type: 'unit',
    }).format(head);
  } catch {
    joined = head.join(', ');
  }
  return extra > 0
    ? t('{layers} +{count}', { layers: joined, count: extra })
    : joined;
}

function leadLabel(lead) {
  if (lead?.kind === 'time') {
    return lead.timeMode === 'replay'
      ? t('Replay', { context: 'smart layers' })
      : t('Live', { context: 'smart layers' });
  }
  const key = BAND_LABEL_KEYS[lead?.band] ?? BAND_LABEL_KEYS[0];
  return t(key);
}

/**
 * Format one settled Smart Layers transition into the localized toast copy.
 * Enforces one shared `MAX_NAMED_LAYERS` budget across enabled and retired lists.
 * @param {{ lead: { kind: string, band?: number, timeMode?: string }, enabled: string[], retired: string[] }} transition
 * @returns {string}
 */
export function formatSmartLayersToast(transition) {
  const view = leadLabel(transition.lead);
  const enabled = transition.enabled || [];
  const retired = transition.retired || [];
  if (enabled.length && retired.length) {
    const retiredMax = Math.min(
      retired.length,
      Math.max(1, MAX_NAMED_LAYERS - Math.min(enabled.length, 2)),
    );
    const enabledMax = Math.max(1, MAX_NAMED_LAYERS - retiredMax);
    return t('{view} · {on} on · {off} off', {
      view,
      on: formatLayerList(enabled, enabledMax),
      off: formatLayerList(retired, retiredMax),
    });
  }
  if (enabled.length) {
    return t('{view} · {layers} on', {
      view,
      layers: formatLayerList(enabled, MAX_NAMED_LAYERS),
    });
  }
  if (retired.length) {
    return t('{view} · {layers} off', {
      view,
      layers: formatLayerList(retired, MAX_NAMED_LAYERS),
    });
  }
  return '';
}

/**
 * Bind a Smart Layers controller to the Pinia store, the Data Layers panel's
 * `AUTO` chips, and the 7 s action toast with Undo.
 *
 * @param {object} options
 * @param {object} options.controller Controller from `createSmartLayersController`.
 * @param {object|null} [options.presentation] `LayerPresentation` owning `LayerPanel`.
 * @param {object} [options.store] Smart Layers Pinia store.
 * @param {object} [options.statusStore] Status Pinia store.
 * @param {Document|null} [options.doc]
 */
export function createSmartLayersPresenter({
  controller,
  presentation = null,
  store = useSmartLayersStore(applicationPinia()),
  statusStore = useStatusStore(applicationPinia()),
  doc = globalThis.document ?? null,
}) {
  const toast = createToast({
    durationMs: SMART_TOAST_DURATION_MS,
    store: statusStore,
  });

  let prevEnabled = null;
  let prevAuto = new Set();
  let ownShown = null;
  let shownTransitionId = null;
  let queuedTransition = null;
  let waitTimer = null;
  let destroyed = false;

  const isToastSuppressed = () => {
    if (controller.getState().paused) return true;
    const classes = doc?.body?.classList;
    if (!classes) return false;
    return (
      classes.contains('ui-clean-view') || classes.contains('recording-mode')
    );
  };

  const clearQueued = ({ dismiss = false } = {}) => {
    if (waitTimer != null) {
      clearTimeout(waitTimer);
      waitTimer = null;
    }
    const dropped = queuedTransition;
    queuedTransition = null;
    if (dismiss && dropped) controller.notifyToastDismissed?.(dropped.id);
  };

  const showTransitionNow = (transition) => {
    if (destroyed || !transition) return;
    if (isToastSuppressed()) {
      clearQueued({ dismiss: true });
      controller.notifyToastDismissed?.(transition.id);
      return;
    }
    const message = formatSmartLayersToast(transition);
    if (!message) return;
    clearQueued();
    shownTransitionId = transition.id;
    ownShown = toast.show(message, {
      action: {
        label: t('Undo', { context: 'smart layers' }),
        run: () => {
          void controller.undo();
        },
      },
      onHide: () => {
        const dismissedId = shownTransitionId;
        shownTransitionId = null;
        ownShown = null;
        if (dismissedId != null) controller.notifyToastDismissed?.(dismissedId);
      },
    });
    controller.notifyToastShown?.(transition.id);
  };

  const presentTransition = (transition) => {
    if (destroyed || !transition) return;
    if (isToastSuppressed()) {
      controller.notifyToastDismissed?.(transition.id);
      return;
    }
    const current = statusStore.toast;
    const otherVisible = Boolean(
      current?.visible && current.shown !== ownShown,
    );
    if (!otherVisible) {
      showTransitionNow(transition);
      return;
    }
    // Same transition merging while still queued: update in place without
    // losing earlier batches or resetting the 2.5 s wait window.
    if (queuedTransition && queuedTransition.id === transition.id) {
      queuedTransition = transition;
      return;
    }
    // Wait for the other owner's toast to hide, up to 2.5 s; drop if it stays.
    clearQueued({ dismiss: true });
    queuedTransition = transition;
    controller.notifyToastQueued?.(transition.id);
    waitTimer = setTimeout(() => {
      waitTimer = null;
      const stale = queuedTransition;
      queuedTransition = null;
      if (stale) controller.notifyToastDismissed?.(stale.id);
    }, OTHER_TOAST_WAIT_MS);
  };

  const hideOwnToast = () => {
    clearQueued({ dismiss: true });
    if (ownShown != null && statusStore.toast?.shown === ownShown) {
      toast.hide();
    } else {
      toast.cancel();
      const dismissedId = shownTransitionId;
      shownTransitionId = null;
      ownShown = null;
      if (dismissedId != null) controller.notifyToastDismissed?.(dismissedId);
    }
  };

  const publishState = (state) => {
    store.publish(state);
    const nextAuto = new Set(state.autoActiveIds || []);
    const panel = presentation?.panel;
    if (panel) {
      if (prevEnabled !== state.enabled) {
        panel.invalidate();
      } else {
        for (const id of nextAuto) {
          if (!prevAuto.has(id)) panel.invalidate(id);
        }
        for (const id of prevAuto) {
          if (!nextAuto.has(id)) panel.invalidate(id);
        }
      }
    }
    prevEnabled = state.enabled;
    prevAuto = nextAuto;
  };

  const storeToken = store.connect({
    setEnabled: (next) => controller.setEnabled(next),
    pin: (layerId) => controller.pin(layerId),
  });
  presentation?.attachSmartLayers?.(controller);
  publishState(controller.getState());

  const stopToastWatch = watch(
    () => statusStore.toast,
    (current) => {
      if (destroyed) return;
      if (
        shownTransitionId != null &&
        (!current?.visible || current.shown !== ownShown)
      ) {
        const dismissedId = shownTransitionId;
        shownTransitionId = null;
        ownShown = null;
        toast.cancel();
        controller.notifyToastDismissed?.(dismissedId);
      }
      if (queuedTransition && !current?.visible) {
        const next = queuedTransition;
        clearQueued();
        if (controller.getLastTransition?.()?.id === next.id) {
          showTransitionNow(next);
        }
      }
    },
  );

  const syncSuppression = () => {
    if (destroyed) return;
    if (isToastSuppressed()) hideOwnToast();
  };

  let bodyObserver = null;
  const Observer =
    doc?.defaultView?.MutationObserver ?? globalThis.MutationObserver;
  if (doc?.body && typeof Observer === 'function') {
    bodyObserver = new Observer(syncSuppression);
    bodyObserver.observe(doc.body, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  const unsubscribe = controller.subscribe((event) => {
    if (destroyed || !event) return;
    if (event.type === 'change') publishState(event.state);
    else if (event.type === 'transition') presentTransition(event.transition);
    else if (event.type === 'hide-toast') hideOwnToast();
  });

  return {
    syncSuppression,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      bodyObserver?.disconnect();
      stopToastWatch();
      unsubscribe();
      hideOwnToast();
      presentation?.attachSmartLayers?.(null);
      store.detach(storeToken);
    },
  };
}
