import {
  LINE_CLICK_HINT,
  createLineCoverage,
  freshCoverage,
} from '../../lineCoverage.js';
import { createTileCache } from '../../tileCache.js';
import { createLru } from '../../../../data/lru.js';
import { createSequenceCones, thinImages } from '../../sequenceCones.js';
import { approxDistanceM } from '../../../../data/approxDistance.js';
import {
  chainSegments,
  maskedSegments,
  readMaskImage,
  tileSegments,
} from './decode.js';
import { createKartaViewSource } from './source.js';
import { createKartaViewViewer } from './viewer.js';
import { msg } from '../../../../i18n/index.js';
import {
  ARCHIVED_MESSAGE,
  COLORS,
  COVERAGE_NOUN,
  CITY_PROBE_RADIUS_M,
  COVERAGE_TUNING,
  COVERAGE_ZOOMS,
  FILTERED_OUT_MESSAGE,
  KARTAVIEW_CREDIT_HTML,
  KARTAVIEW_LABEL,
  KARTAVIEW_NAME,
  KARTAVIEW_PROVIDER_ID,
  NEAREST_PROBES,
  NEAREST_RADIUS_M,
  NO_COVERAGE_HINT,
  PICK_PREFIX,
  RATE_LIMITED_MESSAGE,
  SEQUENCE_PAGE_EDGE,
  SEQUENCE_PAGE_SIZE,
  TOO_HIGH_HINT,
  assignCourses,
  cameraBearing,
  normalizePhoto,
  passesKartaViewFilter,
  tileFilterQuery,
} from './policy.js';

/** Photos kept in memory by id (sequence pages fill it). */
const PHOTO_CACHE_SIZE = 4000;
/** How long a photo whose files were missing stays skipped before it is asked again. */
const GONE_RECHECK_MS = 5 * 60_000;
/** Sequence pages kept in memory. */
const PAGE_CACHE_SIZE = 12;

/** The 1-based page of a sequence that holds `index`, if no photo is missing. */
function pageOf(index) {
  return Math.floor(Math.max(0, index) / SEQUENCE_PAGE_SIZE) + 1;
}

/**
 * KartaView Street Level provider: keyless coverage lines from KartaView's
 * tile API, the photos nearest a clicked line, cones along the photo's
 * sequence, and a flat or 360° viewer with ‹ › along the sequence.
 * @param {{source?: ReturnType<typeof createKartaViewSource>, viewerOptions?: object, readMask?: typeof readMaskImage}} [options]
 * @returns {import('../../registry.js').StreetLevelProvider}
 */
