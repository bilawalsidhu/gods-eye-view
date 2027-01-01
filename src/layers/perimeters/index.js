import { fromDegrees } from '../../geo/ellipsoid.js';
import { isGeoPoint } from '../../geoDistance.js';
import {
  drawCapabilitiesOf,
  drawOf,
  findCamera,
} from '../../render/rendererOf.js';
import {
  PERIMETER_LABEL_ID_PREFIX,
  PERIMETER_LABEL_SOURCE_ID,
  PERIMETER_OVERLAY_SOURCE_ID,
  buildFireLabel,
  buildIncidentCard,
  titleCase,
} from './cards.js';
import {
  PERIMETER_LABEL_RANGE_M,
  PERIMETER_LEGEND,
  createPerimeterDrawing,
  perimeterLabelGapPx,
} from './drawing.js';
import {
  findInciwebLinks,
  inciwebNodeId,
  isCurrentPublication,
} from './inciweb.js';
import { msg, onLocaleChange, t } from '../../i18n/index.js';
import { isTrackingSelectionGesture } from '../../data/trackingClickGesture.js';
import { inputFor as defaultInputFor } from '../../input/dispatcher.js';
import { INFONA_ESTIMATE_COLOR, knownAt } from './records.js';
export {
  normalizeFirePerimeterSnapshot,
  perimeterAnchorDegrees,
} from './records.js';
import { analystRecordLimit } from '../../data/analystRecordLimit.js';
import {
  MAX_SOURCE_COHORT_LIMIT,
  SELECTED_CARD_SOURCE_OPTIONS,
} from '../../overlays/worldOverlayTokens.js';
export { createWfigsPerimeterSource } from './source.js';
export * from './cards.js';
export * from './inciweb.js';
export {
  PERIMETER_LEGEND,
  PERIMETER_LABEL_RANGE_M,
  PERIMETER_MARKER_FLOOR_M,
  PERIMETER_MARKER_CEIL_M,
  PERIMETER_MARKER_SCALE_BY_DISTANCE,
  PERIMETER_MARKER_PICK_PROXY,
  perimeterMarkerHandoffM,
  perimeterLabelGapPx,
} from './drawing.js';

const validAnchor = (anchor) =>
  Number.isFinite(anchor?.lon) && Number.isFinite(anchor?.lat);

/**
 * The draw sets the perimeters are drawn in start with this; each layer has
 * its own (`fire-perimeters:1:…`), so several can share a renderer. Picks
 * name them as `Hit.set`.
 */
const PERIMETER_SET_PREFIX = 'fire-perimeters';
let instances = 0;

// A piece id with a lone UTF-16 surrogate cannot be URI-encoded into its
// items' ids: such a piece counts as one without an id.
const LONE_SURROGATE = /\p{Surrogate}/u;

/** The most name labels shown at once, the biggest fires in view. */
const LABEL_LIMIT = 64;

/** Whether `lon, lat` lies in `rect` (degrees; west > east crosses 180°). */
const inRect = ({ lon, lat }, rect) =>
  lat >= rect.south &&
  lat <= rect.north &&
  (rect.west <= rect.east
    ? lon >= rect.west && lon <= rect.east
    : lon >= rect.west || lon <= rect.east);
// The InciWeb catalog changes on the order of days; refreshing it on the
// 5-minute perimeter cadence would hammer a public .gov endpoint for ~200 KB
// of near-identical bytes.
const INCIWEB_INDEX_TTL_MS = 6 * 3600000;

