import {
  createLineCoverage,
  freshCoverage,
  sequenceIdFromPick,
  nearestOnLinePart,
} from '../../lineCoverage.js';
import { createSequenceCones, thinImages } from '../../sequenceCones.js';
import { passesImageryFilter } from '../../filter.js';
import { NEAREST_RADIUS_M } from '../../policy.js';
import { approxDistanceM } from '../../../../data/approxDistance.js';
import { decodeCoverageTile } from './decode.js';
import { createTileCache } from '../../tileCache.js';
import { createMapillaryViewer } from './viewer.js';
import {
  COLORS,
  COVERAGE_TUNING,
  COVERAGE_ZOOMS,
  KEY_REJECTED_MESSAGE,
  MAPILLARY_CREDIT_HTML,
  MAPILLARY_KEY_ID,
  MAPILLARY_LABEL,
  MAPILLARY_NAME,
  MAPILLARY_PROVIDER_ID,
  MAPILLARY_SOURCE_METHODS,
  PHOTO_PIXEL_SIZE,
  PICK_PREFIX,
  photoFromPick,
  photoPickId,
  RATE_LIMITED_MESSAGE,
} from './policy.js';

/** Normalize a graph image record into the shape the cones use. */
function normalizeSequenceImage(record) {
  const coordinates = record?.geometry?.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length < 2) return null;
  return {
    id: String(record.id),
    lon: Number(coordinates[0]),
    lat: Number(coordinates[1]),
    compassAngle: Number(record.compass_angle) || 0,
    capturedAt: Number(record.captured_at) || 0,
    isPano: record.is_pano === true,
  };
}

/** Per-provider mutable state; coverage and cones share it. */
function createProviderState(context) {
  return {
    context,
    services: context.services,
    viewer: null,
    coverage: freshCoverage(),
    sequence: {
      selectedId: null,
      images: [],
      ground: null,
      set: null,
      loading: false,
      /** Why the selected sequence's images could not load, until it goes. */
      error: null,
      abort: null,
    },
  };
}

/**
 * The Mapillary provider: coverage lines from vector tiles, photo dots at
 * street zoom, image cones from the Graph API and the MapillaryJS viewer. A
 * click on a dot opens its photo; a click on the map opens the nearest photo.
 * @param {{source: object, photoViewer?: object}} options  `source` is
 *   source.js or a stand-in; `photoViewer` stands in for the viewer adapter.
 * @returns {import('../../registry.js').StreetLevelProvider}
 */
