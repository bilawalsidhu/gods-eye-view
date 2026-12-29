import { clamp } from '../../geo/vector.js';
import { findCamera } from '../../render/rendererOf.js';
import { stepChips } from '../../data/layerSteps.js';
import {
  ACTIVE_FRAME_REFRESH_MS,
  CCTV_STILL_HEX,
  CCTV_UNKNOWN_HEX,
  CCTV_VIDEO_HEX,
  DEFAULT_UPDATE_INTERVAL_MS,
  MIN_AUTO_HOP_SEC,
  MAX_AUTO_HOP_SEC,
  DEFAULT_CAMERA_CALIBRATION,
  CALIBRATION_RANGE_FLOOR_M,
} from './policy.js';
import { CCTV_HELPER_PICK_ID } from './pickIds.js';
import { isHeadingEstimated } from './headingConfidence.js';
import { t } from '../../i18n/index.js';
import { attachCctvVideo, mediaUrlKey } from './videoPlayback.js';
import { CCTV_OVERLAY_SOURCE_ID } from '../../data/cctvCards.js';
import { stableSampleHash } from '../../data/detectionCohort.js';

/**
 * Format a compact, human-readable detection callout id for CCTV cameras when
 * compact presentation is enabled (collapsing verbose `CA-caltrans-d4-d4-808`
 * agency prefixes and repeated district tokens to `CAM-D4-808`).
 */
function formatCameraDetectId(camera, compact) {
  const raw = String(camera.code || camera.id || '').trim();
  if (!compact || !raw) return `CAM-${raw}`;
  const tokens = raw.split('-').filter(Boolean);
  const start =
    tokens.length >= 4 &&
    /^[A-Z]{2}$/.test(tokens[0]) &&
    /^[a-z]{3,}$/i.test(tokens[1])
      ? 2
      : 0;
  const deduped = [];
  for (let i = start; i < tokens.length; i++) {
    const tok = tokens[i];
    if (
      deduped.length > 0 &&
      deduped[deduped.length - 1].toLowerCase() === tok.toLowerCase()
    )
      continue;
    deduped.push(tok);
  }
  const short = (deduped.length ? deduped : tokens).join('-').toUpperCase();
  return `CAM-${short}`;
}

