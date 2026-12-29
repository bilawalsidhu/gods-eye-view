/**
 * Recent Imagery drapes two slots through the renderer's globe port, slot
 * `a` left of a swipe and slot `b` right. Each slot drapes up to two GIBS
 * layers, one per available part, on whichever surface the map stack draws.
 * Against the basemap slot `a` splits left and slot `b` stays empty. Tile
 * requests pass a small semaphore of our own, shared by both slots, through
 * each layer's admission hook; the renderer's own request limits stay
 * untouched.
 */
// The imagery drapes through the globe port and the box preview draws
// through `drawOf`, both on the renderer's ports: a viewer with no renderer
// bound gets them once its owner has loaded the package's
// `./render/cesium/unbound` export. A tileset host is marked as a base the
// globe port drapes on (`markBaseTileset`).
import { fromDegrees } from '../../geo/ellipsoid.js';
import { markBaseTileset } from '../../render/baseTilesets.js';
import { drawOf } from '../../render/rendererOf.js';
import {
  PRODUCTS,
  SLOT_IDS,
  boxKey,
  clampUnit,
  lonSpanDeg,
  nonCrossingBoxes,
  sceneKey,
  tenMetreAllowed,
  timeOf,
} from './model.js';
import { channelTransform } from './channels.js';
import { displayForDay, layerFor, levelFor } from './displays.js';

const NO_HOST = Object.freeze({ collection: null, kind: 'none', globe: null });

/** Render reason for a settled tile request. */
export const TILE_RENDER_REASON = 'recent-imagery-tiles';

/** One comparable key for a slot's draped parts. */
const partsKey = (parts) => parts.map(boxKey).sort().join(';');

/**
 * The parts of a box a slot drapes. The VIIRS JPEG has no alpha and would
 * draw an empty side black, so it drapes only parts Worldview confirmed
 * present, and no part of a dateline box before the probe answers. A PNG
 * from HLS drapes every part not confirmed empty. A 10 m day drapes every
 * part while the box is within the 200 km limit, and none beyond it.
 */
function drapedParts(candidate, box, { availableBoxes, emptyBoxes }) {
  const parts = nonCrossingBoxes(box);
  if (PRODUCTS[candidate.product]?.cog) {
    return tenMetreAllowed(box) ? parts : [];
  }
  const keys = (list) => new Set(list.map(boxKey));
  if (PRODUCTS[candidate.product]?.format !== 'jpg') {
    if (!Array.isArray(emptyBoxes)) return parts;
    const empty = keys(emptyBoxes);
    return parts.filter((part) => !empty.has(boxKey(part)));
  }
  if (!Array.isArray(availableBoxes)) return parts.length > 1 ? [] : parts;
  const proven = keys(availableBoxes);
  return parts.filter((part) => proven.has(boxKey(part)));
}

/**
 * Admit a tile request while the semaphore has room. A request that finds
 * it full is deferred and asks for no frame itself: the request holding the
 * slot asks for one as it settles. One the renderer itself defers frees its
 * slot at once, and the renderer asks again on a later frame.
 */
function admitTileRequests(admission, requestRender) {
  return (_tile, issue) => {
    if (admission.inFlight >= admission.limit) return undefined;
    admission.inFlight += 1;
    const release = () => {
      admission.inFlight -= 1;
    };
    let promise;
    try {
      promise = issue();
    } catch (error) {
      release();
      throw error;
    }
    if (!promise) {
      release();
      return undefined;
    }
    return Promise.resolve(promise).finally(() => {
      release();
      requestRender(TILE_RENDER_REASON);
    });
  };
}

/** The fewest pixels across a box at which a COG day is drawn on it. */
const MIN_DRAPE_BOX_PX = 64;

/** Grey stripes, two pixels in every seven, over a cloud cell. */
const HATCH_RGBA = Object.freeze([60, 66, 72, 210]);
const HATCH_PERIOD = 7;
const HATCH_WIDTH = 2;
/** The hatching stays crisp this far in; past it Cesium scales the last tiles. */
const HATCH_MAX_LEVEL = 18;

