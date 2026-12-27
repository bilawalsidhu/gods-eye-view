import { formatNumber, t, tn } from '../../i18n/index.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { drawOf, findFrame } from '../../render/rendererOf.js';
import { inputFor } from '../../input/dispatcher.js';
import { createHorizonCull } from '../../render/horizonCull.js';
import { ERA_LABELS, describeUfoEncounter } from './cards.js';
import { ERA_COLORS, UFO_ERAS, eraOf } from './eras.js';

export * from './records.js';
export * from './cards.js';
export * from './eras.js';
export { createUfoEncountersSource } from './source.js';

export const UFO_ENCOUNTERS_LAYER_ID = 'ufo-encounters';
const PICK_PREFIX = 'ufo-encounter:';

/**
 * Crisp SVG globe pin for UFO / UAP encounters: glowing tactical reticle ring
 * with a clean silhouette disc in the era colour, rasterized at 144 px.
 */
function ufoMarkerImage(color, selected = false) {
  const stroke = selected ? '#ffffff' : 'rgba(255,255,255,0.92)';
  const ring = selected ? `<circle cx="18" cy="18" r="17" fill="none" stroke="${color}" stroke-width="1.8" opacity="0.9"/>` : '';
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 36 36">` +
    ring +
    `<circle cx="18" cy="18" r="13.5" fill="#0b101b" stroke="${color}" stroke-width="2.4"/>` +
    `<ellipse cx="18" cy="19.5" rx="8.5" ry="3.2" fill="${color}"/>` +
    `<path d="M13 18.5a5 4.2 0 0 1 10 0z" fill="${stroke}"/>` +
    `<circle cx="14" cy="19.7" r="0.9" fill="#0b101b"/>` +
    `<circle cx="18" cy="20.1" r="0.9" fill="#0b101b"/>` +
    `<circle cx="22" cy="19.7" r="0.9" fill="#0b101b"/>` +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * UFO / UAP Encounters: historical geocoded case files fetched live from the
 * UFO115 Evidence Timeline open-attribution JSON feed, with era chips and an
 * anchored flyout-style incident card linking to each full dossier.
 */
export function createUfoEncountersLayer({
  source,
  picking = null,
  pointer = null,
  openExternal = null,
  now = () => Date.now(),
  input = (viewer) => inputFor(viewer),
} = {}) {
  if (typeof source?.getSnapshot !== 'function') {
    throw new TypeError('UFO Encounters layer requires a source with getSnapshot');
  }

  let _viewer = null;
  let _panel = null;
  let _markers = null;
  let _enabled = false;
  let _records = new Map();
  let _pins = [];
  let _era = 'all';
  let _selectedId = null;
  let _request = null;
  let _clickHandler = null;
  let _lastUpdatedAt = null;
  let _lastError = null;
  const _selectionListeners = new Set();

  const _markerImages = new Map();
  for (const era of UFO_ERAS) {
    _markerImages.set(era, ufoMarkerImage(ERA_COLORS[era], false));
    _markerImages.set(`${era}:selected`, ufoMarkerImage(ERA_COLORS[era], true));
  }

  const _horizon = createHorizonCull({
    getViewer: () => _viewer,
    getPoints: () => _pins,
    onChange: () => render(),
  });

  function requestRender() {
    if (_viewer) findFrame(_viewer)?.requestRender(UFO_ENCOUNTERS_LAYER_ID);
  }

  function notifySelection() {
    const selected = getSelected();
    for (const listener of _selectionListeners) {
      try {
        listener(selected);
      } catch {
        // Listener errors must not break layer selection state.
      }
    }
  }

  function getSelected() {
    if (!_selectedId) return null;
    const record = _records.get(_selectedId);
    return record || null;
  }

  function visibleRecords() {
    const list = [];
    for (const record of _records.values()) {
      if (_era !== 'all' && eraOf(record) !== _era) continue;
      list.push(record);
    }
    return list;
  }

  function render() {
    if (!_markers) return;
    const shown = _enabled ? visibleRecords() : [];
    const items = [];
    for (const record of shown) {
      const selected = record.id === _selectedId;
      const era = eraOf(record);
      items.push({
        id: `${PICK_PREFIX}${record.id}`,
        position: fromDegrees(record.lng, record.lat, 0),
        image: _markerImages.get(selected ? `${era}:selected` : era),
        width: selected ? 30 : 22,
        height: selected ? 30 : 22,
        scale: 1,
      });
    }
    _markers.set(items);
    requestRender();
    _panel?.updateLayerCount?.(UFO_ENCOUNTERS_LAYER_ID, shown.length);
  }

  function clearSelection() {
    if (!_selectedId) return;
    _selectedId = null;
    notifySelection();
  }

  function selectById(id) {
    if (!id || !_records.has(id)) {
      clearSelection();
      render();
      return null;
    }
    _selectedId = id;
    notifySelection();
    render();
    return _records.get(id);
  }

  function pickedRecordId(pickId) {
    if (typeof pickId !== 'string' || !pickId.startsWith(PICK_PREFIX)) {
      return null;
    }
    const id = pickId.slice(PICK_PREFIX.length);
    return _records.has(id) ? id : null;
  }

  function installClickHandler() {
    if (!picking || _clickHandler || !_viewer) return;
    picking.registerPickOwner(
      UFO_ENCOUNTERS_LAYER_ID,
      (pickedId) =>
        typeof pickedId === 'string' && pickedId.startsWith(PICK_PREFIX),
    );
    let clicks = null;
    try {
      clicks = input(_viewer) ?? null;
    } catch {
      clicks = null;
    }
    if (!clicks) return;
    _clickHandler = clicks.onClick((click) => {
      if (pointer && !pointer.isPointerFree()) return;
      const picked = click.topHit;
      const pickId = picked ? (picking.resolvePickId(picked) ?? null) : null;
      const id = pickedRecordId(pickId);
      if (id) {
        selectById(id);
        return;
      }
      if (pickId && picking.isOwnedByOtherLayer(UFO_ENCOUNTERS_LAYER_ID, pickId)) {
        return;
      }
      if (_selectedId) {
        clearSelection();
        render();
      }
    });
  }

  function removeClickHandler() {
    _clickHandler?.();
    _clickHandler = null;
    picking?.unregisterPickOwner(UFO_ENCOUNTERS_LAYER_ID);
  }

  function eraCounts() {
    const counts = Object.fromEntries(UFO_ERAS.map((e) => [e, 0]));
    for (const record of _records.values()) {
      counts[eraOf(record)] = (counts[eraOf(record)] || 0) + 1;
    }
    return counts;
  }

  function getControls() {
    const counts = eraCounts();
    const total = _records.size;
    return [
      {
        id: 'era',
        kind: 'chips',
        label: t('Era'),
        value: _era,
        options: [
          {
            value: 'all',
            label: t('All'),
            count: total,
          },
          ...UFO_ERAS.map((era) => ({
            value: era,
            label: t(ERA_LABELS[era]),
            color: ERA_COLORS[era],
            count: counts[era] || 0,
          })),
        ],
      },
    ];
  }

  function applyControl(id, value) {
    if (id !== 'era') return false;
    const next = value === 'all' || UFO_ERAS.includes(value) ? value : 'all';
    if (next === _era) return false;
    _era = next;
    if (_selectedId) {
      const sel = _records.get(_selectedId);
      if (!sel || (_era !== 'all' && eraOf(sel) !== _era)) {
        clearSelection();
      }
    }
    render();
    return true;
  }

  const layer = {
    id: UFO_ENCOUNTERS_LAYER_ID,
    name: 'UFO / UAP Encounters',
    icon: '🛸',
    source: 'UFO115 Evidence Timeline',
    updateInterval: 6 * 60 * 60 * 1000,

    init(viewer, { panel = null } = {}) {
      if (_viewer) throw new Error('UFO Encounters layer is already initialized');
      _viewer = viewer;
      _panel = panel;
      _markers = drawOf(viewer).icons({
        id: 'ufo-encounters:markers',
        blend: 'translucent',
        drawOrder: spriteDrawOrder(UFO_ENCOUNTERS_LAYER_ID),
        show: false,
      });
    },

    enable() {
      _enabled = true;
      if (_markers) _markers.show = true;
      installClickHandler();
      if (_pins.length) _horizon.update();
      render();
    },

    disable() {
      _enabled = false;
      _request?.abort();
      _request = null;
      if (_markers) _markers.show = false;
      removeClickHandler();
      clearSelection();
      _horizon.stop();
      render();
    },

    async update() {
      if (!_enabled || !_markers) return false;
      _request?.abort();
      const request = new AbortController();
      _request = request;
      try {
        const snapshot = await source.getSnapshot({ signal: request.signal });
        if (request.signal.aborted || _request !== request || !_enabled) {
          return false;
        }
        _records = new Map(snapshot.records.map((r) => [r.id, r]));
        _pins = snapshot.records.map((r) => ({
          id: r.id,
          position: fromDegrees(r.lng, r.lat, 0),
        }));
        _lastUpdatedAt = now();
        _lastError = null;
        if (_selectedId && !_records.has(_selectedId)) {
          clearSelection();
        }
        _horizon.update();
        render();
        return true;
      } catch (error) {
        if (request.signal.aborted) return false;
        _lastError = error?.message || 'UFO / UAP Encounters unavailable';
        return false;
      } finally {
        if (_request === request) _request = null;
      }
    },

    getCount() {
      return _enabled ? visibleRecords().length : 0;
    },

    getRecords() {
      return visibleRecords();
    },

    getSelected,
    selectById,
    clearSelection,

    subscribeSelection(listener) {
      if (typeof listener !== 'function') return () => {};
      _selectionListeners.add(listener);
      listener(getSelected());
      return () => _selectionListeners.delete(listener);
    },

    describeEncounter(record) {
      return describeUfoEncounter(record);
    },

    openDossier(record) {
      if (record?.url && typeof openExternal === 'function') {
        openExternal(record.url);
      }
    },

    getControls,
    applyControl,

    getStatus() {
      if (_lastError && !_records.size) {
        return { state: 'error', message: _lastError };
      }
      const count = visibleRecords().length;
      return {
        state: 'ready',
        count,
        updatedAt: _lastUpdatedAt,
        summary: tn(
          '{count} case file',
          '{count} case files',
          count,
          { count: formatNumber(count) },
        ),
      };
    },

    destroy() {
      layer.disable();
      _markers?.destroy?.();
      _markers = null;
      _viewer = null;
      _panel = null;
      _records.clear();
      _pins = [];
      _selectionListeners.clear();
    },
  };

  return layer;
}