export function createControls({
  state: layerState,
  services,
  parts,
  source,
  presentation = null,
}) {
  const { releaseContinuousRender, governorRequestRender } = services.render;
  const { CCTV_ACTIVATION_RESULT } = services.activation;
  // Prev/Next are offered while a step has somewhere to go.
  const stepsOffered = () => parts.navigation.canStepNearby();

  function applyParams(params) {
    if (typeof params.showCoverage === 'boolean') {
      layerState._coverageMode = parts.model.normalizeCoverageMode(
        params.showCoverage,
        layerState._coverageMode,
      );
    }
    if (typeof params.coverageMode === 'string') {
      layerState._coverageMode = parts.model.normalizeCoverageMode(
        params.coverageMode,
        layerState._coverageMode,
      );
    }
    if (typeof params.showProjection === 'boolean') {
      layerState._showProjection = params.showProjection;
      if (layerState._showProjection) {
        const active = parts.selection.getActiveRecord();
        if (active) parts.projection.ensureProjectionRuntime(active);
        parts.projection.startProjectionLoop();
      }
    }
    if (typeof params.autoHop === 'boolean') {
      layerState._autoHop = params.autoHop;
      if (params.autoHop) layerState._autoHopSuspended = false;
    }
    if (
      typeof params.autoHopSec === 'number' &&
      Number.isFinite(params.autoHopSec)
    ) {
      layerState._autoHopSec = clamp(
        Math.round(params.autoHopSec),
        MIN_AUTO_HOP_SEC,
        MAX_AUTO_HOP_SEC,
      );
    }
    if (
      typeof params.selectedCameraId === 'string' &&
      layerState._recordById.has(params.selectedCameraId)
    ) {
      parts.selection.setActiveCamera(params.selectedCameraId);
    }
    if (params.calibration && typeof params.calibration === 'object') {
      const calibrationCfg = params.calibration;
      const targetCameraId =
        typeof calibrationCfg.cameraId === 'string' && calibrationCfg.cameraId
          ? calibrationCfg.cameraId
          : layerState._activeCameraId;
      const targetRecord = targetCameraId
        ? layerState._recordById.get(targetCameraId)
        : null;
      if (targetRecord && targetRecord.camera.feedType !== 'embed') {
        if (calibrationCfg.reset) {
          // Restore the default pose, delete the saved calibration and clear
          // the dirty flag.
          targetRecord.camera.calibration =
            parts.calibration.normalizeCalibration(DEFAULT_CAMERA_CALIBRATION);
          targetRecord.camera.calSource = null;
          targetRecord.calDirty = false;
          parts.model.ensureCameraPose(targetRecord.camera);
          layerState._calibrationById.delete(targetCameraId);
          parts.calibration.saveCalibrationStore();
          // Reset returns to the base lat/lon, so resolve that anchor once,
          // and the footprint under the restored pose.
          parts.ground.resolveCommittedGroundAnchor(targetRecord);
          void parts.ground.resolveFootprintGround(targetRecord);
          parts.frames.refreshProjectionImage(targetRecord, true);
          governorRequestRender?.('cctv-adjust-edit');
        }
        if (calibrationCfg.patch && typeof calibrationCfg.patch === 'object') {
          // A patch edits the live pose. Saving updates the stored calibration
          // and the badge's calSource.
          parts.calibration.applyCalibrationPatch(
            targetRecord,
            calibrationCfg.patch,
          );
        }
        if (calibrationCfg.save) {
          // SAVE CAL: persist the current in-memory calibration with manual
          // provenance. Saving an all-default calibration clears the entry
          // (a no-op calibration is not a calibration).
          if (
            parts.calibration.isDefaultCalibration(
              targetRecord.camera.calibration,
            )
          ) {
            targetRecord.camera.calSource = null;
            layerState._calibrationById.delete(targetCameraId);
          } else {
            targetRecord.camera.calSource = 'manual';
            layerState._calibrationById.set(targetCameraId, {
              values: { ...targetRecord.camera.calibration },
              source: 'manual',
              savedAt: Date.now(),
              // Authored against the current range floor: never migrated.
              rangeFloorM: CALIBRATION_RANGE_FLOOR_M,
            });
          }
          targetRecord.calDirty = false;
          parts.calibration.saveCalibrationStore();
        }
      }
    }
    if (typeof params.calibrationMode === 'boolean') {
      layerState._calibrationMode =
        params.calibrationMode &&
        parts.selection.getActiveRecord()?.camera?.feedType !== 'embed';
      if (layerState._calibrationMode) {
        parts.calibration.ensureGizmo();
        layerState._gizmo?.setEnabled(true);
        // Parked ADJUST mode stays in on-demand render mode; the gizmo holds
        // continuous rendering strictly while a handle drag is in progress.
        governorRequestRender?.('cctv-adjust');
      } else {
        layerState._gizmo?.setEnabled(false);
        releaseContinuousRender('cctv-adjust');
        governorRequestRender?.('cctv-adjust');
      }
    }
    if (params.feedFilters && typeof params.feedFilters === 'object') {
      let filterChanged = false;
      for (const kind of ['video', 'still', 'unknown']) {
        if (
          typeof params.feedFilters[kind] === 'boolean' &&
          layerState._feedFilters[kind] !== params.feedFilters[kind]
        ) {
          layerState._feedFilters[kind] = params.feedFilters[kind];
          filterChanged = true;
        }
      }
      if (filterChanged) {
        parts.rendering.refreshHorizonCulling();
        parts.cards.refreshAmbientCards();
        layerState._panel?.invalidate();
      }
    }
    if (params.focusSelected && layerState._activeCameraId) {
      parts.navigation.focusCamera(
        layerState._activeCameraId,
        Number(params.focusDurationSec) || 1.8,
      );
    }
    parts.rendering.refreshCoverageStyles();
    parts.presentation.notifyListeners();
  }

  const atlasAccent =
    typeof presentation?.atlas?.accent === 'string' && presentation.atlas.accent
      ? presentation.atlas.accent
      : null;

  const methods = {
    id: 'cctv',

    name: 'CCTV',

    icon: 'videocam',

    /** The row's swatch: one presentation accent when set, else feed colours. */
    getMapSwatch: () =>
      atlasAccent
        ? [{ color: atlasAccent, label: t('Cameras') }]
        : [
            { color: CCTV_VIDEO_HEX, label: t('Live video') },
            { color: CCTV_STILL_HEX, label: t('Snapshot') },
            // A ring, as the map draws a camera whose feed is not known.
            { color: CCTV_UNKNOWN_HEX, label: t('Unknown'), hollow: true },
          ],

    source: 'CCTV + Street View fallback',

    updateInterval: DEFAULT_UPDATE_INTERVAL_MS,

    /**
     * Applies runtime parameter changes: coverage/projection toggles, auto-hop
     * settings, camera selection, and calibration patches/resets.
     * @param {Object} [params={}] - Parameter object.
     * @param {boolean} [params.showCoverage] - Back-compat coverage toggle (true→'on', false→'off').
     * @param {'off'|'on'|'viewshed'} [params.coverageMode] - Full coverage-mode API.
     * @param {boolean} [params.showProjection] - Toggle projection overlay visibility.
     * @param {boolean} [params.autoHop] - Enable/disable auto-hop.
     * @param {number} [params.autoHopSec] - Auto-hop interval in seconds.
     * @param {string} [params.selectedCameraId] - Camera ID to activate.
     * @param {Object} [params.calibration] - Calibration config: `patch` edits
     *   the live pose (save-gated — no persistence), `save` persists the current
     *   calibration as manual, `reset` restores the base prior.
     * @param {boolean} [params.calibrationMode] - Toggle the ADJUST gizmo.
     * @param {boolean} [params.focusSelected] - Fly to the active camera.
     * @param {number} [params.focusDurationSec] - Fly-to duration.
     * @param {{origin?: string}} [options] - Scene, restore and programmatic camera changes are quiet.
     */
    setParams(params = {}, { origin } = {}) {
      if (
        layerState._recordById.has(params.selectedCameraId) &&
        origin !== undefined &&
        !['user', 'voice', 'tool'].includes(origin)
      ) {
        parts.navigation.quietly(() => applyParams(params));
      } else {
        applyParams(params);
      }
    },

    /**
     * Returns the current runtime parameters including toggle states,
     * active camera, and calibration values.
     * @returns {Object}
     */
    getParams() {
      const active = parts.selection.getActiveRecord();
      return {
        showCoverage: layerState._coverageMode !== 'off',
        coverageMode: layerState._coverageMode,
        showProjection: layerState._showProjection,
        calibrationMode: layerState._calibrationMode,
        autoHop: layerState._autoHop,
        autoHopSec: layerState._autoHopSec,
        ...(presentation?.feedFilterChips
          ? { feedFilters: { ...layerState._feedFilters } }
          : {}),
        selectedCameraId: active?.camera.id || null,
        calibration: active?.camera
          ? {
              cameraId: active.camera.id,
              values: {
                ...parts.calibration.normalizeCalibration(
                  active.camera.calibration,
                ),
              },
            }
          : null,
      };
    },

    /**
     * Returns a sampled list of camera positions for the detection overlay system.
     * @param {Object} [options={}]
     * @param {number} [options.maxCount] - Maximum number of objects to return.
     * @param {number} [options.seed] - Offset seed for deterministic stride sampling.
     * @returns {{ position: {x: number, y: number, z: number}, id: string, type: string }[]}
     */
    getDetectableObjects(options = {}) {
      // The cameras the view pass shows, not icons it has hidden.
      const result = (layerState._detectResult ??= []);
      result.length = 0;
      const records = layerState._viewRecords;
      if (!layerState._enabled || records.length === 0) return result;
      const total = records.length;
      const configuredCap = Number.isFinite(presentation?.detectMaxCount)
        ? Math.max(1, Math.floor(presentation.detectMaxCount))
        : total;
      const maxCount = Math.min(
        configuredCap,
        Number.isFinite(options.maxCount)
          ? Math.max(1, Math.floor(options.maxCount))
          : total,
      );
      const activeId = layerState._activeCameraId || null;
      const userOpenedActive =
        Boolean(activeId) &&
        (layerState._activeCameraCardEnabled === true ||
          layerState._showProjection === true);
      const cameraHeightM = findCamera(layerState._viewer)?.pose()?.height;
      const detectMaxAltitudeM = Number.isFinite(
        presentation?.detectMaxAltitudeM,
      )
        ? presentation.detectMaxAltitudeM
        : 35_000;
      const aboveAltitude =
        Number.isFinite(cameraHeightM) && cameraHeightM > detectMaxAltitudeM;
      // Suppress ambient CAM-* detection tags above `detectMaxAltitudeM` so raw
      // camera ids never clutter orbital or regional views. An auto-seeded
      // opening camera must never emit a stray pill at orbital/regional zoom;
      // only an explicitly user-opened camera (and still below 150 km) bypasses
      // the altitude ceiling. Inside the close-zoom band, keep callouts steady
      // during slews instead of popping in after settle and vanishing on pan.
      const allowActiveAboveAltitude =
        userOpenedActive &&
        !(Number.isFinite(cameraHeightM) && cameraHeightM > 150_000);
      if (aboveAltitude && !allowActiveAboveAltitude) return result;
      const compactDetectIds = presentation?.compactDetectIds === true;
      const pool = (layerState._detectPool ??= []);

      const pushCamera = (record) => {
        const camera = record.camera;
        const slot = result.length;
        let entry = pool[slot];
        if (!entry) {
          entry = {
            position: null,
            sourceId: '',
            id: '',
            type: 'CAM',
            tier: 'fixture',
            skipLabel: false,
            cardSourceId: CCTV_OVERLAY_SOURCE_ID,
            cardEntryId: '',
          };
          pool[slot] = entry;
        }
        // A camera sharing its mount is drawn beside its mates.
        entry.position = record.spreadPosition ?? record.position;
        entry.sourceId = camera.id;
        // Short semantic code where the id is opaque (see cameraDisplayCode).
        entry.id = camera._detId ??= formatCameraDetectId(
          camera,
          compactDetectIds,
        );
        entry.type = 'CAM';
        entry.tier = 'fixture';
        // A flat Atlas badge is wider than the default fixture bracket: give
        // the tag its footprint, so the bracket hugs the badge and the CAM
        // label starts outside it (0: the default bracket).
        const badgeHalf =
          parts.rendering?.atlasBadgeHalfPx?.(camera.id === activeId) ?? 0;
        entry.bracketHalfWidth = badgeHalf;
        entry.bracketHalfHeight = badgeHalf;
        // The active camera's monitor plane already carries its name on its
        // title card: a second `CAM-*` banner would cut across the video.
        entry.skipLabel =
          camera.id === activeId &&
          layerState._projectionOverlayOwnerId === String(camera.id);
        entry.cardSourceId = CCTV_OVERLAY_SOURCE_ID;
        entry.cardEntryId = camera.id;
        result.push(entry);
      };

      let reservedActive = false;
      if (activeId && (!aboveAltitude || allowActiveAboveAltitude)) {
        for (let i = 0; i < total; i++) {
          if (records[i].camera.id !== activeId) continue;
          pushCamera(records[i]);
          reservedActive = true;
          break;
        }
      }
      if (result.length >= maxCount || aboveAltitude) return result;

      const remaining = maxCount - result.length;
      const otherTotal = total - (reservedActive ? 1 : 0);
      const threshold =
        remaining >= otherTotal
          ? 0x100000000
          : Math.floor((0x100000000 * remaining) / otherTotal);

      for (let i = 0; i < total; i++) {
        const camera = records[i].camera;
        if (reservedActive && camera.id === activeId) continue;
        if (
          threshold < 0x100000000 &&
          stableSampleHash('cctv', camera.id) >= threshold
        )
          continue;
        pushCamera(records[i]);
        if (result.length >= maxCount) break;
      }
      return result;
    },

    /**
     * Maps a picked id to the camera it belongs to: a camera icon picks as the
     * camera id, its coverage and projection geometry as
     * `cctv-<cameraId>-<role>`.
     * @param {string} pickId - Picked entity id.
     * @param {object} [hit] - Draw-set identity distinguishes a helper from a camera with the same id.
     * @returns {string|null} Camera id, or null when no loaded camera owns it.
     */
    recordIdForPick(pickId, hit) {
      if (hit?.set) return parts.rendering.extractPickedCameraId(hit);
      if (typeof pickId !== 'string') return null;
      if (layerState._recordById.has(pickId)) return pickId;
      const match = CCTV_HELPER_PICK_ID.exec(pickId);
      return match && layerState._recordById.has(match[1]) ? match[1] : null;
    },

    /**
     * Returns the camera's name and position for its card.
     * @param {string} id - Camera id.
     * @returns {{ name: string, latitude: number, longitude: number }|null}
     */
    findByQuery(id) {
      const camera = layerState._recordById.get(id)?.camera;
      if (!camera) return null;
      return { name: camera.name, latitude: camera.lat, longitude: camera.lon };
    },

    getInspectorContextPoints() {
      const records = layerState._enabled ? layerState._records : [];
      return {
        points: (function* () {
          for (const { camera } of records) yield camera;
        })(),
        recordForPoint(camera) {
          return camera;
        },
      };
    },

    /**
     * The cameras the layer has loaded, as plain records (id, name, position)
     * for Context's counts and nearby lists. Empty while the layer is off.
     * @param {number} [maxCount]
     * @returns {{ id: string, name: string, lat: number, lon: number }[]}
     */
    getAnalystRecords(maxCount) {
      if (!layerState._enabled) return [];
      const limit = Number.isFinite(maxCount)
        ? Math.max(0, Math.floor(maxCount))
        : layerState._records.length;
      const records = [];
      for (const record of layerState._records) {
        if (records.length >= limit) break;
        const camera = record.camera;
        if (!Number.isFinite(camera?.lat) || !Number.isFinite(camera?.lon))
          continue;
        records.push({
          id: String(camera.id),
          name: camera.name || '',
          lat: camera.lat,
          lon: camera.lon,
        });
      }
      return records;
    },

    /**
     * A video camera's own stream, for a view that keeps playing it after the
     * layer's projection lets it go (a docked camera with Cameras off). Null
     * for a still camera, a browser-overlay camera, one the layer does not
     * hold, or one whose source offers no video now (its stills show until
     * it does). The records stay while the layer is off. `key` names the
     * video without the parameters that change on every ask (see
     * `mediaUrlKey`): a source with a new key is another video.
     * @param {string} cameraId
     * @returns {?{url: string, feedType: string, key: string, refreshUrl: ?(() => Promise<?string>)}}
     */
    streamSourceForCamera(cameraId) {
      const camera = layerState._recordById.get(String(cameraId))?.camera;
      if (!camera || parts.model.isBrowserOverlayCamera(camera)) return null;
      const feedType = parts.model.normalizeFeedType(camera.feedType);
      if (!parts.model.isVideoFeedType(feedType)) return null;
      const url = source.getMediaUrl(camera);
      if (!url) return null;
      return {
        url,
        feedType,
        key: mediaUrlKey(url),
        refreshUrl:
          typeof source.refreshMediaUrl === 'function'
            ? () => source.refreshMediaUrl(camera)
            : null,
      };
    },

    /**
     * Play a stream from `streamSourceForCamera` into a muted, inline video
     * element: one connection, released (and its lease returned) by the
     * handle's `dispose()`; `onFailure` hears a stream that cannot play,
     * `onStills` a recorded stream waiting for video to start and `onVideo`
     * it playing again. A stream attached while the layer's streams are
     * paused starts paused.
     * @param {HTMLVideoElement} video
     * @param {{url: string, feedType: string}} stream
     * @param {{onFailure?: () => void, onStills?: () => void,
     *   onVideo?: () => void}} [options]
     * @returns {{dispose: () => void}}
     */
    attachCameraStream(
      video,
      stream,
      { onFailure = () => {}, onStills = () => {}, onVideo = () => {} } = {},
    ) {
      video.muted = true;
      video.playsInline = true;
      video.crossOrigin = 'anonymous';
      video.preload = 'auto';
      return parts.projection.trackStream(
        attachCctvVideo(video, stream.url, stream.feedType, {
          onFailure,
          onStills,
          onVideo,
          paused: layerState._streamsPaused,
          refreshUrl: stream.refreshUrl,
        }),
      );
    },

    /**
     * Pause every attached stream where it is: a recorded one stops loading
     * and holds its place (its next playlist and its wait for video wait
     * too); a stream attached meanwhile starts paused.
     */
    pauseStreams() {
      layerState._streamsPaused = true;
      for (const playback of layerState._streams) playback.pause?.();
    },

    /**
     * Resume the streams `pauseStreams` held: a finite or event playlist from
     * where it stopped, a live one from the time its frozen frame was taken.
     */
    resumeStreams() {
      layerState._streamsPaused = false;
      for (const playback of layerState._streams) playback.resume?.();
    },

    /**
     * Whether the cameras show the past: a host whose media follows the
     * timeline sets it while the timeline is away from now, so the docked
     * camera says "replay" rather than "live".
     * @param {boolean} on
     */
    showPast(on) {
      const next = Boolean(on);
      if (layerState._showingPast === next) return;
      layerState._showingPast = next;
      parts.presentation.notifyListeners();
    },

    /**
     * A pinned camera's still with a refresh interval of at least 10 seconds.
     * Québec overlays and streams without a registered snapshot have no still.
     * @param {string} cameraId
     * A source with a frame reader also supplies readImage(signal), which returns
     * the response's source kind, a temporary display URL and its release function.
     * @returns {?{url: string, refreshMs: number, readImage?: Function}}
     */
    frameUrlForCamera(cameraId) {
      const camera = layerState._recordById.get(String(cameraId))?.camera;
      if (!camera || parts.model.isBrowserOverlayCamera(camera)) return null;
      const snapshotOnly = parts.model.isVideoFeedCamera(camera);
      if (snapshotOnly && !camera.hasSnapshot) return null;
      const refreshMs = Math.max(
        10_000,
        Number.isFinite(camera.frameRefreshMs) ? camera.frameRefreshMs : 0,
      );
      return {
        url: source.getFrameUrl(camera, refreshMs, { snapshotOnly }),
        ...(typeof source.getFrame === 'function' && {
          async readImage(signal, { liveOnly = false } = {}) {
            const { bytes, contentType, sourceKind } = await source.getFrame(
              camera,
              { refreshMs, snapshotOnly, liveOnly, signal },
            );
            signal?.throwIfAborted();
            const url = URL.createObjectURL(
              new Blob([bytes], { type: contentType }),
            );
            return { url, sourceKind, release: () => URL.revokeObjectURL(url) };
          },
        }),
        refreshMs,
      };
    },

    /**
     * What a camera's card shows about it: where it looks, how often its
     * frame refreshes, and who runs its feed. Null for an unknown camera.
     * @param {string} cameraId
     */
    cameraDetails(cameraId) {
      const camera = layerState._recordById.get(String(cameraId))?.camera;
      if (!camera) return null;
      const finite = (value) => (Number.isFinite(value) ? value : null);
      const words = (value) =>
        (typeof value === 'string' && value.trim()) || null;
      const stills =
        !parts.model.isVideoFeedCamera(camera) || camera.hasSnapshot === true;
      return {
        name: words(camera.name),
        city: words(camera.city),
        provider: words(camera.provider),
        // The owner a partner-supplied feed inside a pack names.
        credit: words(camera.credit),
        feedType: words(camera.feedType),
        browserOnly: parts.model.isBrowserOverlayCamera(camera),
        headingDeg: finite(camera.headingDeg),
        headingEstimated: isHeadingEstimated(camera),
        fovDeg: finite(camera.fovDeg),
        rangeM: finite(camera.rangeM),
        refreshMs: stills
          ? Math.max(
              ACTIVE_FRAME_REFRESH_MS,
              finite(camera.frameRefreshMs) ?? 0,
            )
          : null,
      };
    },

    /**
     * Returns basic layer statistics, including initial-load progress while
     * the staggered geometry queue is draining.
     * @returns {{ count: number, lastUpdate: number|null, error: string|null, loading: boolean, loadingLoaded: number, loadingTotal: number }}
     */
    getStats() {
      return {
        count: layerState._count,
        lastUpdate: layerState._lastUpdate,
        error: layerState._lastError,
        loading: layerState._geoLoading,
        loadingLoaded: Math.min(
          layerState._geoLoadDone,
          layerState._geoLoadTotal,
        ),
        loadingTotal: layerState._geoLoadTotal,
      };
    },

    /**
     * Registers a callback that receives the full UI state on every change.
     * The callback is invoked immediately with the current state.
     * @param {Function} callback - Listener function receiving the UI state object.
     * @returns {Function} Unsubscribe function.
     */
    subscribe(callback) {
      if (typeof callback !== 'function') return () => {};
      layerState._listeners.add(callback);
      callback(parts.presentation.uiState());
      return () => {
        layerState._listeners.delete(callback);
      };
    },

    /**
     * Returns the current UI state snapshot without subscribing.
     * @returns {Object}
     */
    getUIState() {
      return parts.presentation.uiState();
    },

    /**
     * Opts the active camera into or out of protected thumbnail publication.
     * The default is false: the monitor plane remains the sole active-camera
     * representation while ambient and hover-pinned cards continue unchanged.
     * @param {Object} [options]
     * @param {boolean} [options.activeCameraCardEnabled=false]
     * @returns {{activeCameraCardEnabled:boolean}}
     */
    setCardPresentationOptions(options = {}) {
      return parts.cards.setCctvCardPresentationOptions(options);
    },

    /**
     * Selects a camera by ID and optionally flies to it.
     * @param {string} cameraId - Camera ID to select.
     * @param {Object} [options={}]
     * @param {boolean} [options.focus] - If true, fly the viewer to the camera.
     * @param {number} [options.durationSec] - Fly-to duration in seconds.
     * @returns {boolean} True if the camera was found and selected.
     */
    selectCamera(cameraId, options = {}) {
      const result = parts.selection.setActiveCamera(cameraId);
      if (result === CCTV_ACTIVATION_RESULT.NOT_FOUND) return false;
      if (options.focus) {
        parts.navigation.focusCamera(cameraId, options.durationSec || 1.8);
      }
      return true;
    },

    /**
     * Picks a camera as a click on it does: it becomes the active camera, its
     * card opened in Context. `center: false` leaves the view to the
     * caller (a pick from a list frames it); otherwise the view flies to it.
     * @param {string} cameraId
     * @param {{origin?: string, center?: boolean}} [options]
     * @returns {boolean} True when the camera is loaded and now active.
     */
    pickById(cameraId, { center = true } = {}) {
      if (!layerState._enabled || !cameraId) return false;
      const result = parts.selection.setActiveCamera(String(cameraId));
      if (result === CCTV_ACTIVATION_RESULT.NOT_FOUND) return false;
      if (center) parts.navigation.focusCamera(String(cameraId), 1.8);
      return true;
    },

    /**
     * Flies the viewer to a specific camera.
     * @param {string} cameraId - Camera ID to focus on.
     * @param {number} [durationSec=2.2] - Flight duration in seconds.
     * @returns {'focused'|'no-active-camera'|'tracking-holds-view'|'cockpit-active'} Focus result.
     */
    focusCamera(cameraId, durationSec = 2.2) {
      return parts.navigation.focusCamera(cameraId, durationSec);
    },

    /**
     * Cycles the active camera forward or backward by `step` positions in the catalog.
     * @param {number} [step=1] - Number of positions to advance (negative to go back).
     * @param {Object} [options={}]
     * @param {boolean} [options.focus] - If true, fly to the new camera.
     * @param {number} [options.durationSec] - Fly-to duration in seconds.
     * @returns {string|null} The newly active camera ID, or null if catalog is empty.
     */
    cycleCamera(step = 1, options = {}) {
      if (!layerState._records.length) return null;
      const current = parts.selection.getActiveRecord();
      const nextIdx = parts.navigation.cctvCycleIndex(
        layerState._records.findIndex((record) => record === current),
        step,
        layerState._records.length,
      );
      const nextId = layerState._records[nextIdx].camera.id;
      parts.selection.setActiveCamera(nextId);
      if (options.focus) {
        parts.navigation.focusCamera(nextId, options.durationSec || 1.8);
      }
      return nextId;
    },

    /**
     * Selects a camera and optionally flies to it (see navigation.stepNearbyCamera).
     * @param {number} direction Negative for previous, otherwise next.
     * @param {{focus?: boolean, durationSec?: number}} [options]
     * @returns {?{cameraId: string, focusResult: ?string}}
     */
    stepNearbyCamera(direction, options = {}) {
      return parts.navigation.stepNearbyCamera(direction, options);
    },

    /**
     * Context's Cameras list area, for Prev/Next to walk the same list.
     * @param {?{lat: number, lon: number, radiusKm: number, order?: string[], restart?: boolean}} area
     */
    setNearbyArea(area) {
      // The row's arrows change only when whether a step is offered changes.
      const offered = stepsOffered();
      parts.navigation.setNearbyArea(area);
      if (stepsOffered() !== offered) layerState._panel?.invalidate();
    },

    /**
     * Feed-kind filter pills (Hosted glow-dot mode) and Prev/Next step chips
     * on the Data Layers row.
     */
    getRowControls() {
      const chips = [];
      if (presentation?.feedFilterChips === true) {
        const records = layerState._records;
        let tally = layerState._feedTallyCache;
        if (
          !tally ||
          tally.records !== records ||
          tally.length !== records.length
        ) {
          let video = 0;
          let still = 0;
          let unknown = 0;
          for (const record of records) {
            const kind = parts.rendering.cctvVisualFeedKind(record.camera);
            if (kind === 'video') video++;
            else if (kind === 'still') still++;
            else unknown++;
          }
          tally = { records, length: records.length, video, still, unknown };
          layerState._feedTallyCache = tally;
        }
        const filters = layerState._feedFilters;
        const specs = [
          {
            kind: 'video',
            label: t('Video'),
            title: t('Toggle live video camera feeds'),
            swatch: atlasAccent ?? CCTV_VIDEO_HEX,
            swatchHollow: false,
            count: tally.video,
          },
          {
            kind: 'still',
            label: t('Still', { context: 'camera feed' }),
            title: t('Toggle periodic still-image camera feeds'),
            swatch: atlasAccent ? `${atlasAccent}8c` : CCTV_STILL_HEX,
            swatchHollow: false,
            count: tally.still,
          },
          {
            kind: 'unknown',
            label: t('Unknown'),
            title: t('Toggle cameras with unverified feed type'),
            swatch: atlasAccent ?? CCTV_UNKNOWN_HEX,
            swatchHollow: true,
            count: tally.unknown,
          },
        ];
        for (const spec of specs) {
          const active = filters[spec.kind] !== false;
          const chip = {
            id: `feed-${spec.kind}`,
            label: spec.label,
            active,
            state: active ? 'active' : 'idle',
            title: spec.title,
            params: { feedFilters: { [spec.kind]: !active } },
          };
          if (active) {
            chip.swatch = spec.swatch;
            if (spec.swatchHollow) chip.swatchHollow = true;
            if (spec.count > 0) chip.count = spec.count;
          }
          chips.push(chip);
        }
      }
      if (stepsOffered()) {
        chips.push(
          ...stepChips(
            'camera',
            t('Previous camera'),
            t('Next camera'),
            parts.navigation.stepNearbyCamera,
          ),
        );
      }
      if (chips.length === 0) return null;
      return { chips };
    },

    /**
     * Selects the camera nearest a WGS84 point and optionally flies to it.
     * @param {number} lat Latitude in degrees.
     * @param {number} lon Longitude in degrees.
     * @param {Object} [options={}]
     * @param {boolean} [options.focus=true] Whether to fly after selection.
     * @param {number} [options.durationSec] Fly-to duration in seconds.
     * @returns {string|null} Camera ID, or null (invalid point, empty catalog).
     */
    focusNearestToPoint(lat, lon, options = {}) {
      const nearest = parts.navigation.nearestCameraIdToPoint(lat, lon);
      if (!nearest) return null;
      parts.selection.setActiveCamera(nearest);
      if (options.focus !== false) {
        parts.navigation.focusCamera(nearest, options.durationSec || 1.8);
      }
      return nearest;
    },

    /**
     * Selects and flies to the camera nearest the current viewer position.
     * @param {Object} [options={}]
     * @param {boolean} [options.focus=true] Whether to fly after selection.
     * @param {number} [options.durationSec] - Fly-to duration in seconds.
     * @returns {string|null} The nearest camera ID, or null if none found.
     */
    focusNearest(options = {}) {
      const nearest = parts.navigation.nearestCameraIdToViewer();
      if (!nearest) return null;
      parts.selection.setActiveCamera(nearest);
      if (options.focus !== false) {
        parts.navigation.focusCamera(nearest, options.durationSec || 1.8);
      }
      return nearest;
    },
  };

  return { methods };
}
