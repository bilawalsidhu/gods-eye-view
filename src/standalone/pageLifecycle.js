/**
 * bfcache-safe production page lifecycle (`pagehide` / `pageshow`) for the
 * standalone entry point (`src/main.js`).
 *
 * - `pagehide` with `event.persisted === true` (entering Safari/browser
 *   bfcache): reversibly suspend rendering without tearing down the
 *   application or losing its WebGL context.
 * - `pageshow` with `event.persisted === true` (restoring from bfcache):
 *   resume rendering cleanly when the document is visible.
 * - `pagehide` with `!event.persisted` (permanent unload): synchronously stop
 *   owned loops/workers and destroy the application/renderer so permanently
 *   retired WebGL contexts are released cleanly (`WEBGL_lose_context`).
 *
 * Uses `pagehide`/`pageshow` exclusively (never `unload` or `beforeunload`)
 * so Safari and Chromium bfcache eligibility is preserved.
 *
 * @param {Promise<object>|object} appOrPromise Application instance or promise resolving to it.
 * @param {{ target?: EventTarget|null, doc?: Document|null }} [options]
 * @returns {{ sync: () => void, isUnloaded: () => boolean, isPaused: () => boolean, dispose: () => void }}
 */
export function installPageLifecycle(
  appOrPromise,
  {
    target = globalThis.window ?? null,
    doc = globalThis.document ?? null,
  } = {},
) {
  let app = null;
  let pausedForBfcache = false;
  let unloaded = false;
  let disposed = false;

  function applyPause(paused) {
    if (!app || unloaded) return;
    const components = app.getComponents?.();
    if (typeof components?.tools?.setPageSuspended === 'function') {
      components.tools.setPageSuspended(paused);
      return;
    }
    const frame = components?.scene?.renderer?.frame;
    if (!frame) return;
    if (paused) {
      frame.suspend?.(true);
    } else if (!doc?.hidden) {
      frame.suspend?.(false);
      frame.requestRender?.('bfcache-restore');
    }
  }

  function destroyNow() {
    if (!app) return;
    if (typeof app.destroySync === 'function') {
      app.destroySync();
    } else if (typeof app.destroy === 'function') {
      Promise.resolve(app.destroy()).catch(() => {});
    }
  }

  function removeListeners() {
    target?.removeEventListener?.('pagehide', onPageHide);
    target?.removeEventListener?.('pageshow', onPageShow);
  }

  function onPageHide(event) {
    if (unloaded || disposed) return;
    if (event?.persisted === true) {
      pausedForBfcache = true;
      applyPause(true);
      return;
    }
    unloaded = true;
    pausedForBfcache = false;
    removeListeners();
    destroyNow();
  }

  function onPageShow(event) {
    if (unloaded || disposed) return;
    if (event?.persisted === true && pausedForBfcache) {
      pausedForBfcache = false;
      applyPause(false);
    }
  }

  target?.addEventListener?.('pagehide', onPageHide);
  target?.addEventListener?.('pageshow', onPageShow);

  if (appOrPromise && typeof appOrPromise.then === 'function') {
    appOrPromise.then(
      (resolved) => {
        app = resolved;
        if (unloaded) destroyNow();
        else if (pausedForBfcache) applyPause(true);
      },
      () => {},
    );
  } else if (appOrPromise) {
    app = appOrPromise;
  }

  return {
    /** Re-apply current bfcache pause state after `app.start()` populates components. */
    sync() {
      if (unloaded) destroyNow();
      else if (pausedForBfcache) applyPause(true);
    },
    isUnloaded: () => unloaded,
    isPaused: () => pausedForBfcache,
    dispose() {
      if (disposed) return;
      disposed = true;
      removeListeners();
    },
  };
}
