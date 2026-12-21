import { msg, t } from '../../i18n/index.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { drawOf, findCamera } from '../../render/rendererOf.js';
import { cssColor, withAlpha } from '../../render/color.js';
import { detectHazardCameras, findCueCamera } from './cameras.js';
import {
  createCableIndex,
  createCableLoiterTracker,
  createOrbitTracker,
  detectAirspaceIncursions,
  detectEmergencySquawks,
} from './detectors.js';
import {
  ALERTS_LIMIT,
  ALERTS_OVERLAY_COHORT_LIMIT,
  ALERTS_OVERLAY_COLLISION_CAPACITY,
  ALERTS_OVERLAY_SOURCE_ID,
  alertColor,
  alertMark,
  cablePaths,
  createAlertOverlayEntry,
  mapAnalystRecord,
  notableHazards,
  readAlertSettings,
  sortAlerts,
  writeAlertSettings,
} from './model.js';
import {
  WATCH_ZONE_LIMIT,
  createWatchZoneTracker,
  watchZoneFromRectangle,
} from './watchZones.js';
export * from './model.js';

/** Views wider than this are too coarse to be a useful watch zone. */
const MAX_ZONE_SPAN_DEG = 20;
const CAMERA_CACHE_MS = 60_000;
/** The same camera is not re-opened for the same subject within this time. */
const CUE_COOLDOWN_MS = 5 * 60_000;
const PANEL_ALERTS = 8;
const ZONE_COLOR = '#4dd2ff';
/** Each layer's draw sets have their own ids, so several can share a renderer. */
let instances = 0;

/**
 * Own the cross-layer alert display: read what the other layers currently
 * hold, derive alerts from combinations no single layer can see, and cue a
 * camera when the tracked contact enters its view.
 *
 * It fetches nothing of its own except the bundled cable geometry, and it
 * never enables another layer: a layer that is off simply contributes nothing.
 */