/**
 * Draws a geographic tile of a day's cloud mask: diagonal stripes over each
 * pixel whose mask cell counts as cloud (see sclCloud's cloudMask), nothing
 * elsewhere. The mask's cells cover `box` row by row from the north-west.
 * @param {{ cols: number, rows: number, cloud: Uint8Array }} mask
 * @param {{ west: number, south: number, east: number, north: number }} box
 * @param {{ x: number, y: number, level: number }} tile
 * @param {{ width: number, getContext: (kind: '2d') => object }} canvas
 */
export function hatchTile(mask, box, { x, y, level }, canvas) {
  const size = canvas.width;
  const span = 180 / 2 ** level;
  const west = -180 + x * span;
  const north = 90 - y * span;
  const boxSpan = lonSpanDeg(box.west, box.east);
  const boxHeight = box.north - box.south;
  const { cols, rows, cloud } = mask;
  const context = canvas.getContext('2d');
  const image = context.createImageData(size, size);
  let painted = false;
  for (let py = 0; py < size; py++) {
    const lat = north - ((py + 0.5) * span) / size;
    const row = Math.floor(((box.north - lat) / boxHeight) * rows);
    if (row < 0 || row >= rows) continue;
    for (let px = 0; px < size; px++) {
      // Phase by the pixel's place in the level, so stripes cross tile edges.
      if ((x * size + px + y * size + py) % HATCH_PERIOD >= HATCH_WIDTH)
        continue;
      const lon = west + ((px + 0.5) * span) / size;
      const east = (((lon - box.west) % 360) + 360) % 360;
      const col = Math.floor((east / boxSpan) * cols);
      if (col >= cols || !cloud[row * cols + col]) continue;
      image.data.set(HATCH_RGBA, (py * size + px) * 4);
      painted = true;
    }
  }
  if (painted) context.putImageData(image, 0, 0);
}

/** Whether a mask has a cell to hatch. */
const hasCloud = (mask) => Boolean(mask?.cloud?.some((value) => value));

/**
 * The coarsest Web Mercator zoom at which `box` spans `MIN_DRAPE_BOX_PX`
 * along its longer side, at most `maxLevel`. Each COG tile is a read through
 * the worker; a tile for a box a few pixels wide costs as much as a full one
 * and shows a speck.
 * @param {{west: number, south: number, east: number, north: number}} box Degrees; may cross the antimeridian.
 * @param {number} maxLevel
 */
export function minDrapeLevel(box, maxLevel) {
  const mercator = (lat) =>
    (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * 180) / Math.PI;
  const span = Math.max(
    lonSpanDeg(box.west, box.east),
    mercator(box.north) - mercator(box.south),
  );
  if (!(span > 0)) return maxLevel;
  const level = Math.ceil(Math.log2((MIN_DRAPE_BOX_PX * 360) / (256 * span)));
  return Math.min(maxLevel, Math.max(0, level));
}

/** A `bands` recipe as the worker's request `display`, else null. */
function bandsRequest(recipe) {
  return recipe?.type === 'bands'
    ? {
        bands: recipe.bands,
        op: recipe.op,
        ...(recipe.ramp && { ramp: recipe.ramp }),
      }
    : null;
}

/**
 * Create the renderer. The host it is bound to (`rebind`) carries the
 * viewer's globe port.
 * Cloud-Optimised GeoTIFF days (`PRODUCTS[p].cog`) draw through `cog`, a
 * client of the COG worker, and `creditFor` names each day's credit.
 * @param {{ tileTemplate: (product: string, day: string, layer?: string, level?: number) => string, creditFor: (candidate: object) => string, cog?: { tile: Function, exportImage?: Function }, maxTileRequests?: number, requestRender?: (reason: string) => void }} options
 */
