import { isSpotlightActive, subscribeSpotlight } from '../data/spotlight.js';
import { useContextStore } from '../ui/stores/context.js';
import { useFirstRunStore } from '../ui/stores/firstRun.js';
import { applicationPinia } from '../ui/vueRuntime.js';

/**
 * Evaluate whether Core's runtime overlays/modes currently pause Smart Layers.
 *
 * Note: `WelcomeView` holds `launcher-shown` on `<html>` even while
 * `#first-run-launcher` is rendered with `hidden` (for example in Hosted,
 * which runs its own tour instead of Core's launcher). Therefore pause checks
 * whether `#first-run-launcher` is actually shown (`!launcher.hidden`), never
 * `documentElement.classList.contains('launcher-shown')` alone.
 */
export function isCoreSmartLayersPaused({
  doc = globalThis.document ?? null,
  styleManager = null,
  sceneDirector = null,
  openingPlaying = () => false,
  isEmbeddedInline = () => false,
  initialSharePending = () => false,
} = {}) {
  if (isSpotlightActive()) return true;
  if (openingPlaying?.()) return true;
  if (!doc) return false;
  const loadingEl = doc.getElementById?.('loading-screen');
  if (loadingEl && !loadingEl.classList.contains('hidden')) return true;
  if (initialSharePending?.()) return true;
  if (styleManager?._shareRestoration?._navigatedShareRestoreActive)
    return true;
  const bodyClasses = doc.body?.classList;
  if (
    sceneDirector?.running ||
    sceneDirector?.busy ||
    bodyClasses?.contains('scene-playback-mode')
  ) {
    return true;
  }
  if (
    styleManager?.cockpitView?.active ||
    bodyClasses?.contains('cockpit-mode') ||
    // The AR view stands at street height but looks at the sky.
    bodyClasses?.contains('ar-mode')
  ) {
    return true;
  }
  if (styleManager?._contextMode || styleManager?._contextModeChanging) {
    return true;
  }
  const launcher = doc.getElementById?.('first-run-launcher');
  if (
    (launcher && !launcher.hidden) ||
    bodyClasses?.contains('launcher-shown')
  ) {
    return true;
  }
  if (doc.hidden && !isEmbeddedInline?.()) return true;
  return false;
}

/**
 * Observe every DOM/store/visibility edge that can change
 * `isCoreSmartLayersPaused`, invoking `onChange` whenever one fires.
 *
 * @returns {() => void} Teardown disconnecting all observers and subscriptions.
 */
export function observeCoreSmartLayersPause({
  doc = globalThis.document ?? null,
  pinia = applicationPinia(),
  subscribeOpeningState = null,
  onChange,
} = {}) {
  const cleanups = [];
  const fire = () => onChange?.();

  if (doc?.addEventListener) {
    doc.addEventListener('visibilitychange', fire);
    cleanups.push(() => doc.removeEventListener('visibilitychange', fire));
  }

  if (typeof subscribeOpeningState === 'function') {
    const stop = subscribeOpeningState(fire);
    if (typeof stop === 'function') cleanups.push(stop);
  }
  cleanups.push(subscribeSpotlight(fire));

  if (pinia) {
    cleanups.push(useContextStore(pinia).$subscribe(fire));
    cleanups.push(useFirstRunStore(pinia).$subscribe(fire));
  }

  const Observer =
    doc?.defaultView?.MutationObserver ?? globalThis.MutationObserver;
  if (doc && typeof Observer === 'function') {
    const observe = (node, options) => {
      if (!node) return;
      const obs = new Observer(fire);
      obs.observe(node, options);
      cleanups.push(() => obs.disconnect());
    };
    observe(doc.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    observe(doc.body, {
      attributes: true,
      attributeFilter: ['class'],
    });
    const loadingEl = doc.getElementById?.('loading-screen');
    observe(loadingEl, {
      attributes: true,
      attributeFilter: ['class', 'hidden'],
    });
    const launcherEl = doc.getElementById?.('first-run-launcher');
    if (launcherEl) {
      observe(launcherEl, {
        attributes: true,
        attributeFilter: ['class', 'hidden'],
      });
      if (launcherEl.parentNode) {
        observe(launcherEl.parentNode, { childList: true });
      }
    }
  }

  return () => {
    for (const stop of cleanups.splice(0)) {
      try {
        stop();
      } catch {
        // ignore
      }
    }
  };
}
