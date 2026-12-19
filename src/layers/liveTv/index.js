import { COUNTRY_CENTRES } from '../../data/homeCountries.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { t } from '../../i18n/index.js';
import { findCamera } from '../../render/rendererOf.js';
import { normalizeLiveTvCatalog, resolveLiveTvCountry } from './catalog.js';

export const LIVE_TV_LAYER_ID = 'live-tv';
export const LIVE_TV_OVERLAY_ID = 'live-tv-countries';
export const LIVE_TV_REFRESH_MS = 24 * 60 * 60 * 1000;
const COUNTRY_MARKER_MAX_DISTANCE_M = 50_000_000;

function countryName(code, locale = 'en') {
  return typeof Intl.DisplayNames === 'function'
    ? new Intl.DisplayNames([locale, 'en'], { type: 'region' }).of(code) || code
    : code;
}

function emptyCatalog() {
  return { updatedAt: '', totalChannels: 0, countries: [] };
}

export function createLiveTvLayer({ source, services = {} }) {
  if (typeof source?.getCatalog !== 'function')
    throw new TypeError('Live TV catalog source is required');

  let viewer = null;
  let enabled = false;
  let destroyed = false;
  let catalog = emptyCatalog();
  let selectedCountryCode = '';
  let query = '';
  let category = 'all';
  let loading = false;
  let error = null;
  let playbackState = 'idle';
  let playbackError = null;
  let currentChannel = null;
  let player = null;
  let lifecyclePresentation = null;
  let requestGeneration = 0;
  let playbackGeneration = 0;
  const listeners = new Set();

  const countryIndex = () =>
    new Map(catalog.countries.map((row) => [row.code, row]));
  const channelIndex = () =>
    new Map(
      catalog.countries.flatMap((row) =>
        row.channels.map((channel) => [channel.id, channel]),
      ),
    );

  function visibleChannels() {
    const countries = countryIndex();
    const rows = selectedCountryCode
      ? [countries.get(selectedCountryCode)].filter(Boolean)
      : catalog.countries;
    const normalizedQuery = query.toLocaleLowerCase();
    return rows
      .flatMap((row) => row.channels)
      .filter(
        (channel) =>
          (category === 'all' ||
            channel.categories.some(
              (item) => item.toLocaleLowerCase() === category,
            )) &&
          (!normalizedQuery ||
            `${channel.name} ${channel.network} ${channel.categories.join(' ')}`
              .toLocaleLowerCase()
              .includes(normalizedQuery)),
      );
  }

  function getUIState() {
    const categories = [
      ...new Set(
        catalog.countries.flatMap((row) =>
          row.channels.flatMap((channel) =>
            channel.categories.map((item) => item.toLocaleLowerCase()),
          ),
        ),
      ),
    ].sort();
    return Object.freeze({
      enabled,
      loading,
      error,
      updatedAt: catalog.updatedAt,
      totalChannels: catalog.totalChannels,
      countries: catalog.countries.map((row) => ({
        code: row.code,
        name: countryName(row.code),
        count: row.count,
      })),
      countryCode: selectedCountryCode,
      query,
      category,
      categories,
      channels: visibleChannels(),
      currentChannel,
      playbackState,
      playbackError,
      muted: player?.muted ?? false,
      volume: player?.volume ?? 0.8,
      canPlay: Boolean(player),
    });
  }

  function emit() {
    publishCountryMarkers();
    const snapshot = getUIState();
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch {
        // A broken view must not interrupt layer state transitions.
      }
    }
  }

  function publishCountryMarkers() {
    const { setOverlayEntries, setOverlaySourceVisible } =
      services.overlays || {};
    if (!enabled || !catalog.countries.length || !setOverlayEntries) {
      services.overlays?.clearOverlaySource?.(LIVE_TV_OVERLAY_ID);
      setOverlaySourceVisible?.(LIVE_TV_OVERLAY_ID, false);
      return;
    }
    const entries = catalog.countries.flatMap((row) => {
      const centre = COUNTRY_CENTRES[row.code];
      if (!centre) return [];
      const name = countryName(row.code);
      return [
        {
          id: row.code,
          position: fromDegrees(centre[1], centre[0]),
          variant: 'label',
          paintLane: 'ambient-label',
          collisionGroup: 'ambient-label',
          priority: Math.min(20, row.count),
          title: `${row.code} · ${row.count}`,
          accent: '#00d4ff',
          interactive: true,
          accessibilityLabel: `${t('Country')}: ${name}, ${row.count} ${t('channels')}`,
          activationStatus: name,
          activate: () => selectCountry(row.code),
          anchorRadiusPx: 12,
          minAnchorGapPx: 4,
          verticalOnly: true,
          placement: 'above',
          gapPx: 5,
          stateless: true,
          horizonCull: true,
          terrainOcclusion: false,
          maxDistance: COUNTRY_MARKER_MAX_DISTANCE_M,
        },
      ];
    });
    setOverlayEntries(LIVE_TV_OVERLAY_ID, entries, {
      cohortLimit: 100,
      collisionCapacity: 100,
      moving: false,
    });
    setOverlaySourceVisible(LIVE_TV_OVERLAY_ID, true);
  }

  function selectCountry(value, { flyTo = true } = {}) {
    const country = resolveLiveTvCountry(value, catalog.countries);
    if (!country) return false;
    selectedCountryCode = country.code;
    if (flyTo && viewer) {
      const centre = COUNTRY_CENTRES[country.code];
      const camera = findCamera(viewer);
      if (centre && camera)
        camera.flyTo(
          { lon: centre[1], lat: centre[0], height: 2_000_000 },
          { durationS: 2 },
        );
    }
    emit();
    return true;
  }

  async function loadCatalog({ signal } = {}) {
    const generation = ++requestGeneration;
    loading = true;
    error = null;
    emit();
    try {
      const next = normalizeLiveTvCatalog(await source.getCatalog({ signal }));
      if (destroyed || generation !== requestGeneration) return false;
      catalog = next;
      if (!catalog.countries.some((row) => row.code === selectedCountryCode))
        selectedCountryCode =
          catalog.countries.find((row) => row.code === 'US')?.code ||
          catalog.countries[0]?.code ||
          '';
      loading = false;
      error = null;
      emit();
      return true;
    } catch (cause) {
      if (destroyed || generation !== requestGeneration) return false;
      loading = false;
      error = cause instanceof Error ? cause.message : String(cause);
      emit();
      throw cause;
    }
  }

  async function playChannel(channelId) {
    const channel = channelIndex().get(channelId);
    if (!channel) throw new Error('TV channel is not in the loaded catalog');
    if (!player) throw new Error('Live TV player is not available');
    const generation = ++playbackGeneration;
    selectedCountryCode = channel.countryCode;
    currentChannel = channel;
    playbackState = 'loading';
    playbackError = null;
    emit();
    const failures = [];
    for (const stream of channel.streams) {
      try {
        const played = await player.play(channel, stream);
        if (generation !== playbackGeneration) return false;
        if (!played) throw new Error('The stream did not start playing');
        playbackState = 'playing';
        playbackError = null;
        emit();
        return true;
      } catch (cause) {
        if (generation !== playbackGeneration) return false;
        failures.push(cause instanceof Error ? cause.message : String(cause));
      }
    }
    playbackState = 'error';
    playbackError = failures.join('; ') || 'No playable stream is available';
    emit();
    throw new Error(`${channel.name}: ${playbackError}`);
  }

  async function nextChannel({ direction = 1, workingOnly = true } = {}) {
    const channels = visibleChannels();
    if (!channels.length)
      throw new Error('No TV channels match the current filters');
    const currentIndex = channels.findIndex(
      (channel) => channel.id === currentChannel?.id,
    );
    const start = currentIndex < 0 ? (direction > 0 ? -1 : 0) : currentIndex;
    const attempts = workingOnly ? channels.length : 1;
    let lastError;
    for (let offset = 1; offset <= attempts; offset += 1) {
      const index =
        (start + direction * offset + channels.length) % channels.length;
      try {
        return await playChannel(channels[index].id);
      } catch (cause) {
        lastError = cause;
        if (!workingOnly) throw cause;
      }
    }
    throw lastError || new Error('No working TV channel was found');
  }

  const layer = {
    id: LIVE_TV_LAYER_ID,
    name: 'Live TV',
    icon: '▣',
    source: 'iptv-org',
    updateInterval: LIVE_TV_REFRESH_MS,

    init(scene) {
      viewer = scene;
      destroyed = false;
    },

    async enable() {
      enabled = true;
      emit();
      await loadCatalog();
    },

    async update() {
      if (enabled && !loading) await loadCatalog();
    },

    async disable() {
      enabled = false;
      requestGeneration += 1;
      await layer.stopPlayback();
      emit();
    },

    async destroy() {
      destroyed = true;
      requestGeneration += 1;
      playbackGeneration += 1;
      enabled = false;
      const activePlayer = player;
      player = null;
      services.overlays?.clearOverlaySource?.(LIVE_TV_OVERLAY_ID);
      services.overlays?.setOverlaySourceVisible?.(LIVE_TV_OVERLAY_ID, false);
      catalog = emptyCatalog();
      selectedCountryCode = '';
      currentChannel = null;
      loading = false;
      error = null;
      playbackState = 'idle';
      playbackError = null;
      viewer = null;
      listeners.clear();
      if (activePlayer) await activePlayer.stop();
    },

    setLifecyclePresentation(value = {}) {
      lifecyclePresentation = value;
      enabled = value.enabled === true;
      emit();
    },

    getStats() {
      return {
        count: catalog.totalChannels,
        countries: catalog.countries.length,
        selected: selectedCountryCode || null,
        playing: currentChannel?.id || null,
        loading,
        error,
        lastUpdate: catalog.updatedAt ? Date.parse(catalog.updatedAt) : null,
      };
    },

    getUIState,
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      listener(getUIState());
      return () => listeners.delete(listener);
    },
    getRowControls() {
      return {
        chips: [
          {
            id: 'live-tv-catalog-count',
            label: `${catalog.totalChannels} ${t('channels')} · ${catalog.countries.length} ${t('countries')}`,
          },
        ],
        lines: error ? [{ id: 'error', text: error }] : [],
      };
    },
    selectCountry,
    setSearch(value) {
      query = String(value || '').slice(0, 100);
      emit();
    },
    setCategory(value) {
      category =
        value === 'all' ? 'all' : String(value || '').toLocaleLowerCase();
      emit();
    },
    findChannel(
      value,
      { countryCode = selectedCountryCode, category: filter = 'all' } = {},
    ) {
      const needle = String(value || '')
        .trim()
        .toLocaleLowerCase();
      if (!needle) return null;
      const rows = countryCode
        ? [countryIndex().get(countryCode)].filter(Boolean)
        : catalog.countries;
      const channels = rows
        .flatMap((row) => row.channels)
        .filter(
          (channel) =>
            filter === 'all' ||
            channel.categories.some(
              (item) => item.toLocaleLowerCase() === filter,
            ),
        );
      return (
        channels.find(
          (channel) => channel.name.toLocaleLowerCase() === needle,
        ) ||
        channels.find((channel) =>
          channel.name.toLocaleLowerCase().startsWith(needle),
        ) ||
        channels.find((channel) =>
          channel.name.toLocaleLowerCase().includes(needle),
        ) ||
        null
      );
    },
    playChannel,
    nextChannel,
    async pausePlayback() {
      if (!player || playbackState !== 'playing') return false;
      await player.pause();
      playbackState = 'paused';
      emit();
      return true;
    },
    async resumePlayback() {
      if (!player || playbackState !== 'paused') return false;
      await player.resume();
      playbackState = 'playing';
      emit();
      return true;
    },
    async stopPlayback() {
      playbackGeneration += 1;
      if (player) await player.stop();
      playbackState = 'idle';
      playbackError = null;
      currentChannel = null;
      emit();
      return true;
    },
    setMuted(value) {
      if (!player) return false;
      player.setMuted(Boolean(value));
      emit();
      return player.muted === Boolean(value);
    },
    setVolume(value) {
      if (!player || !Number.isFinite(Number(value))) return false;
      player.setVolume(Number(value));
      emit();
      return Math.abs(player.volume - Number(value)) < 0.001;
    },
    setPlaybackState(state, message = null) {
      playbackState = state;
      playbackError = message;
      emit();
    },
    setPlayer(value) {
      player = value;
      emit();
    },
    getLifecyclePresentation: () => lifecyclePresentation,
  };
  return layer;
}
