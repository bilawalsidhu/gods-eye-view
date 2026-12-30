import { missionsByTime } from '../../data/missionsByTime.js';
import { formatNumber, t } from '../../i18n/index.js';
import {
  ROCKET_MISSION_AMBIENT_OVERLAY_SOURCE_ID,
  ROCKET_MISSION_SELECTED_OVERLAY_SOURCE_ID,
} from './policy.js';

export function createControls({ state: layerState, parts, source }) {
  let unsubscribeRowControls = null;
  const detectResult = [];
  const detectPool = [];

  function orderedMissions() {
    if (!layerState._enabled) return [];
    return missionsByTime(
      layerState._missionRosterView?.entries,
      Date.now(),
    ).map(({ entry }) => entry);
  }

  function cycleMission(step) {
    const entries = orderedMissions();
    if (!entries.length) return;
    const index = entries.findIndex(
      ({ id }) => id === layerState._selectedLaunchId,
    );
    const next =
      index < 0
        ? step > 0
          ? 0
          : entries.length - 1
        : (index + step + entries.length) % entries.length;
    parts.panel.selectMissionAt(entries[next].index);
    // Stepped from the Data Layers row: the panel opens, as for a globe pick.
    notifyGlobePick(layerState._selectedLaunchId);
  }

  /** Tell the globe-pick listeners that mission `id` was picked. */
  function notifyGlobePick(id) {
    for (const listener of [...layerState._globePickListeners]) {
      try {
        listener(id);
      } catch (error) {
        console.warn('[Data:RocketLaunches] globe pick listener failed', error);
      }
    }
  }

  const methods = {
    id: 'rocket-launches',

    name: 'Space Missions (30d)',

    icon: 'rocket_launch',

    source: 'Launch Library 2',

    updateInterval: 300000,

    getRowControls() {
      const entries = orderedMissions();
      if (!entries.length) return null;
      const index = entries.findIndex(
        ({ id }) => id === layerState._selectedLaunchId,
      );
      const disabled = entries.length === 1 && index >= 0;
      return {
        info:
          index < 0
            ? t('SELECT A MISSION TO INSPECT')
            : `${formatNumber(index + 1)} / ${formatNumber(entries.length)} · ${entries[index].label}`,
        chips: [
          {
            id: 'previous-mission',
            label: t('Previous mission'),
            icon: 'chevron_left',
            action: true,
            disabled,
            onClick: () => cycleMission(-1),
          },
          {
            id: 'next-mission',
            label: t('Next mission'),
            icon: 'chevron_right',
            action: true,
            disabled,
            onClick: () => cycleMission(1),
          },
        ],
      };
    },

    /**
     * Hear each mission picked on the globe (a marker or its label), after
     * it is selected. The app reveals the Space Missions panel for it.
     * @param {(launchId: string) => void} listener
     * @returns {() => void} Unsubscribe.
     */
    subscribeGlobePick(listener) {
      layerState._globePickListeners.add(listener);
      return () => layerState._globePickListeners.delete(listener);
    },

    /** Release only Space Mission camera ownership, preserving layer and selection state. */
    releaseCameraOwnership() {
      // Navigation takes the camera; a failed entry must not restore the old view.
      layerState._entryCameraView = null;
      layerState._focusAfterActiveLookup = false;
      layerState._cameraReleased = true;
      parts.panel.clearMissionRosterHover();
      parts.replay.stopMissionReplay();
      parts.selection.stopMissionZoomAnchor();
    },

    /**
     * Snapshot loaded launches as plain JSON-safe records for the analyst
     * query engine. On demand only (once per spoken query); [] while the
     * layer is off.
     * @param {number} [maxCount=Infinity] Most records to return.
     * @returns {Array<Object>} {id, name, provider, status, launchSite, missionName, lat, lon, launchTimeMs, hoursUntil}.
     */
    getAnalystRecords(maxCount = Infinity) {
      if (!layerState._enabled) return [];
      const now = layerState.now();
      const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
      const result = [];
      for (const launch of layerState._launches || []) {
        if (result.length >= maxCount) break;
        const at = Date.parse(launch.launchTime);
        result.push({
          id: launch.id,
          name: text(launch.name),
          provider: text(launch.provider),
          status: text(launch.status),
          launchSite: text(launch.launchSite),
          missionName: text(launch.missionName),
          lat: launch.lat,
          lon: launch.lon,
          launchTimeMs: Number.isFinite(at) ? at : null,
          // Negative for launches already flown.
          hoursUntil: Number.isFinite(at)
            ? Math.round(((at - now) / 3_600_000) * 10) / 10
            : null,
        });
      }
      return result;
    },

    /**
     * Why a start failed, for the person: the mission index never loaded.
     * Null when the failure is not the index's (the app then names it).
     * @returns {?string}
     */
    enableFailureMessage() {
      return layerState._lastError && layerState._lastUpdate == null
        ? t(
            'Space Missions unavailable: the mission index could not load. Try again later.',
          )
        : null;
    },

    /**
     * Detection-overlay seam: exposes active/upcoming pad launches as pooled
     * records (`type: 'LAUNCH'`, `tier: 'launch'`), coordinated with mission
     * overlay cards so active labels never double-paint.
     * @param {{maxCount?: number}} [options]
     * @returns {Array<object>}
     */
    getDetectableObjects(options = {}) {
      detectResult.length = 0;
      if (
        !layerState._enabled ||
        !parts.rendering?.missionsShown?.() ||
        layerState._missionOverlayRecords.size === 0
      ) {
        return detectResult;
      }
      const maxCount = Number.isFinite(options.maxCount)
        ? Math.max(1, Math.floor(options.maxCount))
        : layerState._missionOverlayRecords.size;
      const now = layerState.now();
      const selectedId = layerState._selectedLaunchId;
      for (const record of layerState._missionOverlayRecords.values()) {
        if (detectResult.length >= maxCount) break;
        const launch = record.launch;
        if (!launch || !record.anchorPosition) continue;
        // Selection isolates the chosen mission's marker/trajectory on the globe,
        // hiding every other mission until selection is cleared.
        if (selectedId && launch.id !== selectedId) continue;
        if (layerState.launchHidden?.(launch)) continue;
        if (record._detLaunchRef !== launch) {
          record._detLaunchRef = launch;
          record._detSourceId = String(launch.id);
          record._detCardId = `launch:${launch.id}`;
          record._detLaunchMs = Date.parse(launch.launchTime);
          const statusRaw = String(launch.status || '').trim();
          record._detInFlight = /in\s*flight|liftoff/i.test(statusRaw);
          record._detStatusLabel = statusRaw
            ? statusRaw.toUpperCase().slice(0, 12)
            : '';
          record._detShortName = parts.overlays?.shortMissionLabel
            ? parts.overlays.shortMissionLabel(launch.name, 18).toUpperCase()
            : String(launch.name || 'LAUNCH')
                .trim()
                .slice(0, 18)
                .toUpperCase();
          record._detBucket = Number.NaN;
          record._detMetric = '';
        }
        const launchTimeMs = record._detLaunchMs;
        const deltaMs = Number.isFinite(launchTimeMs)
          ? launchTimeMs - now
          : NaN;
        let salience = 1;
        let bucket = -1;
        if (Number.isFinite(deltaMs) && deltaMs > 0) {
          // Pre-liftoff scrubbed clock always renders T-HH:MM countdown, even
          // when the live feed status currently reports "Launch in Flight".
          if (deltaMs <= 3_600_000) salience = 3;
          else if (deltaMs <= 86_400_000) salience = 2;
          if (deltaMs < 86_400_000) {
            const totalMin = Math.max(1, Math.ceil(deltaMs / 60_000));
            bucket = totalMin;
            if (record._detBucket !== bucket) {
              record._detBucket = bucket;
              const hh = String(Math.floor(totalMin / 60)).padStart(2, '0');
              const mm = String(totalMin % 60).padStart(2, '0');
              record._detMetric = `T-${hh}:${mm}`;
            }
          } else {
            const days = Math.round(deltaMs / 86_400_000);
            bucket = 100_000 + days;
            if (record._detBucket !== bucket) {
              record._detBucket = bucket;
              record._detMetric = `T-${days}D`;
            }
          }
        } else if (
          record._detInFlight ||
          (Number.isFinite(deltaMs) && deltaMs >= -900_000 && deltaMs <= 0)
        ) {
          bucket = 0;
          salience = 3;
          if (record._detBucket !== 0) {
            record._detBucket = 0;
            record._detMetric = 'LIVE';
          }
        } else if (record._detBucket !== -1) {
          record._detBucket = -1;
          record._detMetric = record._detStatusLabel;
        }
        const isSelected = launch.id === selectedId;
        const slot = detectResult.length;
        let obj = detectPool[slot];
        if (!obj) {
          obj = {
            sourceId: '',
            position: null,
            id: '',
            metric: '',
            type: 'LAUNCH',
            tier: 'launch',
            salience: 1,
            cardSourceId: ROCKET_MISSION_AMBIENT_OVERLAY_SOURCE_ID,
            cardEntryId: '',
            skipLabel: false,
          };
          detectPool[slot] = obj;
        }
        obj.sourceId = record._detSourceId;
        obj.position = record.anchorPosition;
        obj.id = record._detShortName;
        obj.metric = record._detMetric;
        obj.type = 'LAUNCH';
        obj.tier = 'launch';
        obj.salience = salience;
        obj.cardSourceId = isSelected
          ? ROCKET_MISSION_SELECTED_OVERLAY_SOURCE_ID
          : ROCKET_MISSION_AMBIENT_OVERLAY_SOURCE_ID;
        obj.cardEntryId = record._detCardId;
        obj.skipLabel = isSelected;
        detectResult.push(obj);
      }
      return detectResult;
    },

    getStats() {
      return {
        count: layerState._count,
        orbitMatches: layerState._orbitMatches,
        lastUpdate: layerState._lastUpdate,
        error: layerState._lastError,
        stale: layerState._stale,
        // A copy the proxy served past its life carries no time of its own,
        // and lastUpdate is when it arrived: its age is unknown (Cached).
        ...(layerState._stale && { dataAt: null }),
      };
    },

    attachDataManager(dataManager) {
      layerState._dataManager = dataManager;
      parts.satelliteIntents.connect(dataManager);
    },
  };

  /**
   * Invalidate the panels' row while `panel` is given: a new roster or
   * mission pick changes the row, while replay and telemetry updates do not.
   * @param {{ invalidate: () => void } | null} panel
   */
  function watchRowControls(panel) {
    unsubscribeRowControls?.();
    unsubscribeRowControls = null;
    if (!panel) return;
    let previousRoster;
    let previousSelection;
    unsubscribeRowControls = parts.panel.subscribePanel(({ roster }) => {
      const selection = layerState._selectedLaunchId;
      if (roster === previousRoster && selection === previousSelection) return;
      previousRoster = roster;
      previousSelection = selection;
      panel.invalidate();
    });
  }

  return { methods, watchRowControls, notifyGlobePick };
}