export function createRecentImageryRenderer({
  tileTemplate,
  creditFor,
  cog,
  maxTileRequests = 6,
  requestRender = () => {},
}) {
  let host = NO_HOST;
  let destroyed = false;
  const admission = { limit: maxTileRequests, inFlight: 0 };
  /** @type {Record<'a'|'b', null | { layers: Array<object>, globe: object, candidate: object, parts: Array<object>, alpha: number, split: string }>} */
  const owned = { a: null, b: null };
  const admit = admitTileRequests(admission, requestRender);
  const warned = new Set();

  /**
   * A cancelled, undrawn or failed tile is missing, never an error. The
   * globe port's tile is `{ x, y, level }`; the worker's is `{ x, y, z }`.
   * A `bands` recipe travels as the request's `display`.
   */
  function fetchCogTile(candidate, { tile, signal }, recipe = null) {
    if (!cog) return Promise.resolve({ missing: true });
    const { x, y, level: z } = tile;
    const display = bandsRequest(recipe);
    return cog
      .tile(
        {
          tile: { x, y, z },
          scenes: candidate.granules,
          ...(display && { display }),
        },
        signal,
      )
      .then(({ bytes, drawn }) =>
        drawn && bytes
          ? { bytes, contentType: 'image/png' }
          : { missing: true },
      )
      .catch((error) => {
        if (!signal?.aborted && error?.name !== 'AbortError') {
          if (!warned.has(candidate.key)) {
            warned.add(candidate.key);
            console.warn(
              `Recent imagery: ${candidate.key} tiles failed: ${error?.message || error}`,
            );
          }
        }
        return { missing: true };
      });
  }

  /**
   * A layer for one part of `box`; a COG day uses the whole box's cutoff.
   * `display` is the SHOW preset; a day it cannot make draws the first one it
   * can (displayForDay), else its own tile.
   */
  function specFor(candidate, part, box = part, display = null) {
    const product = PRODUCTS[candidate.product];
    const recipe = displayForDay(display, candidate.product)?.recipe ?? null;
    // A layer published to a coarser grid than the product's stops there.
    const level = levelFor(recipe, candidate.product);
    const rectangle = {
      west: part.west,
      south: part.south,
      east: part.east,
      north: part.north,
    };
    const base = {
      kind: 'xyz',
      tiling: 'webMercator',
      minLevel: 0,
      maxLevel: level ?? product.maxLevel,
      rectangle,
      credit: { text: creditFor(candidate) },
      admit,
    };
    return product.cog
      ? {
          ...base,
          minLevel: minDrapeLevel(box, product.maxLevel),
          hiddenBelowMinLevel: true,
          url: 'cog://{z}/{x}/{y}',
          fetchTile: (request) => fetchCogTile(candidate, request, recipe),
        }
      : {
          ...base,
          url: tileTemplate(
            candidate.product,
            timeOf(candidate, candidate.minute),
            layerFor(recipe, candidate.product),
            level,
          ),
          subdomains: ['a', 'b', 'c'],
          ...(recipe?.type === 'channels' && {
            tileTransform: channelTransform(recipe.expr),
          }),
        };
  }

  /** The preset a slot draws with: its id, or '' for the day's own tile. */
  const drawnWith = (candidate, display) =>
    displayForDay(display, candidate.product)?.id ?? '';

  function removeOwned(slotId) {
    const record = owned[slotId];
    if (!record) return false;
    owned[slotId] = null;
    for (const layer of record.layers) layer.remove();
    for (const layer of record.hatches) layer.remove();
    return true;
  }

  /** The hatching follows the swipe; the opacity slider leaves it alone. */
  function applyLook(record) {
    for (const layer of record.layers) {
      layer.alpha = record.alpha;
      layer.split = record.split;
    }
    for (const layer of record.hatches) layer.split = record.split;
  }

  /**
   * The slot's cloud mask over each draped part, right above the slot's
   * pictures, so the other slot keeps its place against both.
   */
  function addHatches(record) {
    if (!hasCloud(record.clouds)) return [];
    const list = host.globe.imagery.list();
    let at = Math.max(...record.layers.map((layer) => list.indexOf(layer))) + 1;
    // A 10 m picture hides where its box is a speck; its hatching hides with
    // it. Geographic tiles are a level coarser than Web Mercator ones.
    const product = PRODUCTS[record.candidate.product];
    const floor = product?.cog && {
      minLevel: Math.max(0, minDrapeLevel(record.box, product.maxLevel) - 1),
      hiddenBelowMinLevel: true,
    };
    return record.parts.map((part) => {
      const layer = host.globe.imagery.add(
        {
          kind: 'canvas',
          tiling: 'geographic',
          rectangle: {
            west: part.west,
            south: part.south,
            east: part.east,
            north: part.north,
          },
          maxLevel: HATCH_MAX_LEVEL,
          ...floor,
          drawTile: (tile, canvas) =>
            hatchTile(record.clouds, record.box, tile, canvas),
        },
        at,
      );
      at += 1;
      layer.split = record.split;
      return layer;
    });
  }

  function rehatch(record) {
    for (const layer of record.hatches) layer.remove();
    record.hatches = addHatches(record);
  }

  function mount(
    slotId,
    { candidate, parts, box, alpha, split, clouds, display },
  ) {
    if (!parts.length) return false;
    owned[slotId] = {
      layers: parts.map((part) =>
        host.globe.imagery.add(specFor(candidate, part, box, display)),
      ),
      display,
      drawn: drawnWith(candidate, display),
      hatches: [],
      globe: host.globe,
      candidate,
      parts,
      box,
      alpha,
      split,
      clouds: clouds ?? null,
    };
    applyLook(owned[slotId]);
    owned[slotId].hatches = addHatches(owned[slotId]);
    return true;
  }

  return {
    /**
     * Drape the parts of a candidate's box that the evidence allows (see drapedParts).
     * The same candidate with the same scenes on the same port keeps the layer of each unchanged part.
     * @param {'a'|'b'} slotId
     * @param {object} candidate
     * @param {object} box Degrees box.
     * `clouds` is the day's cloud mask (see sclCloud's cloudMask), hatched
     * above the picture; null hatches nothing.
     * @param {{ alpha?: number, splitDirection?: 'left'|'right'|'none', availableBoxes?: object[] | null, emptyBoxes?: object[] | null, clouds?: object | null }} [look]
     * @returns {boolean} Whether a layer is now draped for the slot.
     */
    showSlot(
      slotId,
      candidate,
      box,
      {
        alpha = 1,
        splitDirection = 'none',
        availableBoxes = null,
        emptyBoxes = null,
        clouds = null,
        display = null,
      } = {},
    ) {
      if (destroyed || !candidate?.key || !box) return false;
      if (!host.globe) {
        removeOwned(slotId);
        return false;
      }
      const current = owned[slotId];
      const look = { alpha: clampUnit(alpha), split: splitDirection };
      const parts = drapedParts(candidate, box, { availableBoxes, emptyBoxes });
      if (
        current &&
        current.globe === host.globe &&
        current.candidate.key === candidate.key &&
        current.candidate.minute === candidate.minute &&
        sceneKey(current.candidate) === sceneKey(candidate) &&
        current.drawn === drawnWith(candidate, display) &&
        parts.length
      ) {
        const partsChanged = partsKey(current.parts) !== partsKey(parts);
        if (partsChanged) {
          const previous = new Map(
            current.parts.map((part, i) => [boxKey(part), current.layers[i]]),
          );
          // A new half goes right above the slot's surviving half, so both
          // halves keep the same place against the other slot.
          const survivor = parts
            .map((part) => previous.get(boxKey(part)))
            .find(Boolean);
          const at = survivor
            ? host.globe.imagery.list().indexOf(survivor) + 1
            : undefined;
          const layers = parts.map((part) => {
            const key = boxKey(part);
            const layer = previous.get(key);
            previous.delete(key);
            return (
              layer ??
              host.globe.imagery.add(
                specFor(candidate, part, box, current.display),
                at,
              )
            );
          });
          for (const layer of previous.values()) layer.remove();
          Object.assign(current, { layers, parts, box, ...look });
          applyLook(current);
          requestRender('recent-imagery-show');
        } else if (
          current.alpha !== look.alpha ||
          current.split !== look.split
        ) {
          Object.assign(current, look);
          applyLook(current);
          requestRender('recent-imagery-look');
        }
        if (partsChanged || current.clouds !== clouds) {
          current.clouds = clouds;
          rehatch(current);
          requestRender('recent-imagery-clouds');
        }
        return true;
      }
      const removed = removeOwned(slotId);
      if (!mount(slotId, { candidate, parts, box, clouds, display, ...look })) {
        if (removed) requestRender('recent-imagery-hide');
        return false;
      }
      requestRender('recent-imagery-show');
      return true;
    },

    /**
     * A COG day's box as a PNG from the worker, at native resolution up to
     * about 4,000 px a side (see exportGeometry), with its credit and the `scale` line in a footer
     * below the image. Null for a day the worker does not draw. `display`
     * is the SHOW preset: a `bands` one the day can make draws the export.
     * @param {object} candidate
     * @param {object} box Degrees box.
     * @param {{ scale?: string, signal?: AbortSignal, display?: object }} [options]
     * @returns {Promise<{ bytes: ArrayBuffer | null, drawn: boolean } | null>}
     */
    exportImage(candidate, box, { scale = '', signal, display = null } = {}) {
      if (!PRODUCTS[candidate?.product]?.cog || !cog?.exportImage)
        return Promise.resolve(null);
      const bands = bandsRequest(
        displayForDay(display, candidate.product)?.recipe ?? null,
      );
      return cog.exportImage(
        {
          box,
          scenes: candidate.granules,
          credit: creditFor(candidate),
          scale,
          ...(bands && { display: bands }),
        },
        signal,
      );
    },

    /** @param {'a'|'b'} slotId */
    hideSlot(slotId) {
      if (removeOwned(slotId)) requestRender('recent-imagery-hide');
    },

    /**
     * @param {'a'|'b'} slotId
     * @param {number} alpha 0–1
     */
    setAlpha(slotId, alpha) {
      const record = owned[slotId];
      const next = clampUnit(alpha);
      if (!record || record.alpha === next) return;
      record.alpha = next;
      applyLook(record);
      requestRender('recent-imagery-alpha');
    },

    /**
     * Follow the map stack's host. The globe port moves the owned layers
     * between the globe and the 3D tiles itself; without a host they go,
     * and a new globe port gets them rebuilt.
     * @param {{ collection: object | null, kind: string, globe?: object | null, tileset?: object | null }} nextHost
     */
    rebind(nextHost) {
      const previous = host;
      host =
        nextHost && nextHost.kind !== 'none' && nextHost.globe
          ? nextHost
          : NO_HOST;
      if (host.kind === 'tileset') markBaseTileset(host.tileset);
      let changed = host.kind !== previous.kind && Boolean(owned.a || owned.b);
      for (const slotId of SLOT_IDS) {
        const record = owned[slotId];
        if (!record || record.globe === host.globe) continue;
        removeOwned(slotId);
        changed = true;
        if (host.globe && !destroyed) mount(slotId, record);
      }
      if (changed) requestRender('recent-imagery-rebind');
    },

    /** What is draped right now, per slot. */
    getOwned() {
      const out = {};
      for (const slotId of SLOT_IDS) {
        const record = owned[slotId];
        out[slotId] = record
          ? {
              key: record.candidate.key,
              kind: host.kind,
              alpha: record.alpha,
              split: record.split,
            }
          : null;
      }
      return out;
    },

    /** Number of slots this renderer owns (never above two). A dateline box uses up to two imagery layers in its slot. */
    ownedCount() {
      return SLOT_IDS.filter((slotId) => owned[slotId]).length;
    },

    /** Remove everything and refuse further work. */
    destroy() {
      if (destroyed) return;
      destroyed = true;
      let changed = false;
      for (const slotId of SLOT_IDS) changed = removeOwned(slotId) || changed;
      host = NO_HOST;
      if (changed) requestRender('recent-imagery-destroy');
    },
  };
}