/**
 * Own one fire-perimeter display, its refresh lifecycle, and click selection.
 * Each fire draws as one fill with a bright edge over a dark halo; from far
 * off, as a centered thermal perimeter contour glow sized by its acres that
 * shrinks gently at orbital distances and fades out as the real outline takes
 * over (`perimeterMarkerHandoffM`), named at middle zoom
 * (`PERIMETER_LABEL_RANGE_M`).
 *
 * `source.getSnapshot({signal})` resolves to the snapshot the layer draws
 * (records.js `firePerimeterSnapshot` builds it from WFIGS):
 * - `at`: the moment shown, epoch ms, or null for now. The card's ages count
 *   from it.
 * - `fetchedAt` (epoch ms or null) and `stale`: a stale snapshot is dated by
 *   its `fetchedAt`.
 * - `revision`: for a snapshot drawn whole (see `pieces[].id`), a string
 *   that changes whenever any piece does. Such a snapshot without a string
 *   revision is redrawn on every read.
 * - `note`: text the layer row shows with the legend, or null.
 * - `fires`: `id` (string), `anchor` (`{lon, lat}` degrees, where the card
 *   stands), `lastGrowthTime` (epoch ms or null) and
 *   the card facts (`name`, `acres`, `containedPct`, `state`,
 *   `discoveredTime`, `updatedTime`, …). A fire without an id or anchor is
 *   dropped. A fire may have no pieces: it keeps its card, marker, label and
 *   legend count.
 *   Optional `analystPoint` (`{lon, lat}` degrees): where an analyst query
 *   over a fixed scope (a region, a resolved or drawn area, an annotation, a
 *   radius around a given place) places the fire, for a source whose
 *   `anchor` follows the camera. In view and around the pointer, the card,
 *   Context and Nearby use the anchor, where the fire is drawn; so does a
 *   fixed scope without a valid point.
 * - `pieces`: `fireId` (a listed fire's id; any other piece is dropped),
 *   `born` (epoch ms or null; not drawn), `polygons` (each
 *   `[outer, ...holes]`, rings of `[lon, lat]`) and `outline` (lines of
 *   `[lon, lat]` drawn as the fire's edge, apart from the fill, so a piece
 *   cut from a larger area has no line along the cut); a polygon with a ring,
 *   or a line, with a point that is not a number in longitude [-180, 180]
 *   and latitude [-90, 90] is not drawn.
 *   Where a piece's line runs along another piece's ring of its fire (newer
 *   growth cut from the area around it), it runs inside the fire and is not
 *   drawn (edges.js).
 *   Optional `id`: a string, unique among its fire's pieces, that the
 *   source changes with any edit of the piece's `polygons` or `outline`; a
 *   new `revision` alone does not redraw a piece with an id. With an id on
 *   every piece, a read redraws only the fills added or removed since the
 *   last, and the edges of their fires. A piece without an id, or with an
 *   id repeated within its fire or holding a lone UTF-16 surrogate, has the
 *   snapshot drawn whole.
 *
 * Optional `source.analystFields`, read once when the layer is created, lists
 * the analyst fields (voice/layerManifest.js) its fires carry. Queries refuse
 * other manifest fields. Without the list, every field counts as carried.
 *
 * When to read again (a timeline, the camera) is the host's call, through
 * the manager's `refreshLayer`. Given a Cesium viewer with no renderer bound,
 * the caller loads the package's `./render/cesium/unbound` export first.
 */
