import { imageConeGlyph } from './glyphs.js';
import { passesImageryFilter } from './filter.js';
import { createHorizonCull } from '../../render/horizonCull.js';
import { approxDistanceM } from '../../data/approxDistance.js';
import { msg } from '../../i18n/index.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { drawOf } from '../../render/rendererOf.js';
import { heightsOf } from '../../queries/heights.js';

/** Cones closer than this to the previous kept one are dropped. */
const IMAGE_CONE_MIN_SPACING_M = 3;
const IMAGE_CONE_SIZE_PX = 26;
/** Cones a little larger near the eye, a third of their size far off. */
const IMAGE_CONE_SCALE = Object.freeze({
  near: 200,
  nearValue: 1.1,
  far: 6000,
  farValue: 0.35,
});

/** Draw-set ids of the cone sets made so far, so every provider instance has its own. */
let coneSets = 0;

/**
 * @typedef {object} ConeImage   One image of a sequence, as the cones draw it.
 * @property {string} id
 * @property {number} lon
 * @property {number} lat
 * @property {number} compassAngle   Degrees clockwise from north.
 * @property {number} capturedAt     Epoch ms (0 when unknown).
 * @property {boolean} isPano
 */

/** Drop images closer than the spacing to the previous kept one. */
export function thinImages(images, spacingM = IMAGE_CONE_MIN_SPACING_M) {
  const kept = [];
  let last = null;
  for (const image of images) {
    if (!last || approxDistanceM(last, image) >= spacingM) {
      kept.push(image);
      last = image;
    }
  }
  return kept;
}

/**
 * Ground heights read per sequence: `QUICK` at once from the tiles already
 * loaded, so the cones draw straight away, then `FINE` once the finest tiles
 * have loaded. The cones between take heights interpolated along the
 * sequence. Cesium reads each point on its own (8 ms at once, about 22 ms
 * finest, over Google's 3D tiles), so reading all of a 250-cone sequence
 * held its cones back about 10 seconds. On a hilly San Francisco sequence
 * (62 m of climb over 4 km) 48 reads put the cones within 1.3 m of their own
 * reads in 95 cases out of 100.
 */
const GROUND_SAMPLES = { QUICK: 12, FINE: 48 };

/** Up to `count` indexes of `length`, evenly spread, first and last kept. */
function spread(length, count) {
  const step = Math.max(1, (length - 1) / (count - 1));
  return [
    ...new Set(
      Array.from({ length: Math.min(count, length) }, (_, j) =>
        Math.min(length - 1, Math.round(j * step)),
      ),
    ),
  ];
}

/**
 * Heights for every image from heights read at `picked` (`read[j]` for
 * `images[picked[j]]`, null or not finite for a miss): interpolated by
 * distance along the sequence, the ends taking the nearest read. Null when
 * every read missed.
 * @param {Array<ConeImage>} images
 * @param {Array<number>} picked
 * @param {Array<number|null>} read
 * @returns {Array<number>|null}
 */
function alongSequence(images, picked, read) {
  const found = picked
    .map((index, j) => ({ index, height: read[j] }))
    .filter(({ height }) => Number.isFinite(height));
  if (!found.length) return null;
  const along = [0];
  for (let i = 1; i < images.length; i++)
    along.push(along[i - 1] + approxDistanceM(images[i - 1], images[i]));
  let next = 0;
  return images.map((_, i) => {
    while (next < found.length - 1 && found[next + 1].index <= i) next++;
    const a = found[next];
    const b = found[Math.min(next + 1, found.length - 1)];
    if (i <= a.index || a === b) return a.height;
    const span = along[b.index] - along[a.index];
    const t = span > 0 ? (along[i] - along[a.index]) / span : 0;
    return a.height + t * (b.height - a.height);
  });
}

/**
 * Ground heights for `images` (in sequence order) from the tiles loaded now,
 * or null.
 *
 * Not clamped: Cesium keeps a clamped icon on the ground by picking every
 * 3D tile that loads under it, reading the tile's mesh back from the GPU.
 * With a sequence's cones over Google's 3D tiles that stalled single frames
 * for up to 10 seconds while photos were stepped through.
 * @param {object} viewer
 * @param {Array<ConeImage>} images
 * @returns {Array<number>|null}
 */