const PREVIEW_STROKE = Object.freeze([139 / 255, 233 / 255, 1]);
/** Fill alpha and outline alpha of the box being dragged. */
const PREVIEW_FILL_ALPHA = 0.12;
const PREVIEW_LINE_ALPHA = 0.95;
/** Each preview's draw sets have ids of their own. */
let previewSeq = 0;

/** A box with no area has no fill: a press, or a drag along one axis. */
const hasArea = (box) =>
  Boolean(box) && lonSpanDeg(box.west, box.east) > 0 && box.north > box.south;

/** A box with no extent draws nothing: a press that has not moved yet. */
const hasExtent = (box) =>
  Boolean(box) && (lonSpanDeg(box.west, box.east) > 0 || box.north > box.south);

/**
 * The box tool's preview: the box being dragged, a translucent fill and a
 * dashed outline on the ground, drawn through the draw port. Each change
 * moves them where they are (the port draws a moved ground fill and a moved
 * draped line in the frame they move), so the box shows every frame of a
 * drag.
 * @param {object} viewer
 * @param {() => ({west: number, south: number, east: number, north: number}|null)} dragBox
 *   Degrees, or null while no drag is live.
 * @param {{draw?: import('../../render/contract/draw').DrawPort}} [options]
 *   The draw port (tests pass a double); the viewer's by default.
 * @returns {{setVisible: (visible: boolean) => void, changed: () => void, destroy: () => Promise<void>}}
 */
