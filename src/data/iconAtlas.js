/**
 * @module iconAtlas
 * @description The images icon sets draw, packed into one canvas. A layer asks for a
 * slot by image URL and raster size and gets a number at once; the image loads and is
 * packed later, and until then its slot is empty and rows using it draw nothing (as a
 * Cesium billboard waits for its image). A GPU icon row that already draws a packed
 * image keeps it until the one it was given next is packed (`gpuIcons`), so a marker
 * changing image never blanks while the new one decodes.
 *
 * The renderer uploads {@link iconAtlas}.canvas whenever `version` changes and reads
 * each slot's texture rectangle from `rects`.
 */

/**
 * Drawn width in device pixels (the drawing buffer's) past which an icon
 * row with no switch of its own draws its near image: the aircraft layers'
 * switch.
 */
export const NEAR_IMAGE_DEVICE_PX = 76;

/**
 * `NEAR_IMAGE_DEVICE_PX` in CSS pixels, for an icon item's
 * `imageLod.switchPx`, which the draw contract measures in CSS pixels: the
 * device switch divided by the drawing buffer's pixels per CSS pixel. That
 * is the scene's pixel ratio, which the quality port's frame signals report
 * as `pixelRatio`: on the default renderer its `pixelRatio` setting, or 1
 * while that is 0 (browser recommended). `devicePixelRatio` does not enter
 * it. A layer drawing through the port passes the ratio its frames report
 * and rewrites its rows' switch when that changes.
 * @param {number} [pixelRatio] Drawing-buffer pixels per CSS pixel (1).
 */
export function nearImageSwitchPx(pixelRatio = 1) {
  const ratio = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1;
  return NEAR_IMAGE_DEVICE_PX / ratio;
}

/**
 * Slots the atlas holds. A renderer addresses each through one vec4
 * uniform, as many as its context has room for (`addressableIconSlots`):
 * every WebGL 2 context has room for all of them.
 */
export const MAX_ICON_SLOTS = 176;
/** Slots the renderer addresses, however few uniforms its context has. */
export const MIN_ICON_SLOTS = 64;
/**
 * Vertex uniform vectors the icon shader keeps for everything else: its own
 * and the renderer's (about 56, the two view sheets' layouts among them), with
 * room for drivers that keep constants in uniforms.
 */
const OTHER_VERTEX_UNIFORMS = 80;

/**
 * How many slots a context with `maxVertexUniformVectors` addresses: all of
 * them on WebGL 2 (at least 256 vectors), at least `MIN_ICON_SLOTS`.
 * @param {number} maxVertexUniformVectors
 */
export function addressableIconSlots(maxVertexUniformVectors) {
  const room = Math.floor(maxVertexUniformVectors) - OTHER_VERTEX_UNIFORMS;
  return Math.max(
    MIN_ICON_SLOTS,
    Math.min(MAX_ICON_SLOTS, Number.isFinite(room) ? room : 0),
  );
}

const PADDING_PX = 2;
const START_SIZE_PX = 1024;
const MAX_SIZE_PX = 4096;

/**
 * Create an icon atlas instance. Exported for isolated unit tests alongside
 * the shared {@link iconAtlas} singleton.
 */