function groundNow(viewer, images) {
  try {
    const heights = heightsOf(viewer);
    if (!images.length || !heights.supported().surface) return null;
    const picked = spread(images.length, GROUND_SAMPLES.QUICK);
    return alongSequence(
      images,
      picked,
      picked.map((i) => heights.now(images[i])),
    );
  } catch {
    return null;
  }
}

/**
 * Ground heights for `images` once the finest tiles have loaded, or null.
 * @param {object} viewer
 * @param {Array<ConeImage>} images
 * @returns {Promise<Array<number>|null>}
 */
async function groundFinest(viewer, images) {
  try {
    const heights = heightsOf(viewer);
    if (!images.length || !heights.supported().surface) return null;
    const picked = spread(images.length, GROUND_SAMPLES.FINE);
    const read = await heights.batch(
      picked.map((i) => ({ lon: images[i].lon, lat: images[i].lat })),
      { ellipsoidMisses: true },
    );
    return alongSequence(images, picked, read);
  } catch {
    return null;
  }
}

/**
 * Image cones for one selected sequence, any provider's, on the ground: at
 * heights read once per sequence (`groundNow`, then `groundFinest`), clamped
 * only where no ground can be read. A cone's pick id is `pickPrefix` + the image id; 360° images draw
 * as rings. Why a sequence could not load stays in `state.sequence.error`
 * until it goes.
 *
 * @param {object} options
 * @param {object} options.state  Provider state: `context`, `services`, `viewer`, `sequence`.
 * @param {(sequenceId: string, init: {signal: AbortSignal}) => Promise<Array<ConeImage>>} options.loadImages
 *   The sequence's images in capture order, thinned (see `thinImages`).
 * @param {{coverage: string}} options.colors
 * @param {string} options.pickPrefix   Pick-id prefix of the cones.
 * @param {string} options.spriteId     Stem of the cone set's draw-set id.
 * @param {string} options.renderKey    Render-governor reason.
 * @param {(sequenceId: string|null) => void} [options.onHighlight]
 *   Highlight the sequence's coverage line (null: none).
 * @param {(image: ConeImage, filter: object) => boolean} [options.passes]
 *   Whether the imagery filter keeps a cone.
 */
