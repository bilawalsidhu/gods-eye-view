import { t } from '../../i18n/index.js';
import { findGlobe } from '../../render/rendererOf.js';
import { NO_IMAGERY_HOST, resolveImageryHost } from '../../maps/imageryHost.js';
import {
  DEFAULT_NIGHT_LIGHT_MODE,
  NIGHT_LIGHT_MODES,
  nightLightsDay,
  nightLightsTemplate,
} from './model.js';
export * from './model.js';

const ALPHA = 0.9;
// GIBS EPSG:3857 tiles do not exist beyond the Web-Mercator limit.
const MERCATOR_LAT_LIMIT = 85.0511;

/**
 * Own one draped night-lights image. It has no data to fetch or parse: it
 * mounts a NASA GIBS tile layer through the globe port's imagery
 * (`findGlobe(viewer).imagery`), which drapes it on whichever surface the
 * map stack shows, and mounts it again when that surface changes.
 */
export function createNightLightsLayer({
  imageryOf = (viewer) => findGlobe(viewer)?.imagery ?? null,
  host = resolveImageryHost,
  requestRender = () => {},
  now = () => Date.now(),
} = {}) {
  let _viewer = null;
  let _tileset = null;
  let _enabled = false;
  let _mode = DEFAULT_NIGHT_LIGHT_MODE;
  /** @type {{layer: object, collection: object, key: string}|null} */
  let _mounted = null;
  let _hostKind = 'none';
  let _lastUpdate = null;
  let _controlsListener = null;

  function unmount() {
    if (!_mounted) return;
    try {
      _mounted.layer.remove();
    } catch {
      /* the renderer is already gone */
    }
    _mounted = null;
  }

  // Bring what is mounted in line with the mode, the day and the current host.
  function sync() {
    const target = _enabled
      ? host({ viewer: _viewer, tileset: _tileset }) || {
          collection: null,
          kind: 'none',
        }
      : { collection: null, kind: 'none' };
    _hostKind = target.kind;
    const nowMs = now();
    const key = `${_mode}:${nightLightsDay(_mode, nowMs)}`;
    if (
      _mounted &&
      (_mounted.collection !== target.collection || _mounted.key !== key)
    )
      unmount();
    if (!target.collection || _mounted) return;
    const spec = NIGHT_LIGHT_MODES[_mode];
    const imagery = imageryOf(_viewer);
    if (!imagery) {
      _hostKind = 'none';
      return;
    }
    const layer = imagery.add({
      kind: 'xyz',
      url: nightLightsTemplate(_mode, nowMs),
      subdomains: ['a', 'b', 'c'],
      minLevel: 0,
      maxLevel: spec.maxLevel,
      tiling: 'webMercator',
      rectangle: {
        west: -180,
        south: -MERCATOR_LAT_LIMIT,
        east: 180,
        north: MERCATOR_LAT_LIMIT,
      },
      credit: { text: 'NASA GIBS / Black Marble' },
      shows: 'night-lights',
    });
    layer.alpha = ALPHA;
    _mounted = { layer, collection: target.collection, key };
    _lastUpdate = nowMs;
    requestRender('night-lights');
  }

  const layer = {
    id: 'night-lights',
    name: 'Night Lights',
    icon: '🌃',
    source: 'NASA GIBS',
    // No feed to poll; this only notices a changed map surface or a new day.
    updateInterval: 5000,

    init(viewer, { panel = null } = {}) {
      if (_viewer) throw new Error('Night lights layer is already initialized');
      _viewer = viewer;
      // The panels' handle: invalidated when the row's controls change.
      _controlsListener = panel ? () => panel.invalidate() : null;
      _enabled = false;
    },

    enable() {
      _enabled = true;
      sync();
    },

    disable() {
      _enabled = false;
      unmount();
      _hostKind = 'none';
      requestRender('night-lights');
    },

    async update() {
      if (!_enabled) return false;
      sync();
      return Boolean(_mounted);
    },

    destroy() {
      layer.disable();
      _viewer = null;
      _tileset = null;
      _lastUpdate = null;
    },

    /** The photoreal tileset, for draping while the globe is hidden. */
    attachTileset(tileset) {
      _tileset = tileset || null;
      if (_enabled) sync();
    },

    getRowControls() {
      return {
        chips: Object.entries(NIGHT_LIGHT_MODES).map(([mode, spec]) => ({
          id: mode,
          label: t(spec.label),
          title: t(spec.title),
          active: mode === _mode,
          params: { mode },
        })),
        info:
          _enabled && _hostKind === 'none'
            ? NO_IMAGERY_HOST
            : `${NIGHT_LIGHT_MODES[_mode].label} · ${nightLightsDay(_mode, now())}`,
      };
    },

    getParams() {
      return { mode: _mode };
    },

    setParams(params = {}) {
      if (!(params.mode in NIGHT_LIGHT_MODES) || params.mode === _mode)
        return false;
      _mode = params.mode;
      if (_enabled) sync();
      _controlsListener?.();
      return true;
    },

    getStats() {
      return {
        count: _mounted ? 1 : 0,
        mode: _mode,
        day: nightLightsDay(_mode, now()),
        host: _hostKind,
        lastUpdate: _lastUpdate,
        error: _enabled && _hostKind === 'none' ? NO_IMAGERY_HOST : null,
      };
    },
  };
  return layer;
}
