import { msg, t } from '../../i18n/index.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { sphereFromPoints } from '../../geo/sphere.js';
import { drawOf, findCamera, findFrame } from '../../render/rendererOf.js';
import { inputFor } from '../../input/dispatcher.js';
import { isTrackingSelectionGesture } from '../../data/trackingClickGesture.js';
import {
  SELECTED_CARD_SOURCE_OPTIONS,
  selectedCard,
} from '../../overlays/worldOverlayTokens.js';
import { spanDates, addUtcDays } from './parse.js';
import {
  DERECHO_COLOR,
  honestTitle,
  cycloneClass,
  clockLabel,
  featureCard,
  floodColor,
  hailColor,
  isStrong,
  knotLabel,
  passesAsOf,
  ratingLabel,
  segmentColors,
  spokenDate,
  legendItems,
  statusCopy,
  typeLabel,
  tornadoColor,
  tornadoWidthPx,
  windColor,
  winterColor,
} from './present.js';

const LAYER_ID = 'historic-weather';
const CARD_SOURCE = 'historic-weather';
const KIND_KEYS = ['tornado', 'cyclone', 'wind', 'hail', 'flood', 'winter'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const LANDMARKS = [
  {
    id: 'day-moore',
    label: msg('3 May 1999'),
    title: msg('Oklahoma and Kansas tornado outbreak'),
    date: '1999-05-03',
    name: '',
  },
  {
    id: 'day-katrina',
    label: msg('Katrina'),
    title: msg(
      'Hurricane Katrina, 29 August 2005. The name draws the whole track.',
    ),
    date: '2005-08-29',
    name: 'KATRINA',
  },
  {
    id: 'day-derecho',
    label: msg('29 Jun 2012'),
    title: msg(
      'A documented derecho day. The badge still requires the report to say derecho.',
    ),
    date: '2012-06-29',
    name: '',
  },
  {
    id: 'day-haiyan',
    label: msg('Haiyan'),
    title: msg('Typhoon Haiyan, November 2013. IBTrACS spells it HAIYAN.'),
    date: '2013-11-08',
    name: 'HAIYAN',
  },
  {
    id: 'day-blizzard',
    label: msg('1 Feb 2011'),
    title: msg('Groundhog Day blizzard'),
    date: '2011-02-01',
    name: '',
  },
  {
    id: 'day-jan1999',
    label: msg('21–22 Jan 1999'),
    title: msg('Tornado outbreak across Arkansas, Tennessee, and Mississippi.'),
    date: '1999-01-21',
    end: '1999-01-22',
    name: '',
  },
  {
    id: 'day-april2011',
    label: msg('25–28 Apr 2011'),
    title: msg('The 2011 Super Outbreak.'),
    date: '2011-04-25',
    end: '2011-04-28',
    name: '',
  },
  {
    id: 'day-camille',
    label: msg('Camille'),
    title: msg(
      'Hurricane Camille, August 1969. The name draws the whole track. North Atlantic tracks go back before 1980.',
    ),
    date: '1969-08-17',
    end: '1969-08-18',
    name: 'CAMILLE',
  },
  {
    id: 'day-labor1935',
    label: msg('Labor Day 1935'),
    title: msg(
      'The 1935 Labor Day hurricane. IBTrACS leaves it unnamed, so this opens the day.',
    ),
    date: '1935-09-02',
    name: '',
  },
  {
    id: 'day-galveston',
    label: msg('Galveston 1900'),
    title: msg(
      'The 1900 Galveston hurricane. IBTrACS leaves it unnamed, so this opens the day.',
    ),
    date: '1900-09-08',
    name: '',
  },
];

function sameKinds(left, right) {
  return KIND_KEYS.every((key) => Boolean(left[key]) === Boolean(right[key]));
}

function finitePoint(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon);
}

/**
 * Historic tornadoes, tropical cyclones, severe wind, and winter storms.
 * The live cyclone layer stays live. This row has its own date.
 */