export function createAtlas() {
  // By URL, then by size: a URL is hashed once as it is, where a key built
  // from it would be a new string to hash on every look-up (an SVG data URL
  // runs to kilobytes, and a fleet's write looks up two a row).
  const slotsOfUrl = new Map();
  const entries = [];
  const listeners = new Set();
  // Incremental shelf cursor and deferred canvas draw queue: burst inserts
  // update rects/readiness synchronously in O(1) each, coalesce into a single
  // version bump, and flush canvas blits once when the renderer reads the
  // canvas (incrementally when appending to an unchanged canvas size).
  const dirtyEntries = [];
  let backingCanvas = null;
  let backingSize = 0;
  let packedSize = 0;
  let cursorX = 0;
  let cursorY = 0;
  let shelfH = 0;
  let needsFullRepack = false;
  let canvasReleased = false;
  let dirty = false;

  const hasCanvasApi = () =>
    typeof document !== 'undefined' || typeof OffscreenCanvas !== 'undefined';

  function writeRect(entry, size) {
    const o = entry.slot * 4;
    atlas.rects[o] = entry.x / size;
    atlas.rects[o + 1] = entry.y / size;
    atlas.rects[o + 2] = (entry.x + entry.sizePx) / size;
    atlas.rects[o + 3] = (entry.y + entry.sizePx) / size;
  }

  function markDirty() {
    if (!dirty) {
      dirty = true;
      atlas.version++;
    }
  }

  function notifyListeners() {
    for (const listener of listeners) listener();
  }

  function flushCanvas() {
    if (!hasCanvasApi() || packedSize === 0) return null;
    if (!backingCanvas || backingSize !== packedSize) {
      if (backingCanvas) {
        backingCanvas.width = 0;
        backingCanvas.height = 0;
      }
      backingCanvas =
        typeof document !== 'undefined'
          ? Object.assign(document.createElement('canvas'), {
              width: packedSize,
              height: packedSize,
            })
          : new OffscreenCanvas(packedSize, packedSize);
      backingSize = packedSize;
      needsFullRepack = true;
    }
    if (needsFullRepack) {
      const g = backingCanvas.getContext('2d');
      g.clearRect(0, 0, packedSize, packedSize);
      for (const entry of entries) {
        if (!entry.image) continue;
        g.drawImage(entry.image, entry.x, entry.y, entry.sizePx, entry.sizePx);
      }
      needsFullRepack = false;
      dirtyEntries.length = 0;
      dirty = false;
    } else if (dirtyEntries.length > 0) {
      const g = backingCanvas.getContext('2d');
      for (const entry of dirtyEntries) {
        if (!entry.image) continue;
        g.drawImage(entry.image, entry.x, entry.y, entry.sizePx, entry.sizePx);
      }
      dirtyEntries.length = 0;
      dirty = false;
    } else {
      dirty = false;
    }
    return backingCanvas;
  }

  const atlas = {
    /** Bumped once per dirty batch before the canvas is read or rebuilt. */
    version: 0,
    get canvas() {
      if (canvasReleased || packedSize === 0 || !hasCanvasApi()) return null;
      return flushCanvas();
    },
    get width() {
      return canvasReleased ? 0 : packedSize;
    },
    get height() {
      return canvasReleased ? 0 : packedSize;
    },
    /** Per slot `[u0, v0, u1, v1]`, zero until the image is packed. */
    rects: new Float32Array(MAX_ICON_SLOTS * 4),
    get size() {
      return entries.length;
    },

    /**
     * The slot for `url` rasterised at `sizePx` square. Given a `source` (a
     * canvas, or anything else `drawImage` takes), `url` is only its key:
     * the source is packed at once, as it is now, and never loaded.
     * @param {string} url
     * @param {number} sizePx
     * @param {CanvasImageSource} [source]
     * @returns {number}
     */
    slot(url, sizePx, source) {
      let bySize = slotsOfUrl.get(url);
      const known = bySize?.get(sizePx);
      if (known !== undefined) return known;
      if (entries.length >= MAX_ICON_SLOTS)
        throw new RangeError(
          `The icon atlas holds at most ${MAX_ICON_SLOTS} images`,
        );
      const slot = entries.length;
      const entry = { slot, url, sizePx, image: null, x: 0, y: 0 };
      entries.push(entry);
      if (!bySize) slotsOfUrl.set(url, (bySize = new Map()));
      bySize.set(sizePx, slot);
      if (source) placeLoaded(entry, source);
      else load(entry);
      return slot;
    },

    /** Whether `url` at `sizePx` already has a slot. */
    has(url, sizePx) {
      return slotsOfUrl.get(url)?.has(sizePx) === true;
    },

    /** Whether a slot's image is packed and drawable. */
    ready(slot) {
      return atlas.rects[slot * 4 + 2] > 0;
    },

    /** Whether a slot's image failed to load, or had no room to pack. */
    failed(slot) {
      return entries[slot]?.failed === true;
    },

    /**
     * Release the CPU backing canvas when no GPU icon primitive is active,
     * keeping all slot assignments, rects and cached images intact so static
     * glyphs never thrash and can be repacked immediately via `ensureCanvas()`.
     */
    releaseCanvas() {
      if (backingCanvas) {
        backingCanvas.width = 0;
        backingCanvas.height = 0;
        backingCanvas = null;
        backingSize = 0;
      }
      canvasReleased = true;
      needsFullRepack = true;
      dirtyEntries.length = 0;
      dirty = false;
    },

    /**
     * Return the backing canvas, flushing pending blits or repacking cached
     * loaded images into a fresh canvas if `releaseCanvas()` previously freed
     * it. Returns `null` when no images are loaded or no canvas API is
     * available.
     */
    ensureCanvas() {
      if (!hasCanvasApi()) return null;
      if (!entries.some((entry) => entry.image)) return null;
      if (packedSize === 0) {
        if (!layoutAll()) return null;
        markDirty();
      }
      if (canvasReleased) {
        canvasReleased = false;
        needsFullRepack = true;
        markDirty();
      }
      return flushCanvas();
    },

    /**
     * Call `listener` after every repack, so the renderer, drawing on demand,
     * can ask for the frame that shows a newly loaded image.
     * @param {() => void} listener
     * @returns {() => void} Stops listening.
     */
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  /** Append one entry onto the current shelf if it fits within `packedSize`. */
  function tryAppend(entry) {
    const cell = entry.sizePx + PADDING_PX * 2;
    if (packedSize === 0) {
      if (cell > START_SIZE_PX) return false;
      packedSize = START_SIZE_PX;
      cursorX = 0;
      cursorY = 0;
      shelfH = 0;
      needsFullRepack = true;
    }
    let x = cursorX;
    let y = cursorY;
    let shelf = shelfH;
    if (x + cell > packedSize) {
      x = 0;
      y += shelf;
      shelf = 0;
    }
    if (x + cell > packedSize || y + cell > packedSize) return false;
    entry.x = x + PADDING_PX;
    entry.y = y + PADDING_PX;
    cursorX = x + cell;
    cursorY = y;
    shelfH = Math.max(shelf, cell);
    writeRect(entry, packedSize);
    if (!needsFullRepack) dirtyEntries.push(entry);
    return true;
  }

  /**
   * Non-mutating full shelf layout (largest first), growing up to `MAX_SIZE_PX`
   * if needed. Leaves existing layout, rects and canvas untouched on failure.
   */
  function layoutAll() {
    const loaded = entries.filter((entry) => entry.image);
    loaded.sort((a, b) => b.sizePx - a.sizePx);
    const xs = new Array(loaded.length);
    const ys = new Array(loaded.length);
    let size = Math.max(packedSize, START_SIZE_PX);
    let tail = null;
    while (!(tail = placeAll(loaded, size, xs, ys))) {
      size *= 2;
      if (size > MAX_SIZE_PX) return false;
    }
    for (let i = 0; i < loaded.length; i++) {
      loaded[i].x = xs[i];
      loaded[i].y = ys[i];
    }
    packedSize = size;
    cursorX = tail.x;
    cursorY = tail.y;
    shelfH = tail.shelf;
    atlas.rects.fill(0);
    for (const entry of loaded) writeRect(entry, size);
    if (backingCanvas && backingSize !== size) {
      backingCanvas.width = 0;
      backingCanvas.height = 0;
      backingCanvas = null;
      backingSize = 0;
    }
    needsFullRepack = true;
    dirtyEntries.length = 0;
    return true;
  }

  /** Pack an entry's loaded image, or leave its slot empty when it does not fit. */
  function placeLoaded(entry, image) {
    entry.image = image;
    // Node: nothing to pack into.
    if (!hasCanvasApi()) return;
    if (tryAppend(entry) || layoutAll()) {
      canvasReleased = false;
      markDirty();
      notifyListeners();
      return;
    }
    entry.image = null; // does not fit: leave its slot empty, keep the rest
    entry.failed = true;
    console.warn(
      `[iconAtlas] No room for ${entry.sizePx} px icon; slot stays empty`,
    );
    notifyListeners();
  }

  function load(entry) {
    if (typeof Image === 'undefined') return; // Node: slots only
    const image = new Image(entry.sizePx, entry.sizePx);
    image.decoding = 'async';
    // A cross-origin image would taint the canvas and every texture upload.
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      image.onload = null;
      image.onerror = null;
      placeLoaded(entry, image);
    };
    image.onerror = () => {
      image.onload = null;
      image.onerror = null;
      entry.failed = true;
      console.warn(
        `[iconAtlas] Icon failed to load: ${entry.url.slice(0, 80)}`,
      );
      notifyListeners();
    };
    image.src = entry.url;
  }

  function placeAll(loaded, size, xs, ys) {
    let x = 0;
    let y = 0;
    let shelf = 0;
    for (let i = 0; i < loaded.length; i++) {
      const cell = loaded[i].sizePx + PADDING_PX * 2;
      if (x + cell > size) {
        x = 0;
        y += shelf;
        shelf = 0;
      }
      if (x + cell > size || y + cell > size) return null;
      xs[i] = x + PADDING_PX;
      ys[i] = y + PADDING_PX;
      x += cell;
      shelf = Math.max(shelf, cell);
    }
    return { x, y, shelf };
  }

  return atlas;
}

/** The one atlas every icon set draws from. */
export const iconAtlas = createAtlas();
