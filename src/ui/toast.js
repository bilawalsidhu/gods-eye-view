import { useStatusStore } from './stores/status.js';
import { applicationPinia } from './vueRuntime.js';

// Counts every show on the page, so a repeated message is announced again.
let shown = 0;

/**
 * One owner's use of the page toast, which the scene chrome renders from the
 * status store. Each owner keeps its own timer, so a later plain toast from
 * another owner is hidden when this one's time is up, as the shared element
 * was. An action toast (such as Smart Layers' Undo) is guarded against stale
 * timers from other owners, though a newer `show()` from any owner still
 * replaces it.
 *
 * @param {object} options
 * @param {number} options.durationMs How long a toast stays up.
 * @param {object} [options.store] The status store.
 */
export function createToast({
  durationMs,
  store = useStatusStore(applicationPinia()),
}) {
  let timer = null;
  let ownShown = 0;
  let ownHasAction = false;
  let held = false;
  let expiresAt = 0;
  let remainingMs = durationMs;
  let activeOnHide = null;

  // The text stays while the toast fades out.
  const hide = () => {
    clearTimeout(timer);
    timer = null;
    held = false;
    if (
      (store.toast?.action || ownHasAction) &&
      store.toast?.shown !== ownShown
    ) {
      activeOnHide = null;
      return;
    }
    if (store.toast?.visible) {
      const wasOurs = store.toast.shown === ownShown;
      const notifyHide = wasOurs ? activeOnHide : null;
      if (wasOurs) activeOnHide = null;
      store.publishToast({ ...store.toast, visible: false });
      notifyHide?.();
    }
  };

  const hold = () => {
    if (held || !timer) return;
    if (!store.toast?.visible || store.toast.shown !== ownShown) return;
    held = true;
    remainingMs = Math.max(0, expiresAt - Date.now());
    clearTimeout(timer);
    timer = null;
  };

  const release = () => {
    if (!held) return;
    held = false;
    if (!store.toast?.visible || store.toast.shown !== ownShown) return;
    const waitMs = Math.max(2000, remainingMs);
    expiresAt = Date.now() + waitMs;
    clearTimeout(timer);
    timer = setTimeout(hide, waitMs);
  };

  return {
    /**
     * @param {string} message
     * @param {object} [options]
     * @param {{ label: string, run: () => void }|null} [options.action=null]
     * @param {number} [options.durationMs]
     * @param {(() => void)|null} [options.onHide=null]
     * @returns {number} Monotonic `shown` sequence id.
     */
    show(
      message,
      { action = null, durationMs: forMs = durationMs, onHide = null } = {},
    ) {
      const preserveHold =
        held && Boolean(store.toast?.visible && store.toast.shown === ownShown);
      ownShown = ++shown;
      ownHasAction = Boolean(action);
      held = preserveHold;
      remainingMs = forMs;
      expiresAt = Date.now() + forMs;
      activeOnHide = typeof onHide === 'function' ? onHide : null;
      store.publishToast({
        text: message,
        visible: true,
        shown: ownShown,
        action: action ? { label: action.label, run: action.run } : null,
        hold,
        release,
      });
      clearTimeout(timer);
      timer = held ? null : setTimeout(hide, forMs);
      return ownShown;
    },
    /** Pause the dismissal timer while the pointer or focus is inside. */
    hold,
    /** Resume the dismissal timer with at least 2 s remaining. */
    release,
    /** Hide the toast now and drop the timer. */
    hide,
    /** Drop the timer, leaving the toast as it is. */
    cancel() {
      clearTimeout(timer);
      timer = null;
      held = false;
      activeOnHide = null;
    },
  };
}