export function createHistoricWeatherLayer({
  source,
  overlayHost = null,
  picking = null,
  input = (viewer) => inputFor(viewer),
} = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('Historic weather requires a snapshot source');

  let _viewer = null;
  let _panel = null;
  let _enabled = false;
  let _lines = null;
  let _points = null;
  let _setIds = new Set();
  let _request = null;
  let _seq = 0;
  let _timer = null;
  let _click = null;
  let _snapshot = null;
  let _lastError = null;
  let _selectedId = null;
  let _frame = false;
  let _drawn = 0;
  let _flyPoints = [];
  const _features = new Map();
  let _date = '1999-05-03';
  let _end = '';
  let _name = '';
  let _kinds = {
    tornado: true,
    cyclone: true,
    wind: true,
    hail: true,
    flood: true,
    winter: true,
  };
  let _strongest = false;
  let _asOf = null;
  let _playing = false;
  let _playTimer = null;

  const render = () => {
    if (_viewer) findFrame(_viewer)?.requestRender('historic-weather');
  };
  const notifyRow = () => _panel?.invalidate();

  function clearTimer() {
    if (_timer) clearTimeout(_timer);
    _timer = null;
  }

  function stopPlay() {
    if (_playTimer) clearInterval(_playTimer);
    _playTimer = null;
    _playing = false;
  }

  function spanEnd() {
    return _end || _date;
  }

  function spanMinutes() {
    return Math.max(1, spanDates(_date, spanEnd()).length) * 1440;
  }

  function accept(kind, record) {
    if (_strongest && !(kind === 'cyclone' && _name) && !isStrong(kind, record))
      return false;
    return passesAsOf(kind, record, _date, _asOf);
  }

  function clockText() {
    if (_asOf == null) return '';
    const day = addUtcDays(_date, Math.floor(_asOf / 1440));
    const clock = _asOf % 1440;
    const hms = `${String(Math.floor(clock / 60)).padStart(2, '0')}:${String(clock % 60).padStart(2, '0')}:00`;
    return t('Through {when}', {
      when: `${spokenDate(day)} ${clockLabel(hms) || ''}`.trim(),
    });
  }

  function startPlay() {
    stopPlay();
    _playing = true;
    const limit = spanMinutes();
    if (_asOf == null || _asOf >= limit) _asOf = 0;
    _playTimer = setInterval(() => {
      if (!_enabled) {
        stopPlay();
        return;
      }
      _asOf = Math.min(limit, (_asOf || 0) + 60);
      if (_asOf >= limit) {
        _asOf = null;
        stopPlay();
      }
      rebuild();
      notifyRow();
    }, 400);
  }

  function clearCard() {
    _selectedId = null;
    overlayHost?.setEntries(CARD_SOURCE, [], SELECTED_CARD_SOURCE_OPTIONS);
  }

  function featureAt(id) {
    return _features.get(id) || null;
  }

  function publishCard() {
    const feature = featureAt(_selectedId);
    if (!feature || !overlayHost) {
      if (!feature) clearCard();
      return;
    }
    const card = featureCard(feature.kind, feature.record);
    const entry = selectedCard({
      id: `historic-card:${feature.record.id}`,
      title: card.title,
      details: card.details,
      accent: card.accent,
      position: fromDegrees(feature.lon, feature.lat),
    });
    overlayHost.setEntries(CARD_SOURCE, [entry], SELECTED_CARD_SOURCE_OPTIONS);
    overlayHost.setVisible(CARD_SOURCE, true);
  }

  function remember(kind, record, lon, lat) {
    _features.set(record.id, { kind, record, lon, lat });
    _flyPoints.push(fromDegrees(lon, lat));
    _drawn += 1;
  }

  function pointItem(id, lon, lat, color, pixelSize) {
    const chosen = id === _selectedId;
    return {
      id: `hw:${id}`,
      pos: { lon, lat, height: 0 },
      height: 'clampGround',
      disableDepthTest: Number.POSITIVE_INFINITY,
      pixelSize: chosen ? pixelSize + 6 : pixelSize,
      color,
      outlineColor: chosen ? '#ffffff' : '#071018',
      outlineWidth: chosen ? 2 : 1,
    };
  }

  function rebuild() {
    const snap = _snapshot;
    _features.clear();
    _flyPoints = [];
    _drawn = 0;
    const lines = [];
    const points = [];
    for (const record of snap?.tornadoes || []) {
      if (!accept('tornado', record) || !finitePoint(record.slat, record.slon))
        continue;
      const color = tornadoColor(record.mag);
      remember('tornado', record, record.slon, record.slat);
      const moved =
        finitePoint(record.elat, record.elon) &&
        (Math.abs(record.elat - record.slat) > 0.0001 ||
          Math.abs(record.elon - record.slon) > 0.0001);
      if (moved) {
        lines.push({
          id: `hw:${record.id}`,
          positions: [
            fromDegrees(record.slon, record.slat),
            fromDegrees(record.elon, record.elat),
          ],
          widthPx:
            record.id === _selectedId
              ? tornadoWidthPx(record.widYd) + 3
              : tornadoWidthPx(record.widYd),
          mode: 'draped',
          style: { kind: 'solid', color },
          pickable: true,
        });
      }
      const size = 8 + Math.max(0, Number(record.mag) || 0) * 1.4;
      points.push(pointItem(record.id, record.slon, record.slat, color, size));
    }
    const days = new Set(spanDates(_date, spanEnd()));
    for (const record of snap?.cyclones || []) {
      if (!accept('cyclone', record)) continue;
      const track = (record.points || []).filter((point) =>
        finitePoint(point.lat, point.lon),
      );
      if (!track.length) continue;
      const anchor =
        track.find((point) => point.t && days.has(spokenDay(point.t))) ||
        track[Math.floor(track.length / 2)];
      remember('cyclone', record, anchor.lon, anchor.lat);
      if (track.length > 1) {
        const colors = segmentColors(track);
        lines.push({
          id: `hw:${record.id}`,
          positions: track.map((point) => fromDegrees(point.lon, point.lat)),
          widthPx: record.id === _selectedId ? 6 : 3.5,
          mode: 'draped',
          style: {
            kind: 'solid',
            color: colors[0] || cycloneClass(record.peakKt).color,
          },
          segmentColors: colors,
          pickable: true,
        });
      }
      points.push(
        pointItem(
          record.id,
          anchor.lon,
          anchor.lat,
          cycloneClass(record.peakKt ?? record.dayKt).color,
          12,
        ),
      );
    }
    for (const record of snap?.wind || []) {
      if (!accept('wind', record) || !finitePoint(record.lat, record.lon))
        continue;
      remember('wind', record, record.lon, record.lat);
      points.push(
        pointItem(
          record.id,
          record.lon,
          record.lat,
          record.derecho ? DERECHO_COLOR : windColor(record.mag),
          record.derecho ? 15 : 9,
        ),
      );
    }
    for (const record of snap?.hail || []) {
      if (!accept('hail', record) || !finitePoint(record.lat, record.lon))
        continue;
      remember('hail', record, record.lon, record.lat);
      const size = 8 + Math.min(10, Math.max(0, record.mag || 0) * 2);
      points.push(
        pointItem(
          record.id,
          record.lon,
          record.lat,
          hailColor(record.mag),
          size,
        ),
      );
    }
    for (const record of snap?.flood || []) {
      if (!accept('flood', record) || !finitePoint(record.lat, record.lon))
        continue;
      remember('flood', record, record.lon, record.lat);
      const surge = record.type === 'Storm Surge/Tide';
      points.push(
        pointItem(
          record.id,
          record.lon,
          record.lat,
          floodColor(record.type),
          surge ? 13 : 10,
        ),
      );
    }
    for (const record of snap?.winter || []) {
      if (!accept('winter', record) || !finitePoint(record.lat, record.lon))
        continue;
      remember('winter', record, record.lon, record.lat);
      points.push(
        pointItem(
          record.id,
          record.lon,
          record.lat,
          winterColor(record.type),
          10,
        ),
      );
    }
    if (_selectedId && !_features.has(_selectedId)) clearCard();
    _lines?.set(lines);
    _points?.set(points);
    if (_selectedId) publishCard();
    maybeFly();
    render();
  }

  function maybeFly() {
    if (!_frame) return;
    if (!_flyPoints.length) {
      if (_snapshot?.pending?.length) return;
      _frame = false;
      return;
    }
    const focus = _selectedId ? featureAt(_selectedId) : null;
    const points = focus ? [fromDegrees(focus.lon, focus.lat)] : _flyPoints;
    _frame = false;
    const sphere = sphereFromPoints(points);
    try {
      findCamera(_viewer)?.flyToBounds(
        { center: sphere.center, radius: Math.max(sphere.radius, 70000) },
        { durationS: 1.5 },
      );
    } catch {
      /* A stub viewer has no flight. */
    }
  }

  function schedule() {
    clearTimer();
    if (!_enabled || !_snapshot?.pending?.length) return;
    _timer = setTimeout(() => {
      _timer = null;
      if (_enabled) refresh();
    }, 4000);
  }

  async function refresh() {
    if (!_enabled || !_lines) return false;
    const seq = ++_seq;
    _request?.abort();
    const request = new AbortController();
    _request = request;
    try {
      const snapshot = await source.getSnapshot({
        date: _date,
        end: spanEnd(),
        kinds: { ..._kinds },
        name: _name,
        signal: request.signal,
      });
      if (request.signal.aborted || seq !== _seq || !_enabled) return false;
      _snapshot = snapshot;
      _lastError = null;
      rebuild();
      schedule();
      notifyRow();
      return true;
    } catch (error) {
      if (request.signal.aborted || seq !== _seq || !_enabled) return false;
      _lastError = error?.message || t('Historic weather unavailable');
      notifyRow();
      return false;
    } finally {
      if (_request === request) _request = null;
    }
  }

  function hitId(hit) {
    if (!hit || hit.surface || !_setIds.has(hit.set)) return null;
    if (typeof hit.id !== 'string' || !hit.id.startsWith('hw:')) return null;
    const id = hit.id.slice(3);
    return _features.has(id) ? id : null;
  }

  function installClicks() {
    if (_click || !_viewer || !picking) return;
    picking.registerPickOwner(
      LAYER_ID,
      (pickedId) => typeof pickedId === 'string' && pickedId.startsWith('hw:'),
    );
    let clicks = null;
    try {
      clicks = input(_viewer) ?? null;
    } catch {
      clicks = null;
    }
    if (!clicks?.onClick) return;
    _click = clicks.onClick((event) => {
      if (picking.clickCard?.(event)) return;
      const id = hitId(event.drawHit);
      if (id) {
        if (!isTrackingSelectionGesture(event.gesture)) return;
        _selectedId = id;
        publishCard();
        rebuild();
        notifyRow();
        return;
      }
      if (event.topHit) {
        const pickId = picking.resolvePickId?.(event.topHit);
        if (pickId && picking.isOwnedByOtherLayer?.(LAYER_ID, pickId)) return;
      }
      if (_selectedId) {
        clearCard();
        rebuild();
        notifyRow();
      }
    });
  }

  function removeClicks() {
    _click?.();
    _click = null;
  }

  function listItems() {
    const snap = _snapshot;
    const rows = [];
    const tornadoes = [...(snap?.tornadoes || [])].sort(
      (a, b) =>
        (b.mag ?? -1) - (a.mag ?? -1) || (b.lenMi || 0) - (a.lenMi || 0),
    );
    for (const record of tornadoes) {
      if (!accept('tornado', record)) continue;
      rows.push({
        id: record.id,
        swatch: tornadoColor(record.mag),
        lead: ratingLabel(record.mag, record.date),
        text: record.state || t('Tornado'),
        note: record.fat ? t('{count} killed', { count: record.fat }) : '',
        rank: 0,
      });
    }
    const cyclones = [...(snap?.cyclones || [])].sort(
      (a, b) => (b.peakKt || 0) - (a.peakKt || 0),
    );
    for (const record of cyclones) {
      if (!accept('cyclone', record)) continue;
      rows.push({
        id: record.id,
        swatch: cycloneClass(record.peakKt).color,
        lead: pretty(record.name),
        text: record.basin || t('Tropical cyclone'),
        note: knotLabel(record.peakKt) || '',
        rank: 1,
      });
    }
    const wind = [...(snap?.wind || [])].sort(
      (a, b) =>
        Number(b.derecho) - Number(a.derecho) || (b.mag || 0) - (a.mag || 0),
    );
    for (const record of wind) {
      if (!accept('wind', record)) continue;
      rows.push({
        id: record.id,
        swatch: record.derecho ? DERECHO_COLOR : windColor(record.mag),
        lead: record.derecho ? t('Derecho') : t('Wind'),
        text: record.county || record.state || '',
        note: knotLabel(record.mag) || '',
        rank: record.derecho ? 0 : 4,
      });
    }
    const hail = [...(snap?.hail || [])].sort(
      (a, b) => (b.mag || 0) - (a.mag || 0),
    );
    for (const record of hail) {
      if (!accept('hail', record)) continue;
      rows.push({
        id: record.id,
        swatch: hailColor(record.mag),
        lead: Number.isFinite(record.mag)
          ? t('{size} in', { size: record.mag })
          : t('Hail'),
        text: record.county || record.state || '',
        note: '',
        rank: 2,
      });
    }
    const floods = [...(snap?.flood || [])].sort(
      (a, b) =>
        (b.deaths || 0) - (a.deaths || 0) ||
        (b.injuries || 0) - (a.injuries || 0),
    );
    for (const record of floods) {
      if (!accept('flood', record)) continue;
      rows.push({
        id: record.id,
        swatch: floodColor(record.type),
        lead: typeLabel(record.type, msg('Flood')),
        text: record.county || record.state || '',
        note: record.deaths
          ? t('{count} killed', { count: record.deaths })
          : '',
        rank: record.deaths ? 0 : 3,
      });
    }
    for (const record of snap?.winter || []) {
      if (!accept('winter', record)) continue;
      rows.push({
        id: record.id,
        swatch: winterColor(record.type),
        lead: typeLabel(record.type, msg('Winter')),
        text: record.county || record.state || '',
        note: Number.isFinite(record.mag) ? String(record.mag) : '',
        rank: 5,
      });
    }
    const pick = (rank, count) => {
      const found = rows.filter((row) => row.rank === rank).slice(0, count);
      for (const row of found) row.used = true;
      return found;
    };
    const shown = [
      ...pick(0, 3),
      ...pick(1, 1),
      ...pick(2, 1),
      ...pick(3, 1),
      ...pick(4, 1),
      ...pick(5, 1),
    ];
    for (const row of rows) {
      if (shown.length >= 8) break;
      if (!row.used) shown.push(row);
    }
    return shown.slice(0, 8).map((row) => ({
      id: row.id,
      swatch: row.swatch,
      lead: row.lead,
      text: row.text,
      note: row.note,
      current: row.id === _selectedId,
      params: { focus: row.id, frame: true },
    }));
  }

  const layer = {
    id: LAYER_ID,
    name: 'Historic Weather',
    icon: '◈',
    source: 'NOAA SPC · NCEI · IBTrACS',
    updateInterval: 6 * 60 * 60 * 1000,

    init(viewer, { panel = null } = {}) {
      if (_viewer)
        throw new Error('Historic weather layer is already initialized');
      _viewer = viewer;
      _panel = panel;
      const draw = drawOf(viewer);
      _lines = draw.lines({
        id: 'historic-weather:lines',
        clampTo: 'both',
        show: false,
      });
      _points = draw.points({
        id: 'historic-weather:points',
        clampTo: 'both',
        horizonCull: true,
        show: false,
      });
      _setIds = new Set([_lines.id, _points.id]);
    },

    enable(_ignored, { visibilityOrigin = null } = {}) {
      _enabled = true;
      // A saved or shared restore must not yank the camera. Turning the row on does.
      if (visibilityOrigin === 'user') _frame = true;
      if (_lines) _lines.show = true;
      if (_points) _points.show = true;
      installClicks();
      render();
    },

    disable() {
      _enabled = false;
      _seq += 1;
      _request?.abort();
      _request = null;
      clearTimer();
      stopPlay();
      if (_lines) _lines.show = false;
      if (_points) _points.show = false;
      removeClicks();
      clearCard();
      render();
    },

    update() {
      return refresh();
    },

    destroy() {
      layer.disable();
      _lines?.dispose();
      _points?.dispose();
      _lines = null;
      _points = null;
      _features.clear();
      _snapshot = null;
      _viewer = null;
      _panel = null;
    },

    getParams() {
      return {
        date: _date,
        end: spanEnd(),
        name: _name,
        strongest: _strongest,
        kinds: { ..._kinds },
      };
    },

    setParams(params = {}) {
      let changed = false;
      let redraw = false;
      if (
        typeof params.date === 'string' &&
        DATE_RE.test(params.date) &&
        params.date !== _date
      ) {
        _date = params.date;
        _selectedId = null;
        clearCard();
        _asOf = null;
        stopPlay();
        if (_end && _end <= _date) _end = '';
        else if (_end) {
          const last = spanDates(_date, _end).at(-1);
          _end = last && last !== _date ? last : '';
        }
        changed = true;
      }
      if (typeof params.end === 'string' && DATE_RE.test(params.end)) {
        const last =
          params.end <= _date ? '' : spanDates(_date, params.end).at(-1);
        const clamped = last && last !== _date ? last : '';
        if (clamped !== _end) {
          _end = clamped;
          _selectedId = null;
          clearCard();
          _asOf = null;
          stopPlay();
          changed = true;
        }
      }
      if (typeof params.name === 'string') {
        const name = params.name.trim().slice(0, 40);
        if (name !== _name) {
          _name = name;
          changed = true;
        }
      }
      if (params.kinds && typeof params.kinds === 'object') {
        const next = { ..._kinds };
        for (const key of KIND_KEYS) {
          if (typeof params.kinds[key] === 'boolean')
            next[key] = params.kinds[key];
        }
        if (!sameKinds(next, _kinds)) {
          _kinds = next;
          changed = true;
        }
      }
      if (
        typeof params.strongest === 'boolean' &&
        params.strongest !== _strongest
      ) {
        _strongest = params.strongest;
        redraw = true;
      }
      if (params.asOf === null) {
        _asOf = null;
        stopPlay();
        redraw = true;
      } else if (Number.isFinite(params.asOf)) {
        const limit = spanMinutes();
        const next = params.asOf >= limit ? null : Math.max(0, params.asOf);
        if (next !== _asOf) {
          _asOf = next;
          redraw = true;
        }
        stopPlay();
      }
      if (params.playing === true) startPlay();
      else if (params.playing === false) stopPlay();
      if (params.playing != null) redraw = true;
      if (params.frame === true) _frame = true;
      if (typeof params.focus === 'string') {
        _selectedId = params.focus || null;
        if (!_frame && _selectedId) publishCard();
      }
      if (changed && _enabled) {
        refresh();
        return true;
      }
      if (redraw || _selectedId || _frame) {
        rebuild();
        notifyRow();
      }
      return true;
    },

    getRowControls() {
      const snap = _snapshot;
      const tornadoes = snap?.tornadoes?.length || 0;
      const wind = snap?.wind?.length || 0;
      const hail = snap?.hail?.length || 0;
      const flood = snap?.flood?.length || 0;
      const winter = snap?.winter?.length || 0;
      const cyclones = snap?.cyclones?.length || 0;
      const derechos = (snap?.wind || []).filter((row) => row.derecho).length;
      const today = new Date().toISOString().slice(0, 10);
      const throughCap = addUtcDays(_date, 6);
      const info = _lastError
        ? _lastError
        : statusCopy({
            date: _date,
            end: spanEnd(),
            tornadoes,
            wind,
            hail,
            flood,
            winter,
            cyclones,
            derechos,
            trimmed: snap?.trimmed || {},
            pending: snap?.pending || [],
            name: _name,
            nameYears: snap?.nameYears || [],
            reports: snap?.reports || 'ready',
            kinds: _kinds,
            strongest: _strongest,
            clock: clockText(),
          });
      const limit = spanMinutes();
      return {
        legendCategorical: true,
        chips: [
          kindChip(
            'tornado',
            t('Tornadoes'),
            '#ff4d4d',
            t('Surveyed US tracks, colored by F or EF'),
          ),
          kindChip(
            'cyclone',
            t('Tropical cyclones'),
            '#ff7a45',
            t(
              'Hurricanes and typhoons. Worldwide since 1980. North Atlantic goes back further.',
            ),
          ),
          kindChip(
            'wind',
            t('Severe wind'),
            '#ff9a3c',
            t(
              'US thunderstorm wind and high wind. Derecho only when the report says so.',
            ),
          ),
          kindChip(
            'hail',
            t('Hail'),
            '#ffe14a',
            t('US hail reports, colored by size in inches'),
          ),
          kindChip(
            'flood',
            t('Flood'),
            '#4ea3ff',
            t(
              'Flash flood, flood, coastal flood, and storm-surge reports. Points, not a map of the water.',
            ),
          ),
          kindChip(
            'winter',
            t('Winter'),
            '#9db4ff',
            t('US blizzard, ice, winter storm, heavy snow, lake-effect snow'),
          ),
          {
            id: 'focus-strongest',
            group: t('Focus'),
            label: t('Strongest'),
            title: t(
              'Violent tornadoes and any with a death, hail of 2 inches or more, derecho and hurricane-force wind, deadly floods, blizzards and ice storms, hurricane-strength cyclones. A named storm still draws.',
            ),
            active: _strongest,
            params: { strongest: !_strongest },
          },
          {
            id: 'play-day',
            group: t('Clock'),
            label: _playing ? t('Pause') : t('Play'),
            title: t(
              'Step US reports by the time in the file. Cyclone tracks stay whole.',
            ),
            active: _playing,
            params: { playing: !_playing },
          },
          ...LANDMARKS.map((day) => ({
            id: day.id,
            group: t('Known days'),
            label: t(day.label),
            title: t(day.title),
            active:
              _date === day.date &&
              spanEnd() === (day.end || day.date) &&
              _name === day.name,
            params: {
              date: day.date,
              end: day.end || day.date,
              name: day.name,
              focus: '',
              frame: true,
            },
          })),
        ],
        slider: {
          id: 'as-of',
          label: t('Clock'),
          ariaLabel: t('Show US reports up to this time'),
          valueText: _asOf == null ? t('Whole span') : clockText(),
          previewText: (value) => {
            const minute = Number(value);
            if (!Number.isFinite(minute) || minute >= limit)
              return t('Whole span');
            const day = addUtcDays(_date, Math.floor(minute / 1440));
            const clock = minute % 1440;
            const hms = `${String(Math.floor(clock / 60)).padStart(2, '0')}:${String(clock % 60).padStart(2, '0')}:00`;
            return `${spokenDate(day)} ${clockLabel(hms) || ''}`.trim();
          },
          min: 0,
          max: limit,
          step: 60,
          value: _asOf == null ? limit : _asOf,
          commitOnChange: true,
          params: (value) => ({ asOf: Number(value) }),
        },
        fields: [
          {
            id: 'date',
            type: 'date',
            label: t('Date'),
            value: _date,
            min: '1842-01-01',
            max: today,
            params: (value) => ({
              date: value,
              end: spanEnd(),
              name: _name,
              focus: '',
              frame: true,
            }),
          },
          {
            id: 'end',
            type: 'date',
            label: t('Through'),
            value: spanEnd(),
            min: _date,
            max: throughCap < today ? throughCap : today,
            params: (value) => ({ end: value, focus: '', frame: true }),
          },
          {
            id: 'name',
            type: 'text',
            label: t('Name'),
            value: _name,
            placeholder: t('Katrina, Haiyan, Camille'),
            params: (value) => ({ name: value, focus: '', frame: true }),
          },
        ],
        legend: legendItems(_date, _kinds),
        info,
        infoTitle: honestTitle(),
        list: {
          ariaLabel: t('Storms on {date}', { date: spokenDate(_date) }),
          items: listItems(),
        },
      };
    },

    getStats() {
      return {
        count: _drawn,
        lastUpdate: _snapshot?.fetchedAt ?? null,
        stale: false,
        error: _lastError,
      };
    },
  };

  function kindChip(key, label, swatch, title) {
    return {
      id: `kind-${key}`,
      group: t('Show'),
      label,
      title,
      swatch,
      active: _kinds[key] === true,
      params: {
        kinds: { ..._kinds, [key]: !_kinds[key] },
        frame: false,
      },
    };
  }

  return layer;
}

function spokenDay(ms) {
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toISOString().slice(0, 10);
}

function pretty(name) {
  const text = String(name || '').trim();
  if (!text || /^(UNNAMED|NOT_NAMED|NO_NAME)$/i.test(text)) return t('Unnamed');
  return text
    .toLowerCase()
    .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}
