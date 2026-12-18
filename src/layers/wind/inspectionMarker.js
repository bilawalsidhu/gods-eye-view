import { useWindInspectionStore } from '../../ui/stores/windInspection.js';
import { applicationPinia } from '../../ui/vueRuntime.js';
import { canvasOf, findFrame, findQuery } from '../../render/rendererOf.js';
import { createLayoutWatch } from '../../ui/layoutWatch.js';

/**
 * One passive marker for the captured location; it never samples on camera
 * movement. Where the point falls, as the renderer's query port projects
 * it, is presented to the wind inspection store after every rendered frame,
 * and the scene chrome renders the marker in `container`. A point beyond
 * the ellipsoid's horizon or off the canvas hides the marker.
 *
 * The canvas's size and its place in `container` are read once and kept
 * until something can have changed them (see src/ui/layoutWatch.js): a size,
 * attribute or child change on the canvas, the container or an ancestor, a
 * viewport resize, a scroll, or a new drawing-buffer size. While a transition
 * or animation moves them they are read on every frame, as before.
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
      const box = layoutBox(canvas, container);
      removeLayout = box.disconnect;
      const render = () => {
        if (!shown()) return;
        const point = query.project(position);
        const visible =
          point &&
          point.x >= 0 &&
          point.y >= 0 &&
          point.x <= box.width() &&
          point.y <= box.height() &&
          !query.isOccluded(position);
        if (!visible) {
          // A hidden marker keeps its last place, as the element did.
          if (marker.visible) present({ visible: false });
          return;
        }
        const rects = box.rects();
        const left = point.x + rects.canvas.left - rects.container.left;
        const top = point.y + rects.canvas.top - rects.container.top;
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

/**
 * The canvas's CSS size and the canvas and container rects, kept between
 * frames while nothing can have changed them. A canvas the page cannot
 * observe (no DOM element, no observers) is read on every call.
 */
function layoutBox(canvas, container) {
  const win = container.ownerDocument?.defaultView;
  const observable =
    typeof canvas?.nodeType === 'number' && canvas.nodeType === 1 && win;
  let size = null;
  let rects = null;
  const forget = () => {
    size = null;
    rects = null;
  };
  const layout = observable ? createLayoutWatch(win, forget) : null;
  const cacheable = Boolean(layout?.cacheable);
  if (cacheable) {
    layout.watch(canvas);
    // A container the canvas is not inside moves on its own.
    if (!container.contains(canvas)) layout.watch(container);
  }
  // The drawing buffer follows the canvas's CSS size: the renderer resizes
  // it at the start of a frame, before this frame's postRender.
  let bufferWidth = canvas.width;
  let bufferHeight = canvas.height;
  const kept = () => {
    if (!cacheable) return false;
    if (canvas.width !== bufferWidth || canvas.height !== bufferHeight) {
      bufferWidth = canvas.width;
      bufferHeight = canvas.height;
      forget();
      return false;
    }
    return !layout.moving(canvas) && !layout.moving(container);
  };
  const readSize = () => {
    if (size && kept()) return size;
    const next = { width: canvas.clientWidth, height: canvas.clientHeight };
    size = cacheable ? next : null;
    return next;
  };
  return {
    width: () => readSize().width,
    height: () => readSize().height,
    rects() {
      if (rects && kept()) return rects;
      const next = {
        canvas: canvas.getBoundingClientRect(),
        container: container.getBoundingClientRect(),
      };
      rects = cacheable ? next : null;
      return next;
    },
    disconnect: () => layout?.disconnect(),
  };
}
