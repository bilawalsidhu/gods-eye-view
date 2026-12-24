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
 * each slot's texture rectangle from `rects`. Once every renderer holds the
 * current version it lets the canvas go (`releaseCanvas`); read again, the
 * canvas is drawn whole again, the same pixels, at the same version.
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
 * while that is 0 (browser recommended), and less where the canvas is drawn
 * at less (`drawnPixelRatio`). `devicePixelRatio` does not enter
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

/** A 64 px fleet glyph filters down to 8 px. Never sample a coarser level. */
export const ATLAS_MAX_LOD = 3;
const GUTTER_PX = 2 ** ATLAS_MAX_LOD;
const START_SIZE_PX = 1024;
const MAX_SIZE_PX = 4096;

// Start each image on a coarsest-texel boundary. Adjacent images share one
// whole clear texel for bilinear taps at either edge, even for odd sizes.
// The stride includes the leading gutter. Reserve the last one at the rim.
function cellStride(sizePx) {
  return (Math.ceil(sizePx / GUTTER_PX) + 1) * GUTTER_PX;
}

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
  // The packing: the square size the slots' rectangles are laid out in, and
  // the shelf the next image goes on. An image arriving is placed after the
  // last one when it fits; else every image is laid out again, largest first,
  // growing the size as needed (as one arriving always was).
  let packedSize = 0;
  let cursorX = 0;
  let cursorY = 0;
  let shelfH = 0;
  // The backing canvas and what it still lacks: images placed since it was
  // last drawn (`pending`), or the whole layout (`redraw`). It is drawn when
  // read, so a burst of loads is one clear and one draw an image, not a
  // repack each.
  let backing = null;
  let backingSize = 0;
  const pending = [];
  let redraw = true;
  let released = false;
  // Whether a change is not yet drawn: `version` is bumped once a change,
  // so a renderer's upload at a version always holds what that version says.
  let stale = false;

  const canDraw = () =>
    typeof document !== 'undefined' || typeof OffscreenCanvas !== 'undefined';

  function newCanvas(size) {
    return typeof document !== 'undefined'
      ? Object.assign(document.createElement('canvas'), {
          width: size,
          height: size,
        })
      : new OffscreenCanvas(size, size);
  }

  function writeRect(entry, size) {
    const o = entry.slot * 4;
    atlas.rects[o] = entry.x / size;
    atlas.rects[o + 1] = entry.y / size;
    atlas.rects[o + 2] = (entry.x + entry.sizePx) / size;
    atlas.rects[o + 3] = (entry.y + entry.sizePx) / size;
  }

  function changed() {
    if (stale) return;
    stale = true;
    atlas.version++;
  }

  function dropBacking() {
    if (!backing) return;
    backing.width = 0;
    backing.height = 0;
    backing = null;
    backingSize = 0;
  }

  // The backing canvas with every placed image drawn into it.
  function drawn() {
    if (!canDraw() || packedSize === 0) return null;
    if (!backing || backingSize !== packedSize) {
      dropBacking();
      backing = newCanvas(packedSize);
      backingSize = packedSize;
      redraw = true;
    }
    const g = backing.getContext('2d');
    if (redraw) g.clearRect(0, 0, packedSize, packedSize);
    for (const entry of redraw ? entries : pending)
      if (entry.image)
        g.drawImage(entry.image, entry.x, entry.y, entry.sizePx, entry.sizePx);
    redraw = false;
    pending.length = 0;
    stale = false;
    return backing;
  }

  const atlas = {
    /**
     * Bumped whenever a slot rectangle changes, before the canvas holding it
     * is drawn: read `canvas` (or `ensureCanvas()`) first, then `version`.
     */
    version: 0,
    /** The backing canvas, drawn up to date as it is read; null when none. */
    get canvas() {
      return released ? null : drawn();
    },
    get width() {
      return released ? 0 : packedSize;
    },
    get height() {
      return released ? 0 : packedSize;
    },
    /** Per slot `[u0, v0, u1, v1]`, zero until the image is packed. */
    rects: new Float32Array(MAX_ICON_SLOTS * 4),
    get size() {
      return entries.length;
    },

    /**
     * The slot for `url` rasterised at `sizePx` square. Given a `source` (a
     * canvas, or anything else `drawImage` takes), `url` is only its key:
     * the source is packed at once, as it is now, and never loaded. A source
     * is not repainted under the same key: give a new key for new pixels.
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
      if (source) placeLoaded(entry, source, true);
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
     * Release the CPU backing canvas once no GPU icon primitive needs it: none
     * is active, or every active one has uploaded the current version. Slot
     * assignments, rects, cached images and `version` stay as they are, so
     * `ensureCanvas()` draws the same canvas again, without a new version.
     */
    releaseCanvas() {
      if (!backing) return;
      dropBacking();
      released = true;
      redraw = true;
      pending.length = 0;
    },

    /**
     * Return the backing canvas, drawing what is not drawn yet, or every
     * cached loaded image into a fresh canvas if `releaseCanvas()` previously
     * freed it: the canvas it freed, pixel for pixel, plus what was placed
     * since (which bumped `version` when placed). Drawing a freed canvas
     * again does not bump `version`. Returns `null` when no images are loaded
     * or no canvas API is available.
     */
    ensureCanvas() {
      if (!canDraw()) return null;
      if (!entries.some((entry) => entry.image)) return null;
      if (packedSize === 0) {
        // Loaded with nothing to draw into: laid out now, new rectangles.
        if (!layoutAll()) return null;
        changed();
      }
      released = false;
      return drawn();
    },

    /**
     * Call `listener` after every image placed (or failing), so the renderer,
     * drawing on demand, can ask for the frame that shows a newly loaded image.
     * @param {() => void} listener
     * @returns {() => void} Stops listening.
     */
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  /**
   * Place `entry` after the last image placed, when it fits in the size laid
   * out. Never at the largest size: there every arrival is laid out again, so
   * whether an image has room is decided as a full layout decides it. (Below
   * it, images that fit a size up to half the largest always fit the largest
   * laid out again, largest first: a shelf's images and the next shelf's first
   * are wider than the size, so the shelves past the first are at most twice
   * their area over the width high.)
   */
  function append(entry) {
    if (packedSize === 0 || packedSize >= MAX_SIZE_PX) return false;
    const cell = cellStride(entry.sizePx);
    const limit = packedSize - GUTTER_PX;
    let x = cursorX;
    let y = cursorY;
    let shelf = shelfH;
    if (x + cell > limit) {
      x = 0;
      y += shelf;
      shelf = 0;
    }
    if (x + cell > limit || y + cell > limit) return false;
    entry.x = x + GUTTER_PX;
    entry.y = y + GUTTER_PX;
    cursorX = x + cell;
    cursorY = y;
    shelfH = Math.max(shelf, cell);
    writeRect(entry, packedSize);
    if (!redraw) pending.push(entry);
    return true;
  }

  // Shelf packing over every loaded image, largest first, growing the size
  // until they fit. Returns false, changing nothing, when they cannot fit at
  // the largest size.
  function layoutAll() {
    const loaded = entries.filter((entry) => entry.image);
    loaded.sort((a, b) => b.sizePx - a.sizePx);
    let size = Math.max(packedSize, START_SIZE_PX);
    let end;
    while (!(end = place(loaded, size, false))) {
      size *= 2;
      if (size > MAX_SIZE_PX) return false;
    }
    place(loaded, size, true);
    packedSize = size;
    cursorX = end.x;
    cursorY = end.y;
    shelfH = end.shelf;
    atlas.rects.fill(0);
    for (const entry of loaded) writeRect(entry, size);
    redraw = true;
    pending.length = 0;
    return true;
  }

  /**
   * Pack an entry's loaded image, or leave its slot empty when it does not fit.
   * A source the caller gave (`capture`) is drawn into the canvas at once, as
   * it is now: the caller may paint over it (a keyed canvas) before the canvas
   * is next read. An image the atlas loaded never changes, so its draw waits
   * for that read with the rest of a burst.
   */
  function placeLoaded(entry, image, capture = false) {
    entry.image = image;
    // Node: nothing to pack into.
    if (!canDraw()) return;
    if (append(entry) || layoutAll()) {
      released = false;
      changed();
      if (capture) keepAsDrawn(entry);
    } else {
      entry.image = null; // does not fit: leave its slot empty, keep the rest
      entry.failed = true;
      console.warn(
        `[iconAtlas] No room for ${entry.sizePx} px icon; slot stays empty`,
      );
    }
    for (const listener of listeners) listener();
  }

  /**
   * Draw a caller's source into the canvas now, and keep the cell it was drawn
   * into as the entry's image: every later draw of it (the canvas drawn whole
   * again after a release, or laid out again) copies those pixels one to one,
   * whatever the caller paints over its source after. Its own canvas, the
   * image's size square, is all a caller's source keeps of the atlas.
   */
  function keepAsDrawn(entry) {
    const canvas = drawn();
    const size = entry.sizePx;
    const kept = newCanvas(size);
    kept
      .getContext('2d')
      .drawImage(canvas, entry.x, entry.y, size, size, 0, 0, size, size);
    entry.image = kept;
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
      for (const listener of listeners) listener();
    };
    image.src = entry.url;
  }

  // Where shelves at `size` put `loaded`, in order (written into the entries
  // when `write`); null when they do not fit, else where the next would go.
  function place(loaded, size, write) {
    const limit = size - GUTTER_PX;
    let x = 0;
    let y = 0;
    let shelf = 0;
    for (const entry of loaded) {
      const cell = cellStride(entry.sizePx);
      if (x + cell > limit) {
        x = 0;
        y += shelf;
        shelf = 0;
      }
      if (y + cell > limit) return null;
      if (write) {
        entry.x = x + GUTTER_PX;
        entry.y = y + GUTTER_PX;
      }
      x += cell;
      shelf = Math.max(shelf, cell);
    }
    return { x, y, shelf };
  }

  return atlas;
}

/** The one atlas every icon set draws from. */
export const iconAtlas = createAtlas();