export function createAlertsLayer({
  services = {},
  overlayHost,
  storage,
  now = () => Date.now(),
} = {}) {
  if (!overlayHost) throw new TypeError('Alerts require an overlay host');
  const {
    flights,
    military,
    vessels,
    airspace,
    cctv,
    earthquakes,
    volcanoes,
    floodGauges,
    cableSource,
  } = services;

  let _viewer = null;
  let _marks = null;
  let _zones = null;
  let _enabled = false;
  let _alerts = [];
  let _lastUpdate = null;
  let _lastError = null;
  let _lifetime = null;
  let _cableIndex = null;
  let _cableRequest = null;
  let _cameras = { at: -Infinity, rows: [] };
  let _lastCue = null;
  let _showToast = null;
  let _controlsListener = null;
  let _settings = readAlertSettings(storage);
  const _firstSeen = new Map();
  const _orbits = createOrbitTracker();
  const _loiter = createCableLoiterTracker();
  const _watch = createWatchZoneTracker();

  const records = (layer, max) => {
    try {
      return layer?.getAnalystRecords?.(max) ?? [];
    } catch {
      return [];
    }
  };
  const repaintControls = () => _controlsListener?.();
  const saveSettings = () => {
    writeAlertSettings(storage, _settings);
    drawZones();
    repaintControls();
  };

  function drawZones() {
    if (!_zones) return;
    const color = withAlpha(cssColor(ZONE_COLOR), 0.9);
    _zones.set(
      _settings.zones.map((zone) => ({
        id: `watch-zone:${zone.id}`,
        // The ring closed, draped on the ground.
        positions: [...zone.ring, zone.ring[0]].map(([lon, lat]) =>
          fromDegrees(lon, lat),
        ),
        widthPx: 2,
        mode: 'draped',
        style: { kind: 'solid', color },
        meta: { layer: 'alerts', zone: zone.id },
      })),
    );
  }

  // Cameras with pose, refreshed at most once a minute: the CCTV layer builds
  // this list on demand and it is not cheap.
  function cameras(nowMs) {
    if (nowMs - _cameras.at < CAMERA_CACHE_MS) return _cameras.rows;
    let rows = [];
    try {
      const state = cctv?.getUIState?.();
      if (state?.enabled && Array.isArray(state.cameras))
        rows = state.cameras.map((camera) => ({
          id: camera.id,
          name: camera.name ?? null,
          lat: camera.lat,
          lon: camera.lon,
          // A guessed heading says nothing about where the camera looks.
          headingDeg: camera.headingEstimated ? null : camera.headingDeg,
          fovDeg: camera.fovDeg,
          rangeM: camera.rangeM,
          elevationM: camera.elevationM,
        }));
    } catch {
      rows = [];
    }
    _cameras = { at: nowMs, rows };
    return rows;
  }

  function loadCables() {
    if (
      _cableIndex ||
      _cableRequest ||
      typeof cableSource?.fetch !== 'function'
    )
      return;
    const lifetime = _lifetime;
    _cableRequest = Promise.resolve()
      .then(() => cableSource.fetch(lifetime?.signal))
      .then((data) => {
        if (_lifetime === lifetime)
          _cableIndex = createCableIndex(cablePaths(data?.cables));
      })
      .catch(() => {
        // Without cable geometry the vessel alert stays silent.
      })
      .finally(() => {
        _cableRequest = null;
      });
  }

  // The contact the user is following, from whichever layer holds it.
  function trackedSubject() {
    for (const [layerId, layer] of [
      ['flights', flights],
      ['military', military],
    ]) {
      const info = layer?.getTrackedInfo?.();
      if (info && Number.isFinite(info.latitude))
        return {
          layer: layerId,
          id: info.icao24,
          title: info.callsign || info.icao24,
          lat: info.latitude,
          lon: info.longitude,
          altitudeM: info.onGround ? null : info.altitudeM,
        };
    }
    const vessel = vessels?.getSelectedInfo?.();
    if (vessel && Number.isFinite(vessel.latitude))
      return {
        layer: 'ais-live-vessels',
        id: vessel.mmsi,
        title: vessel.name || vessel.mmsi,
        lat: vessel.latitude,
        lon: vessel.longitude,
        altitudeM: null,
      };
    return null;
  }

  function cueCamera(cameraRows, nowMs) {
    let subject = null;
    try {
      subject = trackedSubject();
    } catch {
      subject = null;
    }
    if (!subject || !cameraRows.length) return [];
    const cue = findCueCamera(subject, cameraRows);
    if (!cue) return [];
    const key = `${subject.layer}:${subject.id}:${cue.camera.id}`;
    const fresh =
      !_lastCue ||
      _lastCue.key !== key ||
      nowMs - _lastCue.at > CUE_COOLDOWN_MS;
    if (fresh && _settings.autoCue) {
      // Open the feed only; the globe stays on the contact being followed.
      if (cctv.selectCamera?.(cue.camera.id) !== false)
        _lastCue = { key, at: nowMs };
    }
    return [
      {
        id: `cue:${key}`,
        kind: 'camera-cue',
        severity: 1,
        // i18n-ignore: alert records are English data, read by analyst_query
        title: `${subject.title} in view of ${cue.camera.name || cue.camera.id}`,
        detail: `${Math.round(cue.distanceM)} m from the camera.${_settings.autoCue ? '' : ' Auto-cue is off.'}`,
        lat: subject.lat,
        lon: subject.lon,
        altitudeM: subject.altitudeM,
        subject: { layer: subject.layer, id: subject.id },
        related: { layer: 'cctv', id: cue.camera.id },
      },
    ];
  }

  function derive(nowMs) {
    const byIcao = new Map();
    for (const row of [...records(flights, 20_000), ...records(military, 5000)])
      if (row?.icao24 && !byIcao.has(row.icao24)) byIcao.set(row.icao24, row);
    const aircraft = [...byIcao.values()];
    const ships = records(vessels, 12_000);
    let restrictions = [];
    try {
      restrictions = airspace?.getActiveRestrictions?.() ?? [];
    } catch {
      restrictions = [];
    }
    const cameraRows = cameras(nowMs);
    if (ships.length) loadCables();
    const hazards = notableHazards(
      {
        quakes: records(earthquakes, 2000),
        volcanoes: records(volcanoes, 2000),
        gauges: records(floodGauges, 2000),
      },
      nowMs,
    );
    const watched = _settings.zones.length
      ? [
          ...aircraft.map((row) => ({
            layer: row.military ? 'military' : 'flights',
            id: row.icao24,
            title: row.callsign || row.id || row.icao24,
            lat: row.lat,
            lon: row.lon,
            altitudeM: row.altitudeM,
          })),
          ...ships.map((row) => ({
            layer: 'ais-live-vessels',
            id: row.mmsi,
            title: row.name || row.mmsi,
            lat: row.lat,
            lon: row.lon,
          })),
          ...hazards,
        ]
      : [];
    return [
      ...detectEmergencySquawks(aircraft),
      ...detectAirspaceIncursions(aircraft, restrictions),
      ..._orbits.observe(aircraft, nowMs),
      ..._loiter.observe(ships, _cableIndex, nowMs),
      ...detectHazardCameras(hazards, cameraRows),
      ...cueCamera(cameraRows, nowMs),
      ..._watch.observe(_settings.zones, watched, nowMs),
    ];
  }

  function announce(fresh) {
    const loud = fresh.filter(
      (alert) => alert.severity >= 2 || alert.kind === 'watch-zone',
    );
    if (!loud.length || typeof _showToast !== 'function') return;
    _showToast(
      loud.length === 1
        ? t('Alert: {title}', { title: loud[0].title })
        : t('{count} new alerts: {title}…', {
            count: loud.length,
            title: loud[0].title,
          }),
    );
  }

  function addZoneFromView() {
    if (!_viewer) return false;
    if (_settings.zones.length >= WATCH_ZONE_LIMIT) {
      _showToast?.(
        t('Watch zone limit reached ({limit})', { limit: WATCH_ZONE_LIMIT }),
      );
      return false;
    }
    const view = findCamera(_viewer)?.viewRectangle?.() ?? null;
    const degrees = view
      ? [view.west, view.south, view.east, view.north]
      : null;
    if (
      !degrees ||
      !(degrees[0] < degrees[2]) ||
      degrees[2] - degrees[0] > MAX_ZONE_SPAN_DEG ||
      degrees[3] - degrees[1] > MAX_ZONE_SPAN_DEG
    ) {
      _showToast?.(t('Zoom in to set a watch zone'));
      return false;
    }
    const nowMs = now();
    const used = new Set(_settings.zones.map((zone) => zone.name));
    let number = _settings.zones.length + 1;
    while (used.has(`Zone ${number}`)) number += 1;
    const zone = watchZoneFromRectangle(degrees, {
      id: `zone-${nowMs.toString(36)}`,
      name: `Zone ${number}`,
      nowMs,
    });
    if (!zone) return false;
    _settings = { ..._settings, zones: [..._settings.zones, zone] };
    saveSettings();
    _showToast?.(t('Watching {zone}', { zone: zone.name }));
    return true;
  }

  function removeZone(id) {
    const zones = _settings.zones.filter((zone) => zone.id !== id);
    if (zones.length === _settings.zones.length) return false;
    _settings = { ..._settings, zones };
    saveSettings();
    return true;
  }

  const layer = {
    id: 'alerts',
    name: 'Cross-Layer Alerts',
    icon: '⚠️',
    source: 'Derived from enabled layers',
    updateInterval: 15_000,

    init(viewer, { panel = null } = {}) {
      if (_viewer) throw new Error('Alerts layer is already initialized');
      _viewer = viewer;
      // The panels' handle: invalidated when the row's controls change.
      _controlsListener = panel ? () => panel.invalidate() : null;
      const draw = drawOf(viewer);
      const prefix = `alerts:${++instances}`;
      _marks = draw.points({
        id: `${prefix}:marks`,
        horizonCull: true,
        show: false,
      });
      _zones = draw.lines({
        id: `${prefix}:zones`,
        clampTo: 'both',
        show: false,
      });
      _lifetime = new AbortController();
      _settings = readAlertSettings(storage);
      overlayHost.setVisible(ALERTS_OVERLAY_SOURCE_ID, false);
    },

    enable() {
      _enabled = true;
      if (_marks) _marks.show = _zones.show = true;
      drawZones();
      overlayHost.setVisible(ALERTS_OVERLAY_SOURCE_ID, true);
    },

    disable() {
      _enabled = false;
      if (_marks) _marks.show = _zones.show = false;
      _alerts = [];
      _firstSeen.clear();
      _orbits.clear();
      _loiter.clear();
      _watch.reset();
      _lastCue = null;
      _cameras = { at: -Infinity, rows: [] };
      overlayHost.clearSource(ALERTS_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(ALERTS_OVERLAY_SOURCE_ID, false);
    },

    async update() {
      if (!_enabled || !_marks) return false;
      try {
        const nowMs = now();
        const derived = derive(nowMs);
        const live = new Set();
        const fresh = [];
        for (const alert of derived) {
          live.add(alert.id);
          if (!_firstSeen.has(alert.id)) {
            _firstSeen.set(alert.id, nowMs);
            fresh.push(alert);
          }
          alert.firstSeenMs = _firstSeen.get(alert.id);
        }
        for (const id of _firstSeen.keys())
          if (!live.has(id)) _firstSeen.delete(id);
        // An arrival in a watch zone is an event; keep it on the list for a
        // while after the update that saw it.
        const lingering = _alerts.filter(
          (alert) =>
            alert.kind === 'watch-zone' &&
            !live.has(alert.id) &&
            nowMs - alert.firstSeenMs < 10 * 60_000 &&
            _settings.zones.some((zone) => zone.id === alert.related?.id),
        );
        _alerts = sortAlerts([...derived, ...lingering]).slice(0, ALERTS_LIMIT);

        const marks = [];
        const entries = [];
        for (const alert of _alerts) {
          const position = fromDegrees(
            alert.lon,
            alert.lat,
            alert.altitudeM ?? 0,
          );
          const color = cssColor(alertColor(alert));
          marks.push({
            id: `alert:${alert.id}`,
            pos: position,
            pixelSize: 8 + alert.severity * 3,
            color: withAlpha(color, 0.15),
            outlineColor: color,
            outlineWidth: 2,
            disableDepthTest: Infinity,
            meta: { layer: 'alerts', id: alert.id },
          });
          entries.push(createAlertOverlayEntry({ alert, position }));
        }
        _marks.set(marks);
        overlayHost.setEntries(
          ALERTS_OVERLAY_SOURCE_ID,
          entries.slice(0, ALERTS_OVERLAY_COHORT_LIMIT),
          {
            cohortLimit: ALERTS_OVERLAY_COHORT_LIMIT,
            collisionCapacity: ALERTS_OVERLAY_COLLISION_CAPACITY,
            moving: true,
          },
        );
        announce(fresh);
        _lastUpdate = nowMs;
        _lastError = null;
        repaintControls();
        return true;
      } catch (e) {
        console.warn('[Data:Alerts] Update error:', e);
        _lastError = e?.message || msg('Alert derivation failed');
        return false;
      }
    },

    destroy() {
      layer.disable();
      _lifetime?.abort();
      _lifetime = null;
      _cableIndex = null;
      _marks?.dispose();
      _zones?.dispose();
      _marks = null;
      _zones = null;
      _viewer = null;
      _lastUpdate = null;
      _lastError = null;
    },

    /** The shell hands every layer its toast; alerts announce through it. */
    attachShellServices(shell) {
      _showToast =
        typeof shell?.showToast === 'function' ? shell.showToast : null;
    },

    getRowControls() {
      return {
        chips: [
          {
            id: 'watch-view',
            label: t('+ Watch this view'),
            title: t(
              'Alert when an aircraft, vessel or hazard enters the area now on screen',
            ),
            active: false,
            disabled: _settings.zones.length >= WATCH_ZONE_LIMIT,
            onClick: addZoneFromView,
          },
          {
            id: 'auto-cue',
            label: t('Auto-cue cameras'),
            title: t(
              'Open a CCTV feed when the contact you are following enters its view',
            ),
            active: _settings.autoCue,
            params: { autoCue: !_settings.autoCue },
          },
          ..._settings.zones.map((zone) => ({
            id: `zone-${zone.id}`,
            label: `✕ ${zone.name}`,
            title: t('Stop watching {zone}', { zone: zone.name }),
            active: true,
            params: { removeZone: zone.id },
          })),
        ],
        info: t(
          'Derived from the layers that are switched on: Flights, Military, Vessels, Airspace, CCTV, Earthquakes, Volcanoes and Flood Gauges.',
        ),
        list: {
          ariaLabel: t('Current alerts'),
          items: _alerts.length
            ? _alerts.slice(0, PANEL_ALERTS).map((alert) => ({
                id: alert.id,
                lead: alertMark(alert),
                text: alert.title,
                params: { focusAlert: alert.id },
              }))
            : [{ id: 'none', lead: '·', text: 'No alerts', disabled: true }],
        },
        readout:
          _alerts.length > PANEL_ALERTS
            ? `${_alerts.length - PANEL_ALERTS} more`
            : undefined,
      };
    },

    setParams(params = {}) {
      if (typeof params.autoCue === 'boolean') {
        _settings = { ..._settings, autoCue: params.autoCue };
        saveSettings();
      }
      if (typeof params.removeZone === 'string') removeZone(params.removeZone);
      if (params.addZoneFromView === true) addZoneFromView();
      if (typeof params.focusAlert === 'string') {
        const alert = _alerts.find(({ id }) => id === params.focusAlert);
        if (alert && _viewer)
          findCamera(_viewer)?.flyTo(
            {
              lon: alert.lon,
              lat: alert.lat,
              height: (alert.altitudeM ?? 0) + 60_000,
            },
            { durationS: 1.8 },
          );
        // An alert that names a camera opens it too.
        if (alert?.related?.layer === 'cctv')
          cctv?.selectCamera?.(alert.related.id);
      }
    },

    /** The watch zones currently stored, as plain objects. */
    getWatchZones() {
      return _settings.zones.map((zone) => ({ ...zone, ring: [...zone.ring] }));
    },

    /**
     * Snapshot the current alerts for the analyst query engine.
     * Returns [] while the layer is disabled or quiet.
     * @param {number} [maxCount=2000]
     * @returns {Array<Object>} See mapAnalystRecord for the record shape.
     */
    getAnalystRecords(maxCount = 2000) {
      if (!_enabled) return [];
      const limit = Number.isFinite(maxCount)
        ? Math.max(1, Math.floor(maxCount))
        : 2000;
      return _alerts.slice(0, limit).map(mapAnalystRecord);
    },

    getStats() {
      return {
        count: _alerts.length,
        zones: _settings.zones.length,
        lastUpdate: _lastUpdate,
        error: _lastError,
      };
    },
  };
  return layer;
}