export function createSequenceCones({
  state,
  loadImages,
  colors,
  pickPrefix,
  spriteId,
  renderKey,
  onHighlight = () => {},
  passes = passesImageryFilter,
}) {
  const { render } = state.services;

  function requestRender() {
    render?.governorRequestRender?.(renderKey);
  }

  function notify() {
    state.context.notify();
  }

  /** Drawn cones: `{icon, position, show}` each, `icon` as last sent. */
  let cones = [];
  /** Ground heights read for the selected sequence's images, by image id. */
  const known = new Map();

  // The cones skip the depth test: hide the ones behind the globe.
  const horizon = createHorizonCull({
    getViewer: () => state.viewer,
    items: () => cones,
    onChange: (changed) => {
      state.sequence.set?.upsert(
        changed.map((cone) => ({ ...cone.icon, show: cone.show })),
      );
      requestRender();
    },
  });

  function ensureCollections(viewer) {
    if (state.sequence.set) return;
    state.sequence.set = drawOf(viewer).icons({
      id: `${spriteId}:${++coneSets}`,
    });
    // Drawn from now, empty: the cones keep their place by when they were
    // made (after the marker).
    state.sequence.set.set([]);
  }

  function clearCones() {
    state.sequence.set?.clear();
    state.sequence.images = [];
    state.sequence.ground = null;
    cones = [];
    horizon.stop();
  }

  function renderCones(images, ground = state.sequence.ground) {
    const set = state.sequence.set;
    if (!set) return;
    // One colour per source; 360° images keep the ring shape.
    const cone = imageConeGlyph({ size: 32, color: colors.coverage });
    const ring = imageConeGlyph({
      size: 32,
      color: colors.coverage,
      pano: true,
    });
    // Resolved now, so a "since N days" window keeps up with the clock.
    const filter = state.context.getFilter();
    cones = [];
    for (const [i, image] of images.entries()) {
      if (!passes(image, filter)) continue;
      const height = ground?.[i] ?? 0;
      cones.push({
        position: fromDegrees(image.lon, image.lat, height),
        show: true,
        icon: {
          id: `${pickPrefix}${image.id}`,
          pos: { lon: image.lon, lat: image.lat, height },
          height: ground ? 'absolute' : 'clampGround',
          image: image.isPano ? ring : cone,
          size: [IMAGE_CONE_SIZE_PX, IMAGE_CONE_SIZE_PX],
          rotationMode: 'course',
          course: image.compassAngle,
          anchor: 'center',
          disableDepthTest: Number.POSITIVE_INFINITY,
          scaleByDistance: IMAGE_CONE_SCALE,
        },
      });
    }
    // Culled before they are drawn, so far-side cones never show.
    horizon.update(cones, { quiet: true });
    set.set(cones.map((item) => ({ ...item.icon, show: item.show })));
    requestRender();
  }

  /**
   * Select a sequence: highlight its line and load its image cones. `force`
   * reloads a selected one (a provider that loads part of a sequence moved on).
   */
  async function select(sequenceId, { force = false } = {}) {
    if (!sequenceId || !state.viewer) return;
    // Already on screen, or already on its way.
    if (
      !force &&
      state.sequence.selectedId === sequenceId &&
      (state.sequence.images.length || state.sequence.abort)
    )
      return;
    state.sequence.abort?.abort();
    const previous = state.sequence.selectedId;
    state.sequence.selectedId = sequenceId;
    onHighlight(sequenceId);
    // The previous sequence's cones must not stay clickable under the new
    // highlight while this one loads, nor after its load fails. The same
    // sequence redrawn (re-centred, or a tile joining) keeps its cones until
    // the new ones are ready.
    const redraw = previous === sequenceId;
    if (!redraw) known.clear();
    if (!redraw || !state.sequence.images.length) clearCones();
    requestRender();
    const controller = new AbortController();
    state.sequence.abort = controller;
    state.sequence.loading = true;
    // An earlier sequence's error does not belong to this one.
    state.sequence.error = null;
    notify();
    try {
      const images = await loadImages(sequenceId, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      // Heights already read are kept: a redraw (a neighbour tile joining,
      // a re-centre) reads only when it brings images not seen before.
      let ground = images.every((image) => known.has(image.id))
        ? images.map((image) => known.get(image.id))
        : null;
      if (!ground) {
        // Drawn at once on the tiles loaded now, then moved once onto the
        // finest tiles.
        const quick = groundNow(state.viewer, images);
        if (quick) {
          state.sequence.images = images;
          state.sequence.ground = quick;
          renderCones(images, quick);
        }
        const finest = await groundFinest(state.viewer, images);
        if (controller.signal.aborted) return;
        // Only the finest heights are kept: quick ones are read again.
        if (finest)
          images.forEach((image, i) => known.set(image.id, finest[i]));
        ground = finest ?? quick;
      }
      state.sequence.images = images;
      state.sequence.ground = ground;
      renderCones(images, ground);
      state.sequence.error = null;
    } catch (error) {
      if (!controller.signal.aborted) {
        // Nothing to show: drop the highlight, so a click asks again.
        clearCones();
        known.clear();
        onHighlight(null);
        state.sequence.selectedId = null;
        state.sequence.error =
          error?.message || msg('Sequence images unavailable');
      }
    } finally {
      if (state.sequence.abort === controller) {
        state.sequence.loading = false;
        state.sequence.abort = null;
      }
      notify();
    }
  }

  function clearSelection() {
    state.sequence.abort?.abort();
    state.sequence.abort = null;
    if (state.sequence.selectedId) onHighlight(null);
    state.sequence.selectedId = null;
    state.sequence.loading = false;
    clearCones();
    known.clear();
    // An error about the sequence goes with it.
    state.sequence.error = null;
    requestRender();
    notify();
  }

  /** Re-draw the current sequence's cones (after an imagery filter change). */
  function rerender() {
    if (state.sequence.images.length) renderCones(state.sequence.images);
  }

  function setVisible(visible) {
    if (state.sequence.set) state.sequence.set.show = visible;
    requestRender();
  }

  function destroy() {
    state.sequence.abort?.abort();
    horizon.stop();
    cones = [];
    known.clear();
    const set = state.sequence.set;
    if (set) {
      set.dispose();
      state.sequence.set = null;
    }
    state.sequence.images = [];
    state.sequence.ground = null;
    state.sequence.selectedId = null;
  }

  return {
    ensureCollections,
    select,
    clearSelection,
    rerender,
    setVisible,
    destroy,
  };
}
