import { useWindInspectionStore } from '../../ui/stores/windInspection.js';
import { applicationPinia } from '../../ui/vueRuntime.js';
import { canvasOf, findFrame, findQuery } from '../../render/rendererOf.js';

/**
 * One passive marker for the captured location; it never samples on camera
 * movement. Where the point falls, as the renderer's query port projects
 * it, is presented to the wind inspection store after every rendered frame,
 * and the scene chrome renders the marker in `container`. A point beyond
 * the ellipsoid's horizon or off the canvas hides the marker.
 */
export function createWindInspectionMarker({
  container,
  viewer,
  store = useWindInspectionStore(applicationPinia()),
}) {
  const owner = {};
  let removeRender = null;
  let removeLayout = null;
  let marker = null;
  // Only the owner whose marker the store shows may move or remove it.
  const shown = () => marker && store.marker?.owner === owner;
  const present = (patch) => {
    marker = { ...marker, ...patch };
    store.publish(marker);
  };
  const clear = () => {
    removeRender?.();
    removeRender = null;
    removeLayout?.();
    removeLayout = null;
    if (shown()) store.publish(null);
    marker = null;
    if (viewer) findFrame(viewer)?.requestRender('wind inspection marker');
  };
  return {
    show(position) {
      clear();
      const canvas = canvasOf(viewer);
      const query = viewer ? findQuery(viewer) : null;
      const frame = viewer ? findFrame(viewer) : null;
      if (!position || !container?.ownerDocument || !canvas || !query || !frame)
        return;
      present({ owner, container, visible: false, left: 0, top: 0 });
      let rectsDirty = true;
      let offsetLeft = 0;
      let offsetTop = 0;
      let canvasWidth = 0;
      let canvasHeight = 0;
      const markDirty = () => {
        rectsDirty = true;
      };
      const measure = () => {
        const canvasRect = canvas.getBoundingClientRect();
        const containerRect = container.getBoundingClientRect();
        offsetLeft = canvasRect.left - containerRect.left;
        offsetTop = canvasRect.top - containerRect.top;
        canvasWidth = canvas.clientWidth;
        canvasHeight = canvas.clientHeight;
        rectsDirty = false;
      };
      const doc = container.ownerDocument;
      const win = doc?.defaultView ?? globalThis;
      win?.addEventListener?.('resize', markDirty);
      doc?.addEventListener?.('scroll', markDirty, true);
      let resizeObserver = null;
      const ResizeObserverCtor =
        win?.ResizeObserver ?? globalThis.ResizeObserver;
      if (typeof ResizeObserverCtor === 'function') {
        resizeObserver = new ResizeObserverCtor(markDirty);
        try {
          if (typeof canvas.nodeType === 'number')
            resizeObserver.observe(canvas);
          if (typeof container.nodeType === 'number')
            resizeObserver.observe(container);
        } catch {
          /* headless canvas doubles may not be DOM Elements */
        }
      }
      removeLayout = () => {
        win?.removeEventListener?.('resize', markDirty);
        doc?.removeEventListener?.('scroll', markDirty, true);
        resizeObserver?.disconnect?.();
        resizeObserver = null;
      };
      const render = () => {
        if (!shown()) return;
        if (rectsDirty) measure();
        const point = query.project(position);
        const visible =
          point &&
          point.x >= 0 &&
          point.y >= 0 &&
          point.x <= canvasWidth &&
          point.y <= canvasHeight &&
          !query.isOccluded(position);
        if (!visible) {
          // A hidden marker keeps its last place, as the element did.
          if (marker.visible) present({ visible: false });
          return;
        }
        const left = point.x + offsetLeft;
        const top = point.y + offsetTop;
        if (marker.visible && marker.left === left && marker.top === top)
          return;
        present({ visible: true, left, top });
      };
      removeRender = frame.on('postRender', render);
      render();
      frame.requestRender('wind inspection marker');
    },
    clear,
    destroy: clear,
  };
}