export function createKartaViewProvider({
  source = createKartaViewSource(),
  viewerOptions = {},
  readMask = readMaskImage,
} = {}) {
  return Object.freeze({
    id: KARTAVIEW_PROVIDER_ID,
    name: KARTAVIEW_NAME,
    label: KARTAVIEW_LABEL,
    requiresKeyId: null,
    pickPrefix: PICK_PREFIX.root,
    colors: COLORS,
    // Its own marker, as Street View has: a purple cone that turns with the view.
    marker: Object.freeze({ kind: 'view-cone', color: COLORS.coverage }),
    credit: Object.freeze({ html: KARTAVIEW_CREDIT_HTML }),
    defaultOn: false,
    // 360° / flat and SINCE, as Mapillary: KartaView filters the lines on
    // its server (see tileFilterQuery), the photos by their own record.
    filters: Object.freeze(['pano', 'since']),
    // SINCE is the upload date for KartaView: the panel notes it.
    sinceBasis: 'upload',
    coverageLabel: Object.freeze({
      noun: COVERAGE_NOUN,
      action: LINE_CLICK_HINT,
    }),

    create(context) {
      const state = {
        context,
        services: context.services,
        viewer: null,
        coverage: freshCoverage({ keyless: true }),
        sequence: {
          selectedId: null,
          images: [],
          ground: null,
          set: null,
          loading: false,
          error: null,
          abort: null,
        },
      };
      const photos = createLru(PHOTO_CACHE_SIZE);
      const pages = createLru(PAGE_CACHE_SIZE);
      /** The photo last opened in each sequence: its cones centre on it. */
      const anchors = new Map();
      /** The sequence page the cones were drawn from. */
      let drawnPage = null;

      /** A record as a photo; the one already known keeps its identity (and course). */
      function remember(record) {
        const fresh = normalizePhoto(record);
        if (!fresh) return null;
        const known = photos.get(fresh.id);
        const photo = known ? Object.assign(known, fresh) : fresh;
        photos.set(photo.id, photo);
        return photo;
      }

      async function getPhoto(photoId, { signal } = {}) {
        const cached = photos.get(photoId);
        if (cached) return cached;
        const photo = remember(await source.getPhoto(photoId, { signal }));
        if (!photo)
          throw new Error(msg('KartaView has no position for this photo'));
        return photo;
      }

      /** A page of a sequence's photos, in index order (shared while in flight). */
      function loadPage(sequenceId, page) {
        const key = `${sequenceId}:${page}`;
        let entry = pages.get(key);
        if (!entry) {
          entry = source
            .getSequencePhotos(sequenceId, {
              page,
              itemsPerPage: SEQUENCE_PAGE_SIZE,
            })
            .then(({ photos: records, hasMore }) => {
              const list = assignCourses(
                records
                  .map(remember)
                  .filter(Boolean)
                  .sort(
                    (a, b) => (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0),
                  ),
                approxDistanceM,
              );
              // The open photo may have just learnt which way it looked. The
              // page is good whatever the viewer is doing.
              try {
                viewer.refreshPose?.();
              } catch {
                /* the next pose carries the direction */
              }
              return { page, hasMore, photos: list };
            });
          pages.set(key, entry);
          entry.catch(() => pages.delete(key));
        }
        return entry;
      }

      /**
       * The page holding `photo`. Pages follow photo ids, which only roughly
       * follow the index, and photos go missing, so the page the index
       * suggests is a first guess: step towards the photo until a page holds
       * it, or the pages straddle where it would be.
       */
      async function homePage(photo) {
        let number = pageOf(photo.sequenceIndex ?? 0);
        const index = photo.sequenceIndex ?? 0;
        let page = await loadPage(photo.sequenceId, number);
        if (!page.photos.length && number > 1) {
          // Past the end (many photos deleted): find the last page by halving.
          let low = 1;
          let high = number - 1;
          while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            if ((await loadPage(photo.sequenceId, middle)).photos.length)
              low = middle;
            else high = middle - 1;
          }
          number = low;
        }
        const seen = new Set();
        while (!seen.has(number) && seen.size < 8) {
          seen.add(number);
          page = await loadPage(photo.sequenceId, number);
          if (page.photos.some((p) => p.id === photo.id)) return page;
          const first = page.photos[0]?.sequenceIndex;
          const last = page.photos.at(-1)?.sequenceIndex;
          // Past the last page, or before this page's photos: go back.
          if ((first === undefined || index < first) && number > 1) number--;
          else if (last !== undefined && index > last && page.hasMore) number++;
          else break;
        }
        return page;
      }

      /**
       * The photos around `photo` in index order: its page, plus a
       * neighbour page when it sits near an edge (pages overlap in index).
       * @returns {Promise<{home: number, photos: Array<object>}>}
       */
      async function windowOf(photo) {
        const home = await homePage(photo);
        const list = home.photos;
        const found = list.findIndex((p) => p.id === photo.id);
        // A photo no page lists sits where its index would.
        const at =
          found !== -1
            ? found
            : list.filter(
                (p) => (p.sequenceIndex ?? 0) < (photo.sequenceIndex ?? 0),
              ).length;
        const parts = [list];
        if (at < SEQUENCE_PAGE_EDGE && home.page > 1)
          parts.push((await loadPage(photo.sequenceId, home.page - 1)).photos);
        if (at >= list.length - SEQUENCE_PAGE_EDGE && home.hasMore)
          parts.push((await loadPage(photo.sequenceId, home.page + 1)).photos);
        if (parts.length === 1) return { home: home.page, photos: list };
        const byId = new Map(parts.flat().map((p) => [p.id, p]));
        return {
          home: home.page,
          photos: [...byId.values()].sort(
            (a, b) => (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0),
          ),
        };
      }

      /**
       * Photo id → whether it can be shown: its large thumbnail or its full
       * photo is there (archived ones have neither). The viewer shows either,
       * so only both missing hides a photo. A KartaView hiccup is asked again
       * next time, and meanwhile the photo is tried; a missing answer is
       * asked again after GONE_RECHECK_MS, as the proxy's "missing" can be
       * a passing fault. A probe is shared, so it runs to its own timeout
       * rather than any one caller's abort.
       */
      const probes = createLru(PHOTO_CACHE_SIZE);
      function showable(photo) {
        const files = [
          ...new Set([photo?.urls?.view, photo?.urls?.full]),
        ].filter(Boolean);
        if (!files.length) return Promise.resolve(false);
        let entry = probes.get(photo.id);
        if (entry?.recheckAt <= Date.now()) entry = null;
        if (!entry) {
          const fresh = { recheckAt: Infinity, probe: null };
          const forget = () => {
            if (probes.get(photo.id) === fresh) probes.delete(photo.id);
          };
          const asks = files.map((url) =>
            source.probeImage(url).catch(() => null),
          );
          // Either file found settles it at once.
          const found = Promise.any(
            asks.map((ask) =>
              ask.then((answer) => (answer === true ? true : Promise.reject())),
            ),
          ).catch(() => null);
          const all = Promise.all(asks).then((answers) => {
            if (answers.includes(true)) return true;
            if (answers.includes(null)) {
              forget();
              return true;
            }
            fresh.recheckAt = Date.now() + GONE_RECHECK_MS;
            return false;
          });
          fresh.probe = Promise.race([found.then((hit) => hit ?? all), all]);
          probes.set(photo.id, fresh);
          entry = fresh;
        }
        return entry.probe;
      }

      // A tile's way segments, kept a while: panning back, or a filter
      // change, asks KartaView nothing more for them.
      const tiles = createTileCache({
        load: async (tile, { signal }) =>
          tileSegments(await source.getTile(tile, { signal })),
      });
      // A filtered tile's mask, by filter and tile.
      const masks = createTileCache({
        load: async ({ query, ...tile }, { signal }) =>
          readMask(await source.getTileMask(tile, query, { signal })),
        keyOf: ({ query, z, x, y }) => `${query}|${z}/${x}/${y}`,
      });
      /** The tile's lines under the filter now: all, or the masked ones. */
      async function fetchTile(tile, options) {
        const query = tileFilterQuery(context.getFilter());
        if (!query) return chainSegments(await tiles.get(tile, options), tile);
        const [segments, mask] = await Promise.all([
          tiles.get(tile, options),
          masks.get({ ...tile, query }, options),
        ]);
        return chainSegments(maskedSegments(segments, mask, tile), tile);
      }
      /** The query the drawn lines were loaded under. */
      let drawnQuery = tileFilterQuery(context.getFilter());

      /**
       * The next showable photo `delta` along the sequence, or null at its
       * end. Archived photos are skipped, a few at most.
       */
      async function step(photo, delta) {
        if (!photo?.sequenceId) return null;
        let from = photo;
        for (let skipped = 0; skipped <= NEAREST_PROBES; skipped++) {
          const { photos: list } = await windowOf(from);
          let at = list.findIndex((p) => p.id === from.id);
          if (at === -1) {
            // Not found anywhere: the nearest index on the right side.
            const index = from.sequenceIndex ?? 0;
            const later = list.findIndex((p) => (p.sequenceIndex ?? 0) > index);
            if (delta > 0 && later === -1) return null;
            at =
              delta > 0
                ? later - 1
                : later === -1
                  ? list.length
                  : list.findIndex((p) => (p.sequenceIndex ?? 0) >= index);
          }
          const next = list[at + delta];
          if (!next) return null;
          if (await showable(next)) return next.id;
          from = next;
        }
        return null;
      }

      const coverage = createLineCoverage({
        state,
        fetchTile,
        zooms: COVERAGE_ZOOMS,
        colors: COLORS,
        pickPrefix: PICK_PREFIX.line,
        renderKey: 'kartaview-coverage',
        tuning: COVERAGE_TUNING,
        messages: { rateLimited: RATE_LIMITED_MESSAGE, tooHigh: TOO_HIGH_HINT },
        // Filtered on the way in (fetchTile): a line has no date to test.
        passes: () => true,
      });
      // Its lines are streets, not drives: a selected drive shows as cones
      // only, so the coverage is never highlighted.

      const cones = createSequenceCones({
        state,
        async loadImages(sequenceId, { signal }) {
          let anchor = anchors.get(sequenceId);
          if (!anchor) return [];
          let window = await windowOf(anchor);
          signal?.throwIfAborted();
          // Another photo of the drive opened while that page loaded (its
          // re-centre found nothing drawn yet): centre on the newest one.
          while (anchors.get(sequenceId) !== anchor) {
            anchor = anchors.get(sequenceId);
            window = await windowOf(anchor);
            signal?.throwIfAborted();
          }
          drawnPage = { sequenceId, page: window.home };
          countPhotos(sequenceId);
          return thinImages(
            window.photos.map((photo) => ({
              id: photo.id,
              lon: photo.lon,
              lat: photo.lat,
              compassAngle: cameraBearing(photo) ?? 0,
              capturedAt: photo.capturedAt ?? 0,
              uploadedAt: photo.uploadedAt,
              isPano: photo.isPano,
            })),
          );
        },
        colors: COLORS,
        pickPrefix: PICK_PREFIX.image,
        spriteId: 'street-level:kartaview-cones',
        renderKey: 'kartaview-sequence',
        // By projection and upload date, as the lines.
        passes: passesKartaViewFilter,
      });

      /** Sequence id → its photo count from KartaView (asked once). */
      const counts = new Map();
      function countPhotos(sequenceId) {
        if (counts.has(sequenceId)) return;
        counts.set(sequenceId, undefined);
        source.getSequenceCount(sequenceId).then(
          (count) => {
            if (count === null) counts.delete(sequenceId);
            else {
              counts.set(sequenceId, count);
              context.notify();
            }
          },
          () => counts.delete(sequenceId),
        );
      }

      /** ‹ › open through the core (loading, errors, cones), camera still. */
      function openStepped(photoId) {
        return context.actions.openImage(photoId, {
          frame: false,
          request: false,
        });
      }

      /**
       * The cones show one page of a sequence: once a photo of the selected
       * sequence opens on another page (‹ ›, a cone, a line), re-centre them.
       */
      async function recentreCones(photo) {
        if (!photo?.sequenceId) return;
        if (state.sequence.selectedId !== photo.sequenceId) return;
        const drawn = drawnPage;
        if (drawn?.sequenceId !== photo.sequenceId) return;
        const window = await windowOf(photo).catch(() => null);
        // Still the drawn page and the latest photo once the page is in.
        if (
          window &&
          drawnPage === drawn &&
          window.home !== drawn.page &&
          anchors.get(photo.sequenceId) === photo
        )
          cones.select(photo.sequenceId, { force: true });
      }

      const viewer = createKartaViewViewer({
        getPhoto: async (photoId, options) => {
          const photo = await getPhoto(photoId, options);
          if (photo.sequenceId) anchors.set(photo.sequenceId, photo);
          return photo;
        },
        step,
        onStep: openStepped,
        onShown: recentreCones,
        // After a GPU reset the same photo is drawn again by the viewer
        // itself: going through the core would cancel a lookup the user
        // started. A failure still shows.
        onReopen: (photoId) =>
          viewer
            .open(photoId)
            .catch((error) =>
              context.actions.reportError(
                error?.message ||
                  msg('The KartaView photo could not be loaded'),
                photoId,
              ),
            ),
        // Esc in the viewer clears the selected drive, as the panel says.
        onEscape: () => {
          if (!state.sequence.selectedId) return false;
          cones.clearSelection();
          drawnPage = null;
          return true;
        },
        render: context.services?.render,
        ...viewerOptions,
      });

      /** The nearest showable photo of `records` within `radius` of `point` under `filter`; how many passed and how many the filter dropped. */
      async function nearestShowable(records, point, { radius, filter, keep }) {
        const near = [];
        let filteredOut = 0;
        for (const record of records) {
          const photo = keep(record);
          if (!photo?.urls?.view) continue;
          const metres = approxDistanceM(point, photo);
          if (metres > radius) continue;
          if (!passesKartaViewFilter(photo, filter)) filteredOut++;
          else near.push({ photo, metres });
        }
        near.sort((a, b) => a.metres - b.metres);
        // Archived photos (409) and file-less records do not count. Probed
        // side by side (photo storage is not the API host): the nearest one
        // that answers wins.
        const candidates = near.slice(0, NEAREST_PROBES);
        const answers = await Promise.all(
          candidates.map(({ photo }) => showable(photo)),
        );
        return {
          hit: candidates.find((_, i) => answers[i])?.photo ?? null,
          near: near.length,
          filteredOut,
        };
      }

      return {
        async status() {
          return { configured: true };
        },

        /** Whether a photo that passes the filter and can be shown lies within CITY_PROBE_RADIUS_M of a point: the position of a picture that confirms it, or false. */
        async hasImageryNear({ lat, lon }, { signal } = {}) {
          const filter = context.getFilter();
          const records = await source.nearestPhotos(
            { lat, lon, filter, radius: CITY_PROBE_RADIUS_M },
            { signal, cityProbe: true },
          );
          const { hit } = await nearestShowable(
            records,
            { lat, lon },
            {
              radius: CITY_PROBE_RADIUS_M,
              filter,
              keep: normalizePhoto,
            },
          );
          return hit ? { lat: hit.lat, lon: hit.lon } : false;
        },

        init(cesiumViewer) {
          state.viewer = cesiumViewer;
          cones.ensureCollections(cesiumViewer);
          cones.setVisible(false);
        },

        activate(cesiumViewer) {
          state.viewer = cesiumViewer;
          cones.setVisible(true);
          coverage.attach(cesiumViewer);
        },

        deactivate() {
          coverage.detach();
          coverage.clear();
          coverage.unblock();
          cones.clearSelection();
          cones.setVisible(false);
          drawnPage = null;
          // Tens of MB of decoded lines are not kept for a source left off.
          tiles.clear();
          masks.clear();
        },

        destroy() {
          coverage.detach();
          coverage.clear();
          coverage.unblock();
          cones.destroy();
          tiles.clear();
          masks.clear();
        },

        /**
         * The filter changed: the lines come from KartaView again under it
         * (cleared until they come), the cones are drawn again.
         */
        setFilter() {
          const query = tileFilterQuery(context.getFilter());
          if (query !== drawnQuery) {
            drawnQuery = query;
            coverage.reload();
          }
          cones.rerender();
        },

        coverageNear: (point, radiusKm, rect, clip) =>
          coverage.linesNear(point, radiusKm, rect, clip),

        /** Keyless; an empty view that has loaded says there is nothing here. */
        coverageStats() {
          const stats = coverage.stats();
          const empty =
            state.coverage.zoom !== null &&
            !stats.loading &&
            stats.count === 0 &&
            !stats.error;
          return {
            ...stats,
            hint: stats.hint || (empty ? NO_COVERAGE_HINT : ''),
          };
        },

        /** A line opens the photo nearest the click; a cone opens its photo. */
        handlePick(pickId, { groundPoint } = {}) {
          if (pickId.startsWith(PICK_PREFIX.image)) {
            context.actions.openImage(pickId.slice(PICK_PREFIX.image.length));
            return true;
          }
          if (pickId.startsWith(PICK_PREFIX.line)) {
            const point = groundPoint?.();
            if (point) context.actions.openNearest(point);
            return true;
          }
          return false;
        },

        // Always loaded afresh: the cones show the page of the photo open now.
        selectSequence: (sequenceId) =>
          cones.select(sequenceId, { force: true }),
        clearSequence: () => {
          cones.clearSelection();
          drawnPage = null;
        },
        // The drive's own count, not the thinned page of it the cones show.
        sequenceStats: () => ({
          selectedId: state.sequence.selectedId,
          images:
            counts.get(state.sequence.selectedId) ??
            state.sequence.images.length,
          loading: state.sequence.loading,
          error: state.sequence.error,
        }),

        /**
         * The nearest photo within the search radius that can be shown, or
         * null. Many photos are archived (their files answer 409) or have no
         * file at all, so the nearest few are tried in turn.
         */
        async nearestImage({ lat, lon }, { signal } = {}) {
          const filter = context.getFilter();
          const records = await source.nearestPhotos(
            { lat, lon, filter },
            { signal },
          );
          const { hit, near, filteredOut } = await nearestShowable(
            records,
            { lat, lon },
            { radius: NEAREST_RADIUS_M, filter, keep: remember },
          );
          if (hit) return hit.id;
          if (near) throw new Error(ARCHIVED_MESSAGE);
          if (filteredOut) throw new Error(FILTERED_OUT_MESSAGE);
          return null;
        },

        viewer,
      };
    },
  });
}
