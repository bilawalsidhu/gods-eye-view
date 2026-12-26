/**
 * The time a weather frame is given to load. A hidden page draws nothing, so
 * a frame can never be accepted there: the limit stops while the page is
 * hidden and starts afresh, with a redraw asked for (`onResume`), when it
 * shows again. It also starts afresh when it ends with `stillLoading()` true.
 *
 * Returns `stop`, which clears the timer and the listener.
 * @param {{ timeoutMs: number, onTimeout: () => void, onResume?: () => void,
 *   stillLoading?: () => boolean, documentRef?: Document }} options
 * @returns {() => void}
 */
export function startFrameDeadline({
  timeoutMs,
  onTimeout,
  onResume = () => {},
  stillLoading = () => false,
  documentRef = globalThis.document,
}) {
  let timer = null;
  const stop = () => {
    clearTimeout(timer);
    documentRef?.removeEventListener?.('visibilitychange', onVisibility);
  };
  const arm = () => {
    clearTimeout(timer);
    timer = documentRef?.hidden
      ? null
      : setTimeout(() => {
          if (stillLoading()) return arm();
          stop();
          onTimeout();
        }, timeoutMs);
  };
  function onVisibility() {
    arm();
    if (!documentRef.hidden) onResume();
  }
  documentRef?.addEventListener?.('visibilitychange', onVisibility);
  arm();
  return stop;
}