export function createImageryBoxPreview(
  viewer,
  dragBox,
  { draw = drawOf(viewer) } = {},
) {
  previewSeq += 1;
  const fills = draw.shapes({
    id: `recent-imagery-box:${previewSeq}:fill`,
    pickable: false,
  });
  const outlines = draw.lines({
    id: `recent-imagery-box:${previewSeq}:outline`,
    pickable: false,
  });
  let visible = false;
  let destroyed = false;
  // The sets go at once; every caller gets the same settled promise.
  const gone = Promise.resolve();
  // The last box drawn, and the last with an area: a box without one keeps
  // it, hidden, so the next one moves it rather than draw it anew.
  let drawn = null;
  let filled = null;

  function drawFill(box, show) {
    const { west, south, east, north } = box;
    fills.upsert([
      {
        id: 'box',
        geometry: { kind: 'rectangle', rect: { west, south, east, north } },
        fill: [...PREVIEW_STROKE, PREVIEW_FILL_ALPHA],
        height: 'clampGround',
        clampTo: 'both',
        show,
      },
    ]);
  }

  function drawEdge(box, show) {
    const { west, south, east, north } = box;
    // A rectangle has no dashed edge on the ground, so the outline is a
    // draped line traced round the same corners; a drag along one axis
    // draws it as a line along the drag, as the fill has no area.
    outlines.upsert([
      {
        id: 'edge',
        positions: [
          fromDegrees(west, south),
          fromDegrees(east, south),
          fromDegrees(east, north),
          fromDegrees(west, north),
          fromDegrees(west, south),
        ],
        widthPx: 2,
        mode: 'draped',
        clampTo: 'both',
        style: {
          kind: 'dash',
          color: [...PREVIEW_STROKE, PREVIEW_LINE_ALPHA],
          length: 12,
        },
        show,
      },
    ]);
  }

  function update() {
    if (destroyed) return;
    const box = visible ? dragBox() : null;
    if (hasArea(box)) {
      filled = { ...box };
      drawFill(filled, true);
    } else if (filled) drawFill(filled, false);
    if (hasExtent(box)) {
      drawn = { ...box };
      drawEdge(drawn, true);
    } else if (drawn) drawEdge(drawn, false);
  }

  return {
    setVisible(on) {
      visible = Boolean(on);
      update();
    },
    /** The box moved: draw it again. */
    changed: update,
    /** Take the preview away; resolves once it is gone. */
    destroy() {
      if (!destroyed) {
        destroyed = true;
        fills.dispose();
        outlines.dispose();
      }
      return gone;
    },
  };
}