export function createFirePerimetersLayer({
  source,
  overlayHost = null,
  inputFor = defaultInputFor,
  picking = null,
  inciwebSource = null,
  inciwebPublications = null,
  openExternal = null,
  openContextCard = null,
} = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('Fire perimeters require a snapshot source');
  const analystFields = Array.isArray(source.analystFields)
    ? source.analystFields
    : null;
  let _viewer = null;
  let _request = null;
  let _linkRequest = null;
  // The revision, and the fires drawn, the sets show when drawn whole (null
  // on the id path).
  let _drawnKey = null;
  let _draw = null;
  let _setPrefix = null;
  let _drawing = null;
  // Whether the last read drew pieces by id (true) or whole (false). An empty
  // snapshot stays in that mode. Null on startup or after an interrupted draw.
  let _byPieceId = null;
  let _lastUpdate = null;
  // The moment the snapshot shows (null: now), and the source's legend note.
  let _at = null;
  let _sourceHasInfona = false;
  let _note = null;
  // The proxy's last snapshot, served while WFIGS is unreachable.
  let _stale = false;
  let _lastError = null;
  let _enabled = false;
  let _clickSubscription = null;
  let _selectedId = null;
  let _selectedLink = null;
  let _selectedCardId = null;
  let _inciwebIndex = [];
  let _indexFetchedAt = 0;
  let _indexFetchInFlight = false;
  let _fireById = new Map();
  let _offLocale = null;
  let _offCamera = null;
  /** Each fire's polygons, from all its pieces, for its card's outline. */
  let _areaByFire = new Map();
  const shownAt = () => _at ?? Date.now();
  const _linkPublications = new Map();
  // Retry failed pages on reselection or when a read finds the card linkless.
  const _linkFailures = new Set();
  function abortLinkVerification() {
    _linkRequest?.controller.abort();
    _linkRequest = null;
  }

  function resetSelection() {
    abortLinkVerification();
    _linkFailures.clear();
    _selectedId = null;
    _selectedLink = null;
    _selectedCardId = null;
  }

  const canSelect = () => overlayHost && inputFor && picking;

  /**
   * Refresh the InciWeb catalog off the render path: a hanging or failed
   * fetch only costs the link line, never the perimeter refresh — the
   * catalog is consumed solely by the selected card.
   */
  function refreshInciwebIndex(signal) {
    if (!inciwebSource || _indexFetchInFlight) return;
    if (Date.now() - _indexFetchedAt < INCIWEB_INDEX_TTL_MS) return;
    _indexFetchInFlight = true;
    inciwebSource
      .getIndex({ signal })
      .then((rows) => {
        if (signal.aborted || !_enabled || !Array.isArray(rows)) return;
        _inciwebIndex = rows;
        _indexFetchedAt = Date.now();
        if (_selectedId) publishSelectedCard();
      })
      .catch(() => {
        // Catalog unavailable — cards stay linkless until the next attempt.
      })
      .finally(() => {
        _indexFetchInFlight = false;
      });
  }

  /**
   * Verify that a matched publication describes the current incident, not
   * an archived same-name fire — the catalog is all-time. Async: the card
   * republishes with the link once (and only if) the check passes.
   */
  function verifyLink(link, row) {
    const id = inciwebNodeId(link);
    if (!id || !inciwebPublications || _linkRequest?.link === link) return;
    abortLinkVerification();
    const request = { link, controller: new AbortController() };
    _linkRequest = request;
    const { signal } = request.controller;
    inciwebPublications
      .getPublication(id, { signal })
      .then((publication) => {
        if (signal.aborted || _linkRequest !== request || !_enabled) return;
        _linkPublications.set(link, publication ?? {});
        if (_selectedId === row.id) publishSelectedCard();
      })
      .catch(() => {
        if (signal.aborted || _linkRequest !== request || !_enabled) return;
        _linkFailures.add(link);
        if (_selectedId === row.id) publishSelectedCard();
      })
      .finally(() => {
        if (_linkRequest === request) _linkRequest = null;
      });
  }

  function isCurrentLink(publication, row) {
    if (
      _at !== null &&
      !(Number.isFinite(publication.createdMs) && publication.createdMs <= _at)
    )
      return false;
    return isCurrentPublication(publication, {
      discoveredTime: row.discoveredTime,
      nowMs: shownAt(),
    });
  }

  /**
   * The current page among verified candidates: the one whose incident began
   * nearest the fire's discovery, else (no discovery date) the newest.
   */
  function chooseLink(links, row) {
    let best = null;
    let bestGap = Infinity;
    for (const link of links) {
      const publication = _linkPublications.get(link);
      if (!publication || !isCurrentLink(publication, row)) continue;
      const gap = Number.isFinite(row.discoveredTime)
        ? Math.abs(publication.createdMs - row.discoveredTime)
        : 0;
      if (best === null || gap < bestGap) {
        best = link;
        bestGap = gap;
      }
    }
    return best;
  }

  /**
   * Name labels for every fire, biggest first, the selected one's card
   * standing in for its label; the overlay shows at most `LABEL_LIMIT` at
   * once, the biggest in view. With more fires than the host keeps
   * (`MAX_SOURCE_COHORT_LIMIT`), those in view go first, and the labels are
   * published again when the camera stops.
   */
  function publishLabels() {
    if (!overlayHost) return;
    let rows = [..._fireById.values()]
      .filter(({ id }) => id !== _selectedId)
      .sort((a, b) => (b.acres || 0) - (a.acres || 0));
    if (rows.length > MAX_SOURCE_COHORT_LIMIT) {
      const rect = findCamera(_viewer)?.viewRectangle() ?? null;
      if (rect)
        rows = [
          ...rows.filter((row) => inRect(row.anchor, rect)),
          ...rows.filter((row) => !inRect(row.anchor, rect)),
        ];
      rows = rows.slice(0, MAX_SOURCE_COHORT_LIMIT);
    }
    const entries = rows.map((row) => {
      const entry = {
        ...buildFireLabel(row, {
          // Clear of the centered thermal contour it stands over.
          gapPx: perimeterLabelGapPx(row.acres),
          range: PERIMETER_LABEL_RANGE_M,
        }),
        position: fromDegrees(row.anchor.lon, row.anchor.lat),
      };
      if (canSelect())
        entry.activate = () => {
          selectFire(row.id);
          return true;
        };
      else entry.interactive = false;
      return entry;
    });
    overlayHost.setEntries(PERIMETER_LABEL_SOURCE_ID, entries, {
      cohortLimit: Math.max(1, entries.length),
      collisionCapacity: LABEL_LIMIT,
      maxVisible: LABEL_LIMIT,
      moving: false,
    });
  }

  function selectFire(id) {
    abortLinkVerification();
    _linkFailures.clear();
    _selectedId = id;
    publishSelectedCard();
  }

  function publishSelectedCard() {
    publishLabels();
    if (!canSelect()) return;
    const row = _selectedId ? _fireById.get(_selectedId) : null;
    if (!row) {
      resetSelection();
      overlayHost.setEntries(
        PERIMETER_OVERLAY_SOURCE_ID,
        [],
        SELECTED_CARD_SOURCE_OPTIONS,
      );
      return;
    }
    // Live, the newest same-name page stands for the incident. A past `at`
    // checks each own-name page, since the newest may postdate it, and the
    // complex's pages only when none of those is current.
    const groups =
      row.geometryKind === 'estimated-active-fire-area'
        ? []
        : _at === null
          ? [findInciwebLinks(_inciwebIndex, row).slice(0, 1)]
          : [
              findInciwebLinks(_inciwebIndex, {
                name: row.name,
                state: row.state,
              }),
              findInciwebLinks(_inciwebIndex, {
                name: row.complexName,
                state: row.state,
              }),
            ];
    _selectedLink = null;
    for (const links of groups) {
      const unverified = links.find(
        (link) => !_linkPublications.has(link) && !_linkFailures.has(link),
      );
      if (unverified) {
        verifyLink(unverified, row);
        break;
      }
      _selectedLink = chooseLink(links, row);
      if (_selectedLink) break;
    }
    const card = {
      ...buildIncidentCard(row, shownAt(), { link: _selectedLink }),
      position: fromDegrees(row.anchor.lon, row.anchor.lat),
    };
    if (!openExternal) card.interactive = false;
    if (_selectedLink && openExternal) {
      const link = _selectedLink;
      // Keyboard/assistive activation mirrors the pointer click-through.
      card.activate = () => {
        openExternal(link);
        return true;
      };
    }
    _selectedCardId = card.id;
    overlayHost.setEntries(
      PERIMETER_OVERLAY_SOURCE_ID,
      [card],
      SELECTED_CARD_SOURCE_OPTIONS,
    );
  }

  /**
   * The incident a click's draw hit (`Hit`, query.d.ts) belongs to, by its
   * `meta.fireId` and this layer's set prefix, if still in the snapshot.
   * A replaced set or item still counts: Cesium draws and picks the old
   * ground primitives until the new ones are ready.
   */
  function pickedIncidentId(hit) {
    if (!hit || hit.surface || !hit.set?.startsWith(`${_setPrefix}:`))
      return null;
    const incidentId = hit.meta?.fireId;
    return typeof incidentId === 'string' && _fireById.has(incidentId)
      ? incidentId
      : null;
  }

  function installClickHandler() {
    if (!canSelect() || _clickSubscription || !_viewer) return;
    // Deliberately NOT registered in the pick-ownership registry: sibling
    // layers yield to owned picks before their own overlay-card hit-tests,
    // so claiming these large ground polygons would make FIRMS/vessel/CCTV
    // cards inert anywhere over a perimeter. Unowned, our picks read as
    // "empty space" to siblings — the pre-existing behavior for the globe.
    _clickSubscription = inputFor(_viewer).onClick((event) => {
      // A click on the incident card itself opens its InciWeb page (when the
      // incident has one) and never disturbs the selection.
      // The card or label painted on top takes the click, read once per
      // click so every layer agrees: this area's shapes are background to
      // another layer's card or label painted over them.
      const cardHit = picking.clickCard?.(event) ?? null;
      if (cardHit) {
        // A fire's name label selects it.
        const entryId = String(cardHit.entryId);
        const labelled =
          cardHit.sourceId === PERIMETER_LABEL_SOURCE_ID &&
          entryId.startsWith(PERIMETER_LABEL_ID_PREFIX) &&
          entryId.slice(PERIMETER_LABEL_ID_PREFIX.length);
        if (labelled && _fireById.has(labelled)) selectFire(labelled);
        else if (
          cardHit.sourceId === PERIMETER_OVERLAY_SOURCE_ID &&
          cardHit.entryId === _selectedCardId &&
          _selectedLink &&
          openExternal
        )
          openExternal(_selectedLink);
        return;
      }
      const picked = event.topHit;
      const incidentId = picked ? pickedIncidentId(event.drawHit) : null;
      if (incidentId) {
        // A camera drag that ends near its start is not a selection.
        if (!isTrackingSelectionGesture(event.gesture)) return;
        selectFire(incidentId);
        openContextCard?.({ layerId: layer.id, id: incidentId });
        return;
      }
      // A pick that belongs to a sibling layer (e.g. an aircraft) is not
      // "empty space" — leave the selection alone and let that layer handle it.
      if (picked) {
        const pickId = picking.resolvePickId(picked);
        if (pickId && picking.isOwnedByOtherLayer(layer.id, pickId)) return;
      }
      if (_selectedId) {
        _selectedId = null;
        publishSelectedCard();
      }
    });
  }

  function removeClickHandler() {
    _clickSubscription?.();
    _clickSubscription = null;
  }

  function clearSelection() {
    resetSelection();
    if (overlayHost)
      for (const id of [
        PERIMETER_OVERLAY_SOURCE_ID,
        PERIMETER_LABEL_SOURCE_ID,
      ]) {
        overlayHost.clearSource(id);
        overlayHost.setVisible?.(id, false);
      }
  }

  const layer = {
    id: 'fire-perimeters',
    name: 'Fire Perimeters',
    icon: 'mode_heat',
    source: 'NIFC WFIGS / INFONA',
    updateInterval: 300000,

    init(viewer) {
      if (_viewer)
        throw new Error('Fire perimeter layer is already initialized');
      _draw = drawOf(viewer);
      _setPrefix = `${PERIMETER_SET_PREFIX}:${++instances}`;
      const capabilities = drawCapabilitiesOf(viewer);
      _drawing = createPerimeterDrawing({
        draw: _draw,
        prefix: _setPrefix,
        gpuMarkers: capabilities.has('iconTrueSize'),
        setDrawn: capabilities.has('setDrawn'),
      });
      _viewer = viewer;
      _lastUpdate = null;
      _lastError = null;
      _stale = false;
      _enabled = false;
      console.log('[Data:FirePerimeters] Initialized');
    },

    enable(_viewerArg, { compensation = false } = {}) {
      _enabled = true;
      overlayHost?.setVisible?.(PERIMETER_OVERLAY_SOURCE_ID, true);
      overlayHost?.setVisible?.(PERIMETER_LABEL_SOURCE_ID, true);
      if (_fireById.size) publishLabels();
      installClickHandler();
      // Labels and the card are written in the UI language.
      _offLocale ??= onLocaleChange(() => {
        if (_selectedId) publishSelectedCard();
        else publishLabels();
      });
      _offCamera ??=
        findCamera(_viewer)?.on('moveEnd', () => {
          if (_enabled && _fireById.size > MAX_SOURCE_COHORT_LIMIT)
            publishLabels();
        }) ?? null;
      // A turn-off the data manager cancelled has let the drawing go already:
      // read again. Not awaited, so a later turn-off or destroy aborts it.
      if (compensation) void layer.update();
    },

    disable() {
      _request?.abort();
      _request = null;
      _enabled = false;
      // Hidden sets would keep their GPU buffers and primitives: let them
      // go, and have the next read, when turned on, draw everything again.
      _drawing?.dispose();
      _byPieceId = null;
      _drawnKey = null;
      removeClickHandler();
      _offLocale?.();
      _offLocale = null;
      _offCamera?.();
      _offCamera = null;
      clearSelection();
    },

    /**
     * Reclaim cached perimeter polygons, draw sets, and lookup caches while
     * the layer is disabled so constrained/mobile retirement frees GPU/JS
     * memory while keeping the layer cleanly re-enableable.
     */
    releaseMemory() {
      if (_enabled) return false;
      _drawing?.dispose();
      _fireById = new Map();
      _areaByFire = new Map();
      _byPieceId = null;
      _drawnKey = null;
      _at = null;
      _sourceHasInfona = false;
      _note = null;
      _inciwebIndex = [];
      _indexFetchedAt = 0;
      _linkPublications.clear();
      _lastUpdate = null;
      return true;
    },

    async update(_viewerArg, { signal } = {}) {
      if (!_enabled || !_draw) return false;
      _request?.abort();
      const request = new AbortController();
      _request = request;
      const abort = () => request.abort(signal.reason);
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
      try {
        refreshInciwebIndex(request.signal);
        const snapshot = await source.getSnapshot({ signal: request.signal });
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        if (!Array.isArray(snapshot?.fires) || !Array.isArray(snapshot.pieces))
          throw new Error(msg('Malformed perimeter snapshot'));
        _stale = snapshot.stale === true;
        // A stale snapshot is as old as its fetch, not this poll.
        const updatedAt =
          _stale && Number.isFinite(snapshot.fetchedAt)
            ? snapshot.fetchedAt
            : Date.now();
        _sourceHasInfona = Boolean(snapshot.sources?.infona);
        _at = Number.isFinite(snapshot.at) ? snapshot.at : null;
        _note = typeof snapshot.note === 'string' ? snapshot.note : null;
        // A fire needs an id and the anchor its card stands on; a piece
        // needs its fire.
        const fires = new Map();
        for (const fire of snapshot.fires)
          if (typeof fire?.id === 'string' && validAnchor(fire.anchor))
            fires.set(fire.id, fire);
        const pieces = snapshot.pieces.filter((piece) =>
          fires.has(piece?.fireId),
        );
        // Pieces by id when every one has its own: `<fire>\n<piece id>`.
        // An empty snapshot stays in the current mode.
        let keys = pieces.map((piece) =>
          typeof piece.id === 'string' &&
          piece.id !== '' &&
          !LONE_SURROGATE.test(piece.id)
            ? `${piece.fireId}\n${piece.id}`
            : null,
        );
        if (
          keys.includes(null) ||
          new Set(keys).size !== keys.length ||
          (!keys.length && _byPieceId === false)
        )
          keys = null;
        _fireById = fires;
        _areaByFire = new Map();
        for (const piece of pieces) {
          if (!Array.isArray(piece.polygons)) continue;
          const area = _areaByFire.get(piece.fireId);
          if (area) area.push(...piece.polygons);
          else _areaByFire.set(piece.fireId, [...piece.polygons]);
        }
        try {
          if (keys) {
            _byPieceId = true;
            // Compared piece by piece: nothing unchanged is written.
            const { added, removed } = _drawing.drawChanges(pieces, keys);
            _drawnKey = null;
            if (added || removed)
              console.log(
                `[Data:FirePerimeters] Drew ${added} new and ${removed} removed of ${pieces.length} pieces of ${fires.size} fires`,
              );
          } else {
            // Sorted: a feed reordered under one revision draws nothing.
            const fireIds = [...new Set(pieces.map(({ fireId }) => fireId))];
            const drawKey =
              typeof snapshot.revision === 'string'
                ? `${snapshot.revision}\n${fireIds.sort().join('\n')}`
                : null;
            if (drawKey === null || drawKey !== _drawnKey) {
              _byPieceId = false;
              _drawing.drawAll(pieces);
              _drawnKey = drawKey;
              console.log(
                `[Data:FirePerimeters] Drew ${pieces.length} pieces of ${fires.size} fires`,
              );
            }
          }
          _drawing.drawMarkers(fires);
        } catch (e) {
          // Retry the snapshot even if its revision has not changed.
          _byPieceId = null;
          _drawnKey = null;
          throw e;
        }
        // Refresh (or drop) the selected incident's card against the new
        // snapshot: its ages move with `at` even when nothing is redrawn.
        if (_selectedId) {
          if (_selectedLink === null && !_linkRequest) _linkFailures.clear();
          publishSelectedCard();
        } else publishLabels();
        _lastUpdate = updatedAt;
        _lastError =
          Object.entries(snapshot.sources || {})
            .filter(([, status]) => status.status !== 'ok' || status.truncated)
            .map(
              ([id, status]) =>
                `${id.toUpperCase()}: ${status.status === 'ok' ? 'truncated' : status.status}`,
            )
            .join(' · ') || null;
        return true;
      } catch (e) {
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        console.warn('[Data:FirePerimeters] Fetch error:', e);
        _lastError = e?.message || msg('Perimeter source unavailable');
        // A failure now outranks the stale snapshot still drawn.
        _stale = false;
        return false;
      } finally {
        signal?.removeEventListener('abort', abort);
        if (_request === request) _request = null;
      }
    },

    destroy() {
      layer.disable();
      _fireById = new Map();
      _drawing = null;
      _areaByFire = new Map();
      _at = null;
      _note = null;
      _inciwebIndex = [];
      _indexFetchedAt = 0;
      _linkPublications.clear();
      _viewer = null;
      _draw = null;
      _lastUpdate = null;
      _lastError = null;
      _stale = false;
    },

    /** Its analyst records are every incident the feed holds, for the nearest beyond the view. */
    listsSeen: true,

    /** Snapshot incident facts at each fire's card anchor for Context, Nearby and search. */
    getAnalystRecords(maxCount = 2000) {
      if (!_draw || !_enabled) return [];
      const limit = analystRecordLimit(maxCount, { fallback: 2000, min: 1 });
      const result = [];
      for (const fire of _fireById.values()) {
        if (result.length >= limit) break;
        const { anchor, analystPoint, id, perimeterTime, ...facts } = fire;
        // A time after the moment shown is unknown in this snapshot.
        for (const key of ['discoveredTime', 'updatedTime', 'lastGrowthTime'])
          if (key in facts) facts[key] = knownAt(facts[key], _at);
        // As the card names it: WFIGS sends it in capitals.
        if (facts.complexName) facts.complexName = titleCase(facts.complexName);
        result.push({
          id,
          ...facts,
          lat: anchor.lat,
          lon: anchor.lon,
        });
      }
      return result;
    },

    /**
     * A fire's outline for its card: its pieces' polygons and the date of
     * its polygon, if the feed gave one; null for a fire not drawn.
     * @param {{id: string}} record
     * @returns {{area: Array, at: number|null} | null}
     */
    contextOutline(record) {
      const area = _areaByFire.get(record?.id);
      if (!area?.length) return null;
      const at = knownAt(_fireById.get(record.id)?.perimeterTime, _at);
      return { area, at: Number.isFinite(at) ? at : null };
    },

    /**
     * The records `analyst_query` counts: those of `getAnalystRecords`, with
     * a valid `analystPoint` as `areaLat`/`areaLon` for area scopes.
     */
    getAnalystQueryRecords(maxCount = 2000) {
      return layer.getAnalystRecords(maxCount).map((record) => {
        const point = _fireById.get(record.id)?.analystPoint;
        return isGeoPoint(point)
          ? { ...record, areaLat: point.lat, areaLon: point.lon }
          : record;
      });
    },

    /** The analyst fields the source declares, or null for all of them. */
    getAnalystFields() {
      return analystFields;
    },

    /** The moment the analyst records show: the snapshot's `at`, or null for now. */
    getAnalystRecordsAt() {
      return _at;
    },

    getRowControls() {
      let estimatedCount = 0;
      for (const fire of _fireById.values()) {
        if (fire.geometryKind === 'estimated-active-fire-area')
          estimatedCount++;
      }
      return {
        chips: [],
        legend: [
          {
            label: t(PERIMETER_LEGEND.label),
            color: PERIMETER_LEGEND.color,
            count: _fireById.size - estimatedCount,
          },
          ...(estimatedCount || _sourceHasInfona
            ? [
                {
                  label: t('Estimated fire area (INFONA)'),
                  color: INFONA_ESTIMATE_COLOR,
                  count: estimatedCount,
                },
              ]
            : []),
        ],
        ...(_note ? { info: t(_note) } : {}),
      };
    },

    /** Select an incident from Context, as a click on it does (no flight: the caller frames it). */
    pickById(id) {
      const key = String(id ?? '');
      if (!_enabled || !_fireById.has(key)) return false;
      selectFire(key);
      return true;
    },
    isSelected(id) {
      return _selectedId !== null && _selectedId === String(id);
    },
    clearSelection(id) {
      if (!layer.isSelected(id)) return;
      resetSelection();
      publishSelectedCard();
    },
    getStats() {
      return {
        count: _fireById.size,
        lastUpdate: _lastUpdate,
        error: _lastError,
        stale: _stale,
      };
    },
  };
  return layer;
}