export function createMapillaryProvider({ source, photoViewer = null }) {
  if (
    !MAPILLARY_SOURCE_METHODS.every(
      (method) => typeof source?.[method] === 'function',
    )
  )
    throw new TypeError('A Mapillary source is required');

  return Object.freeze({
    id: MAPILLARY_PROVIDER_ID,
    name: MAPILLARY_NAME,
    label: MAPILLARY_LABEL,
    requiresKeyId: MAPILLARY_KEY_ID,
    /**
     * A token the server holds, or a Graph proxy that adds one. This app's
     * own Graph route does not count: it is there with or without a token.
     */
    keyReady: () =>
      source.hasToken?.() !== false ||
      (typeof source.hasGraphProxy === 'function'
        ? source.hasGraphProxy()
        : Boolean(source.graphEndpoint)),
    pickPrefix: PICK_PREFIX.root,
    coverageLabel: Object.freeze({
      noun: 'sequences',
      action: 'click a line for its nearest photo',
    }),
    colors: COLORS,
    credit: Object.freeze({ html: MAPILLARY_CREDIT_HTML }),
    // A click on the map at street zoom opens the nearest photo (groundClick.js).
    // Not `groundClick`, which means a provider with no coverage at all.
    openOnGroundClick: true,

    create(context) {
      const state = createProviderState(context);
      const parts = {};
      // The cone display is thinned. Keep its one bounded Graph read for line picks.
      let selectedRecords = null;
      // Decoded tiles, kept a while: panning back, or across a zoom band and
      // back, neither fetches nor decodes them again.
      const coverageTiles = createTileCache({
        load: async (tile, { signal }) =>
          decodeCoverageTile(
            await source.getTile('coverage', tile.z, tile.x, tile.y, {
              signal,
            }),
            tile,
          ),
      });

      parts.coverage = createLineCoverage({
        state,
        fetchTile: (tile, options) => coverageTiles.get(tile, options),
        zooms: COVERAGE_ZOOMS,
        colors: COLORS,
        pickPrefix: PICK_PREFIX.sequence,
        renderKey: 'mapillary-coverage',
        tuning: COVERAGE_TUNING,
        photos: { pickId: photoPickId, pixelSize: PHOTO_PIXEL_SIZE },
        messages: {
          keyRejected: KEY_REJECTED_MESSAGE,
          rateLimited: RATE_LIMITED_MESSAGE,
        },
      });
      parts.sequences = createSequenceCones({
        state,
        async loadImages(sequenceId, { signal }) {
          selectedRecords = source.getSequenceImages(sequenceId, { signal });
          const records = await selectedRecords;
          const images = records
            .map(normalizeSequenceImage)
            .filter(Boolean)
            .sort((a, b) => a.capturedAt - b.capturedAt);
          return thinImages(images);
        },
        colors: COLORS,
        pickPrefix: PICK_PREFIX.image,
        spriteId: 'street-level:mapillary-cones',
        renderKey: 'mapillary-sequence',
        onHighlight: (sequenceId) => parts.coverage.highlight(sequenceId),
      });

      return {
        /** Coverage waits for the answer: no tile requests without a key. */
        async status({ signal } = {}) {
          let configured;
          try {
            configured =
              (await source.getStatus({ signal }))?.configured === true;
          } catch {
            configured = source.hasToken?.() === true;
          }
          parts.coverage.setKeyStatus(configured);
          return { configured };
        },

        init(viewer) {
          state.viewer = viewer;
          parts.sequences.ensureCollections(viewer);
          parts.sequences.setVisible(false);
        },

        activate(viewer) {
          state.viewer = viewer;
          parts.sequences.setVisible(true);
          parts.coverage.attach(viewer);
        },

        /** Clear lines and cones, forget refusals. */
        deactivate() {
          parts.coverage.detach();
          parts.coverage.clear();
          parts.coverage.unblock();
          selectedRecords = null;
          parts.sequences.clearSelection();
          parts.sequences.setVisible(false);
          // Off: decoded tiles go (a z14 tile with its photos is several MB decoded).
          coverageTiles.clear();
        },

        destroy() {
          parts.coverage.detach();
          parts.coverage.clear();
          coverageTiles.clear();
          selectedRecords = null;
          parts.sequences.destroy();
        },

        /** The filter changed: redraw. Each draw reads it from the context. */
        setFilter() {
          parts.coverage.rebuild();
          parts.sequences.rerender();
        },

        /** World coverage cells, or `{configured: false}` without a server token. */
        overview: ({ signal } = {}) => source.getOverview({ signal }),

        coverageStats: () => parts.coverage.stats(),
        coverageNear: (point, radiusKm, rect, clip) =>
          parts.coverage.linesNear(point, radiusKm, rect, clip),

        /**
         * A line draws its sequence's cones and opens that sequence's image
         * nearest the click; a cone opens its image; a photo dot draws its
         * sequence's cones and opens its own image.
         */
        handlePick(pickId, { groundPoint, linePart } = {}) {
          // A dot acts as a line click would (its sequence is selected), then
          // opens its own photo.
          const photo = photoFromPick(pickId);
          if (photo) {
            if (photo.sequenceId) parts.sequences.select(photo.sequenceId);
            context.actions.openImage(photo.imageId, { frame: false });
            return true;
          }
          if (pickId.startsWith(PICK_PREFIX.image)) {
            context.actions.openImage(pickId.slice(PICK_PREFIX.image.length));
            return true;
          }
          const sequenceId = sequenceIdFromPick(pickId, PICK_PREFIX.sequence);
          if (!sequenceId) return false;
          parts.sequences.select(sequenceId);
          const point = nearestOnLinePart(groundPoint?.(), linePart);
          // No ground under the click (the sky beyond a line): nothing to open.
          if (point) context.actions.openNearest(point, sequenceId);
          else context.actions.cancelNearest();
          return true;
        },

        selectSequence: (sequenceId) => parts.sequences.select(sequenceId),
        clearSequence() {
          selectedRecords = null;
          parts.sequences.clearSelection();
        },
        sequenceStats: () => ({
          selectedId: state.sequence.selectedId,
          images: state.sequence.images.length,
          loading: state.sequence.loading,
          error: state.sequence.error,
        }),

        /**
         * The nearest image that passes the imagery filter, or null. After a
         * click on a line, or for a Nearby line row, that line's sequence
         * wins when it has an eligible image in range. The core aborts
         * `signal` once a newer request overtakes it.
         */
        async nearestImage({ lat, lon }, { signal, sequenceId = null } = {}) {
          // A click on the map: the nearest photo dot already drawn, with no
          // lookup; the Graph search only where none is drawn within range.
          if (!sequenceId) {
            const drawn = parts.coverage.photoNear(
              { lat, lon },
              NEAREST_RADIUS_M,
            );
            if (drawn) return drawn.image.id;
          }
          const selected =
            sequenceId === state.sequence.selectedId ? selectedRecords : null;
          const images = await source.nearestImages({ lat, lon }, { signal });
          const metres = (record) => {
            const [lon2, lat2] = (record.computed_geometry || record.geometry)
              ?.coordinates || [NaN, NaN];
            const d = approxDistanceM({ lon, lat }, { lon: lon2, lat: lat2 });
            return Number.isFinite(d) ? d : Infinity;
          };
          const eligible = (record, filter) =>
            passesImageryFilter(
              {
                isPano: record.is_pano === true,
                capturedAt: Number(record.captured_at) || 0,
              },
              filter,
            );
          const area = [...images].sort((a, b) => metres(a) - metres(b));
          const own = (record) =>
            String(record.sequence) === String(sequenceId);
          let filter = context.getFilter();
          let hit =
            sequenceId &&
            area.find((record) => own(record) && eligible(record, filter));
          if (sequenceId && !hit) {
            signal?.throwIfAborted();
            let records = [];
            try {
              records = await (selected ||
                source.getSequenceImages(sequenceId, { signal }));
            } catch {
              // A failed supplemental read still leaves the area answer available.
            }
            signal?.throwIfAborted();
            filter = context.getFilter();
            hit = area.find(
              (record) => own(record) && eligible(record, filter),
            );
            if (!hit) {
              let best = Infinity;
              for (const record of records) {
                if (!eligible(record, filter)) continue;
                const distance = metres(record);
                if (distance <= NEAREST_RADIUS_M && distance < best) {
                  best = distance;
                  hit = record;
                }
              }
            }
          }
          hit ||= area.find((record) => eligible(record, filter));
          return hit ? String(hit.id) : null;
        },

        viewer:
          photoViewer ||
          createMapillaryViewer({ source, render: context.services?.render }),
      };
    },
  });
}
