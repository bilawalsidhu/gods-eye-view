import { mapStackChipModels } from '../mapStackChips.js';
import { onLocaleChange, t } from '../i18n/index.js';

/**
 * Own Map Source presentation and selection without constructing map providers.
 * The supplied controller remains authoritative for availability and active state.
 * The chip row and the status badge are presented as a plain view and handed to
 * `publish`; Core's dock renders them and calls `select()` for a chip.
 */
export function createMapSourceControls({
  controller,
  subscribe,
  publish = () => {},
  claimSelection = () => {},
  onStateChanged = () => {},
  onError = () => {},
}) {
  let destroyed = false;
  let generation = 0;
  let inQuietSelect = false;
  let onQuietEvent = null;
  const quietSwitchGens = new Set();
  let quietUntracked = 0;
  // Availability tracks the ion token, so the stacks are read on refresh only.
  let stacks = [];
  function present(state) {
    const stack = state.activeStack;
    return {
      chips: mapStackChipModels(stacks, state.activeId).map((model) => ({
        ...model,
        ariaLabel: model.available
          ? null
          : t('{label} unavailable: {hint}', {
              label: model.label,
              hint: model.unavailableHint,
            }),
      })),
      status: {
        text:
          state.status === 'switching'
            ? '...'
            : stack?.shortLabel || stack?.label || t('MAP'),
        warn: !!state.lastError,
      },
    };
  }
  function render(state) {
    if (destroyed || !state) return;
    publish(present(state));
  }
  async function select(stackId, { syncShare = true } = {}) {
    if (destroyed) return null;
    const current = ++generation;
    if (syncShare) claimSelection();
    const before = controller.getActiveId();
    render(controller.getState('switching'));
    let state;
    const hasGen = typeof controller.getSwitchGeneration === 'function';
    const beforeGen = hasGen ? controller.getSwitchGeneration() : null;
    let quietGen = null;
    let captureQuietGen = null;
    if (!syncShare) {
      if (!hasGen) quietUntracked++;
      captureQuietGen = () => {
        if (!hasGen || quietGen !== null) return;
        const nextGen = controller.getSwitchGeneration();
        if (nextGen !== beforeGen) {
          quietGen = nextGen;
          quietSwitchGens.add(quietGen);
          inQuietSelect = false;
          if (onQuietEvent === captureQuietGen) onQuietEvent = null;
        }
      };
    }
    const startQuietStack = () => {
      inQuietSelect = true;
      onQuietEvent = captureQuietGen;
      try {
        const result = controller.setStack(stackId);
        captureQuietGen?.();
        return result;
      } finally {
        inQuietSelect = false;
        if (onQuietEvent === captureQuietGen) onQuietEvent = null;
      }
    };
    try {
      state = syncShare
        ? await controller.setStack(stackId)
        : await startQuietStack();
    } catch (error) {
      if (!destroyed && current === generation) {
        render(controller.getState());
        onError(error?.message || String(error));
      }
      throw error;
    } finally {
      inQuietSelect = false;
      if (onQuietEvent === captureQuietGen) onQuietEvent = null;
      captureQuietGen = null;
      if (!syncShare) {
        if (quietGen !== null) quietSwitchGens.delete(quietGen);
        else if (!hasGen) quietUntracked = Math.max(0, quietUntracked - 1);
      }
    }
    if (destroyed || current !== generation) return state;
    render(controller.getState());
    if (state?.activeId === before && stackId !== before && state?.lastError)
      onError(state.lastError);
    if (syncShare) onStateChanged();
    return state;
  }
  function refresh() {
    if (destroyed) return;
    stacks = controller.getStacks();
    render(controller.getState());
  }
  const unsubscribe = subscribe(() => {
    if (destroyed) return;
    const state = controller.getState();
    render(state);
    if (inQuietSelect) onQuietEvent?.();
    const quiet =
      inQuietSelect ||
      (typeof controller.getSwitchGeneration === 'function'
        ? quietSwitchGens.has(controller.getSwitchGeneration())
        : quietUntracked > 0);
    if (!quiet) onStateChanged();
  });
  // The chips' names and hints are translated; read them again in a new
  // locale.
  const offLocale = onLocaleChange(refresh);
  refresh();
  return {
    render,
    select,
    refresh,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      generation++;
      unsubscribe?.();
      offLocale();
    },
  };
}
