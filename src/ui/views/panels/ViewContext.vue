<script>
import { shallowRef } from 'vue';

// Keep the heading at its measured height when the view returns after a pick.
const place = shallowRef(null);
let placeRequest = null;
</script>

<script setup>
import { useAgeTick } from '../../useAgeTick.js';
import { collectShownAges, scheduleAgeTick } from '../../ageTick.js';
import { createWorldAgeWatch } from '../../worldAgeWatch.js';
import { worldClock } from '../../../time/worldClock.js';
import { useWorldTimeStore } from '../../stores/worldTime.js';
import { computed, defineComponent, h, inject, nextTick, onBeforeUnmount, onBeforeUpdate, onMounted, onUpdated, ref, watch } from 'vue';
import { focusedRow, replacementRow } from '../../cardFocus.js';
import { storeToRefs } from 'pinia';
import { contextNeedle, contextSearchText, matchesMissionSearch } from '../../contextSearch.js';
import { formatNumber, getLocale, t, tn } from '../../../i18n/index.js';
import { nearestCity } from '../../../data/wikidataCities.js';
import { isTimeZone, zonedParts } from '../../../data/railTimeZones.js';
import { weatherPoint } from '../../viewWeather.js';
import ViewWeather from './ViewWeather.vue';
import { useSmartLayersStore } from '../../stores/smartLayers.js';
import { composeViewRows, viewMeasure, INSPECTOR_PULSE_MS, aircraftOverheadView, supportsLocalScopes, useEntityCardStore } from '../../stores/entityCard.js';
import { frameMissing, layerColorScale, overlayStatus, readViewGroups } from '../../viewGroups.js';
import { startPanelsCovered } from '../../coveredStartPanels.js';
import { revealDataLayers, usePanelChromeStore } from '../../stores/panelChrome.js';
import { PANEL_LABEL_KEYS, layerSourceText, shownLayerName } from '../../layerNames.js';
import { translateFeedError, translateStatusMessage } from '../../statusText.js';
import { entityKind, recordRow } from '../../../data/entityContext.js';
import { placeIdentity, viewPin, viewPlaceName } from '../../placeCard.js';
import { beyondOnlyHead, isOverheadLayer, overheadFold } from '../../inspectorOverhead.js';
import { overheadRangeKm } from '../../contextRadius.js';
import { weatherFacts, weatherLook } from '../../spotConditions.js';
import { WEATHER_PANEL_LAYER_IDS, imageryDayButton, imageryInInspect, lastLoadedCounts, waitForImageryDay, waitForImageryInInspect } from '../../contextLists.js';
import { clockLine, contextAgeShort, contextAgeText, dayLengthForDay, daylightDay, solarDay } from '../../contextTime.js';
import { SUGGESTED_LAYERS_SHOWN, suggestLayers } from '../../layerSuggestions.js';
import { FIELD_ICONS, fieldReading } from '../../fieldReading.js';
import { displayDay, displayMetres } from '../../../layers/recentImagery/display.js';
import { useLayerFinderStore } from '../../stores/layerFinder.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import ContextRadius from './ContextRadius.vue';
import LayerCard from './LayerCard.vue';
import LayerFilters from './LayerFilters.vue';
import { filtersInCard } from '../../entityCardFacts.js';
import FilteredOut from './FilteredOut.vue';
import { listCardMemory } from '../../kit/ContextListCard.vue';
import ContextBreakdownBar from './ContextBreakdownBar.vue';
import ContextSummary from './ContextSummary.vue';
import FieldPill from './FieldPill.vue';
import NearbyMissions from './NearbyMissions.vue';
import AltitudeGraph from './AltitudeGraph.vue';
import SuggestedLayers from './SuggestedLayers.vue';
import { MISSIONS_LAYER, flightsFeedStatus, formatCappedCounts, inspectorFeedLabel, inspectorHasLayers, inspectorLayerRows, layerKindOf, presentLayerRow, showsPointWeather, splitBar, shownApart } from '../../layerRowState.js';
import { inspectorScopeLabel, inspectorViewScale } from '../../inspectorSpatialIndex.js';
import { COUNT_TILE_LAYERS, LAYER_COUNTS_REFETCH_MS, COUNT_TILE_PAGE, countLayerRank, selectCountTiles, worldwideCountOf } from '../../layerCounts.js';
import { formatCockpitCoordinatePair } from '../../cockpitPresentation.js';
import { useLayerCountsStore } from '../../stores/layerCounts.js';
import { usePinnedStore } from '../../stores/pinned.js';
import { COUNT_TILE_FIELDS, LAYER_CARD_FIELDS, keepItems, keepRecord, sameFields, sameValue } from '../../keepShown.js';
import { useSpaceMissionsStore } from '../../stores/spaceMissions.js';

// The Inspector refreshes after the camera settles and while it is visible.
// Data Layers owns layer switches.
const store = useEntityCardStore();
const smart = useSmartLayersStore();
// A layer whose filters live in its card (FIRMS) shows them under its list.
const finder = useLayerFinderStore();
const chrome = usePanelChromeStore();
// The pointer to Data Layers has nothing to open while that panel is open.
// Open and in view: chat beside the search bar can cover it.
const dataLayersOpen = computed(() => chrome.panels['data-panel']?.collapsed === false && !startPanelsCovered.value);
const { panels } = storeToRefs(chrome);
const hasDataLayers = computed(() => Boolean(panels.value['data-panel']));
const { view, viewWeather } = storeToRefs(store);
const counts = useLayerCountsStore();
const missions = useSpaceMissionsStore();
const missionSetAside = inject('missionSetAside', computed(() => false));
const props = defineProps({ listSearchMatches: Boolean, inlineCamera: Boolean, inlineSpatialCard: Boolean });
const emit = defineEmits(['keyboardSelection', 'layerCardOpened']);
const tick = ref(0);
const replayAt = shallowRef(null);
const replaying = computed(() => replayAt.value !== null);
// Shares WorldTimeline's singleton store so silent coverage loss still reveals Back to live; WorldTimeline mounts it in the standard shell.
const worldTime = useWorldTimeStore();
const replayWithoutTimeline = computed(() => !worldTime.time.live && !worldTime.time.span);
// Resample when Context becomes visible or returns to Live between ticks.
const inspectorNow = computed(() => {
  void tick.value;
  void store.inspector.shown;
  void replaying.value;
  return Date.now();
});
const doc = globalThis.document;
const visible = () => doc?.visibilityState !== 'hidden';
let timer = null;
// Inspect mounts this view while nothing is selected. Other tabs unmount it,
// and a hidden page skips its ticks.
onMounted(() => {
  timer = setInterval(() => {
    if (!visible() || !store.inspector.shown) return;
    tick.value++;
    store.pulseInspector();
  }, INSPECTOR_PULSE_MS);
});
onBeforeUnmount(() => {
  clearInterval(timer);
});

// The summary uses camera height. A tilted local view can also see the horizon.
const globeView = computed(() => store.scopeTier?.globe ?? false);
// The view's band on the shared zoom ladder (data/viewBands.js): 0 Globe ..
// 6 District. The overhead range describes a place, so it shows from Regional down.
const viewBand = computed(() => store.scopeTier?.band ?? 0);
const placeScale = computed(() => viewBand.value >= 3);
// The view's centre is read when the camera stops, so what is read there shows
// only while the last stop's tier has it too.
const pointReads = computed(() => !globeView.value && !store.settledTier?.globe);
const pointWeather = computed(() => [store.scopeTier, store.settledTier].every((tier) => showsPointWeather(tier, props.inlineCamera)));

// The city at (or nearest to) the middle of the view, from the bundled cities
// pack: no place service is asked.
const placeKey = (center) => `${center.lat.toFixed(2)},${center.lon.toFixed(2)}`;
watch(
  view,
  async (current) => {
    if (!current) return;
    const key = placeKey(current.center);
    if (key === placeRequest?.key) return;
    const request = { key };
    placeRequest = request;
    const city = await nearestCity(current.center.lat, current.center.lon).catch(() => null);
    if (placeRequest !== request) return;
    place.value = { key, city };
    if (!city) placeRequest = null;
  },
  { immediate: true },
);
const viewPlace = computed(() => {
  const at = view.value?.center;
  const lookup = place.value;
  return at && lookup?.key === placeKey(at) ? lookup.city : null;
});
const placeName = computed(() => viewPlaceName(viewPlace.value));
const centerCoordinates = computed(() => {
  const at = view.value?.center;
  if (!at) return '';
  return formatCockpitCoordinatePair(at.lat, at.lon);
});
// This control saves the camera's current view.
const pinned = usePinnedStore();
const headerPin = computed(() => viewPin(store.view, viewPlace.value));
const headerPinned = computed(() => Boolean(headerPin.value && pinned.isPinned(headerPin.value.key)));
const headerPinLabel = computed(() => headerPinned.value ? t('Unpin this view') : t('Pin this view'));
function toggleHeaderPin() {
  if (headerPin.value) pinned.toggle(headerPin.value);
}

const weather = computed(() => viewWeather.value?.reading ?? null);
const weatherFailed = computed(() => Boolean(viewWeather.value?.failed));
const viewZone = computed(() => {
  const point = weatherPoint(view.value?.center);
  const zone = viewWeather.value?.zone;
  return point && zone?.point === point ? zone : null;
});
const sceneZone = computed(() => {
  const zone = viewZone.value;
  if (!replaying.value) return zone;
  // Replay drops the live UTC offset, which can belong to another season.
  const name = zone?.timeZone;
  return isTimeZone(name) ? { timeZone: name } : null;
});
// Historical offsets can include seconds. Cache the local minute boundary
// so playback frames need no time zone lookup.
const nextLocalMinute = computed(() => {
  const at = replayAt.value;
  const name = sceneZone.value?.timeZone;
  if (at === null || !name) return Infinity;
  const { second } = zonedParts(at, name);
  return (Math.floor(at / 1000) + 60 - second) * 1000;
});
let sampledJump;
function readScene({ live, timeMs: at, jumps }) {
  if (!store.inspector.shown) return;
  const previous = replayAt.value;
  const lon = view.value?.center?.lon ?? 0;
  if (
    live || previous === null || jumps !== sampledJump ||
    Math.floor(at / 60_000) !== Math.floor(previous / 60_000) ||
    at >= nextLocalMinute.value ||
    solarDay(at, lon) !== solarDay(previous, lon)
  ) {
    sampledJump = jumps;
    replayAt.value = live ? null : at;
  }
}
watch([() => store.inspector.shown, () => view.value?.center?.lon, () => viewZone.value?.timeZone], ([shown]) => {
  if (shown && (!worldClock.isLive() || replaying.value)) readScene(worldClock.getState());
}, { immediate: true });
onBeforeUnmount(worldClock.subscribe(readScene));
// Weather and worldwide counts stay current, so in replay they say Live.
const liveMark = computed(() => (replaying.value ? t('Live') : ''));
const sceneNow = computed(() => replayAt.value ?? inspectorNow.value);
const daylightDayNumber = computed(() =>
  daylightDay(sceneNow.value, {
    lon: view.value?.center?.lon ?? 0,
    zone: sceneZone.value,
  }),
);
const clock = computed(() => {
  const now = sceneNow.value;
  const point = weatherPoint(view.value?.center);
  if (!pointReads.value || !point) return clockLine(null, now);
  const observation = viewWeather.value;
  const loading = !observation?.failed && (observation?.pending || !observation?.reading);
  return clockLine(sceneZone.value, now, loading);
});
const cameraText = computed(() => {
  const m = view.value?.heightM ?? 0;
  return m >= 10_000 ? t('{n} km', { n: formatNumber(Math.round(m / 1000)) }) : t('{n} m', { n: formatNumber(Math.round(m)) });
});
// Own render scope so fast replay updates only the header clock line.
const HeaderClock = defineComponent({
  name: 'ViewContextClock',
  setup() {
    return () => {
      const time = clock.value;
      if (globeView.value) {
        const text = anyOn.value
          ? `${time} · ${t('camera {height}', { height: cameraText.value })}`
          : replaying.value
            ? `${time} · ${t('No layers on')}`
            : t('No layers on');
        return h('p', { class: 'view-context__region' }, text);
      }
      const coords = centerCoordinates.value;
      return h(
        'p',
        {
          class: 'view-context__region view-context__region--clock',
          title: [coords, time].filter(Boolean).join(' · '),
        },
        [coords ? h('span', coords) : null, h('span', time)],
      );
    };
  },
});

// These scenes show state on their tiles. Evidence and places appear in Nearby.
const INCIDENT_SCENES = new Set(['bhote-koshi-2026', 'bhote-koshi-locator']);
const TILE_ICONS = {
  cctv: 'videocam',
  radio: 'radio',
  traffic: 'traffic',
  ...FIELD_ICONS,
  'weather-radar': 'radar',
  'weather-lightning': 'thunderstorm',
  'weather-satellite': 'cloud',
};
const tileIcon = (id) => TILE_ICONS[id] || entityKind(id).icon;
// Every layer that is on, with its feed state, Space Missions' row included.
// An observed product (radar, satellite) with no frame at the chosen time is
// not Live (frameMissing).
// A shown age ("Updated 3 min ago") advances on the shared age clock; one
// counted to the scene time re-words as that time moves.
const ageTick = useAgeTick();
const worldAgeTick = shallowRef(0);
const worldAges = createWorldAgeWatch(worldClock, () => {
  worldAgeTick.value++;
});
onBeforeUnmount(() => worldAges.stop());
const layerRows = computed(() => {
  void ageTick.value;
  void worldAgeTick.value;
  const following = new Set(worldClock.getState().following);
  return inspectorLayerRows(store.inspectorRows).map((sourceRow) => {
    // A layer following the world clock is aged to the clock's time now,
    // not the time its last stats were published at.
    const row =
      Number.isFinite(sourceRow.stats?.atMs) && following.has(sourceRow.id)
        ? { ...sourceRow, stats: { ...sourceRow.stats, atMs: worldClock.timeFor(sourceRow.id)() } }
        : sourceRow;
    const presentation = presentLayerRow(row);
    const { tone } = presentation;
    const noFrame = tone === 'nominal' && presentation.updatedAt === null && frameMissing(row.id, store.layerModule(row.id));
    const stats = row.stats || {};
    const source = layerSourceText(row);
    const coverage = typeof stats.coverage === 'string' ? stats.coverage.trim() : '';
    const status = translateStatusMessage(stats.statusMessage || stats.loadingLabel || coverage);
    const error = translateFeedError(stats.error || stats.lastError || stats.managerRefreshError);
    // A wall-clock age re-words on the shared age clock; one counted to the
    // scene time re-words as that time moves.
    const world = presentation.atMs !== null;
    const { result: words, showsAge, dueAt } = collectShownAges(() => inspectorFeedLabel(tone, presentation), {
      worldClock: world,
    });
    if (showsAge && world) worldAges.watch(row.id, stats);
    else worldAges.forget(row.id);
    if (showsAge && !world) scheduleAgeTick(dueAt);
    // Data that only stopped updating is no problem: its line says its age
    // (once: no layer's own label repeats it) in the usual colour.
    const ageOnly = tone === 'stale' && !error;
    return {
      ...presentation,
      // No frame at the chosen time asks for attention; data that only
      // stopped updating says its age in the usual colour.
      ...(noFrame ? { tone: 'attention' } : {}),
      name: shownLayerName(row.name, row.id),
      // The layer's own icon, as its Data Layers row shows it.
      icon: row.icon || tileIcon(row.id),
      toneText: noFrame ? t('No imagery') : words,
      countNoun: typeof stats.countNoun === 'string' ? stats.countNoun : '',
      problem: ['nominal', 'loading'].includes(tone)
        ? ''
        : [...new Set([source, words, status, error].filter(Boolean))].join(' · '),
      problemQuiet: ageOnly,
      statusText: typeof stats.status === 'string' && stats.status !== 'ok' ? status : '',
      // A layer that counts the whole world itself gives its own count (ownWorldwideCount).
      stats: row.enabled ? row.stats : null,
    };
  });
});
const missionsFeed = computed(() => layerRows.value.find(({ id }) => id === MISSIONS_LAYER));
// The layers that get a tile or block of their own.
const liveLayers = computed(() => layerRows.value.filter((layer) => {
  // A selected card in the panel has the only Nearby: every item layer and
  // Satellites are read around the item there, never around the view here.
  if (props.inlineSpatialCard && !contextNeedle.value && (layer.id === 'satellites' || supportsLocalScopes(layer.id) || layerKind(layer.id) === 'items')) return false;
  // Recent Imagery's readout (its run's panel in Runs) stands for its tile
  // and card.
  if (imageryInInspect.value && layer.id === 'recent-imagery') return false;
  return layer.id !== 'cctv' && !shownApart(layer.id, missions.enabled);
}));
const layerById = computed(() => Object.fromEntries(liveLayers.value.map((layer) => [layer.id, layer])));
// A feed in trouble keeps its line, Space Missions' index included.
const problems = computed(() => layerRows.value.filter((layer) => layer.problem));
const anyOn = computed(() => inspectorHasLayers(store.inspectorRows, missions.enabled));
// Layers with a point reading show its value at the centre of the view.
// Air Quality also has station records that belong in Nearby.
// Hold the last settled centre so panning does not request each cell crossed.
const valueTiles = computed(() => {
  if (!store.inspector.shown) return [];
  void tick.value;
  const center = store.settledView?.center;
  if (globeView.value || !center) return [];
  // Nothing is read here before the camera stops: a field shows its state.
  if (!pointReads.value)
    return liveLayers.value.filter((layer) => layerKind(layer.id) === 'field')
      .map((layer) => ({ ...layer, value: stateText(layer), empty: true }));
  return liveLayers.value.flatMap((layer) => {
    const reading = fieldReading(store.valueAt(layer.id, center.lat, center.lon), layer, {
      emptyDetail: t('No value at the centre of the view'),
    });
    if (!reading) return [];
    const status = reading.failed ? { tone: reading.failedTone, toneText: reading.value } : {};
    return [{ ...layer, ...reading, ...status }];
  });
});
// Keep the non-item layer list stable through ordinary refreshes.
// Recent Imagery's readout leaves it out of liveLayers, not out of this list.
const nonItemKey = computed(() =>
  [
    ...liveLayers.value
      .filter((layer) => layerKind(layer.id) !== 'items')
      .map((layer) => layer.id),
    ...(imageryInInspect.value && layerRows.value.some(({ id }) => id === 'recent-imagery')
      ? ['recent-imagery']
      : []),
  ].join('|'),
);
const nonItemIds = computed(() => (nonItemKey.value ? nonItemKey.value.split('|') : []));
// An overlay says when its coverage misses the centre of the view. Chart
// overlays draw their marks only close in (sea marks along coasts, pistes on
// slopes): from higher up the tile says to zoom in.
// The observed weather overlays name the frame they show (its time, "· nearest" or "· synced"), as in Data Layers.
const FRAME_DETAIL_IDS = new Set(['weather-radar', 'weather-satellite', 'weather-lightning']);
function overlayDetail(id) {
  const module = store.layerModule(id);
  const frame = FRAME_DETAIL_IDS.has(id) ? module?.getRowControls?.()?.summary?.detail : '';
  return [frame, overlayStatus(module, view.value?.heightM)].filter(Boolean).join(' · ') || t('On the map');
}
// What an overlay draws, as its layer says.
const overlayWhat = (id) => {
  const what = store.layerModule(id)?.what;
  return what ? t(what) : '';
};
// A map overlay (sea marks, ski pistes) has neither items nor a value at a
// point: one tile says it is on the map.
const overlayTiles = computed(() => {
  if (globeView.value || !view.value?.center) return [];
  return liveLayers.value
    .filter((layer) => layerKind(layer.id) === 'overlay')
    .map((layer) => ({ ...layer, value: stateText(layer), detail: overlayDetail(layer.id), what: overlayWhat(layer.id) }));
});
// A layer with both items and a reading here has one tile: the reading
// leads, its count goes under it. With no reading, the count tile and the
// reading's own tile, as for any layer. A weather layer's reading (Air
// Quality's included) is never a tile: it is its row in the weather card.
const hasReading = (reading) => Boolean(reading && !reading.empty && !reading.failed);
const readingById = computed(() => Object.fromEntries(valueTiles.value.filter((tile) => hasReading(tile) && !isFolded(tile)).map((tile) => [tile.id, tile])));
const localTiles = computed(() =>
  globeView.value ? [] : tiles.value.map((tile) => {
    const reading = contextNeedle.value ? null : readingById.value[tile.id];
    return reading ? { ...tile, reading, tone: reading.tone, toneText: reading.toneText } : tile;
  }),
);
const merged = computed(() => new Set(localTiles.value.filter((tile) => tile.reading).map((tile) => tile.id)));
const WEATHER_IDS = new Set(WEATHER_PANEL_LAYER_IDS);
// Storms have their own list in Layers. Weather shows field readings and status.
const isFolded = (tile) => tile.id !== 'weather-cyclones' && WEATHER_IDS.has(tile.id);
const sideTiles = computed(() => [
  { key: 'values', tiles: valueTiles.value.filter((tile) => !merged.value.has(tile.id)) },
  { key: 'overlays', tiles: overlayTiles.value },
]);
const weatherRows = computed(() => {
  const rows = sideTiles.value.flatMap(({ key, tiles }) => tiles.filter(isFolded)
    .map((row) => ({ ...row, reading: key === 'values' && hasReading(row) })));
  const cards = layerCardsInOrder.value.filter(foldedCard);
  // A layer with a reading row and a folded card (Air quality) keeps one
  // row: the reading, with the card's count under it while it has no value.
  // A reading still being asked for shows "…", not the count.
  const withCounts = rows.map((row) => {
    const card = cards.find(({ id }) => id === row.id);
    return card && !hasReading(row) && !(row.empty && row.value === '…') ? { ...row, detail: [row.detail, card.count ? `${card.headline} · ${card.scopeText}` : card.scopeText].filter(Boolean).join(' · ') } : row;
  });
  const alone = cards
    .filter((card) => !rows.some(({ id }) => id === card.id))
    // A layer that reads a value at the spot (Air quality) has none yet:
    // "…", not its count of loaded items.
        .map(({ id, name, icon, tone, toneText, headline, scopeText }) => {
      const reading = pointReads.value && typeof store.layerModule(id)?.getValueAt === 'function';
      return { id, name, icon, tone, toneText, value: reading ? '…' : headline, detail: reading ? '' : scopeText };
    });
  // A layer drawn in colors (radar, lightning) reads by its scale, as on
  // the map.
  return [...withCounts, ...alone].map((row) => ({ ...row, scale: row.offLegend ? null : colorScale(row.id) }));
});
// The same weather as before stays the object it was: the tick rebuilds the
// rows and facts, and the weather card renders again only for a change.
const weatherCard = computed((previous) => {
  const next = {
    pointWeather: pointWeather.value && !weatherFailed.value,
    weatherRows: weatherRows.value,
    weatherNow: weatherNow.value,
    weatherIcon: look.value.icon,
  };
  return sameValue(previous, next, 6) ? previous : next;
});


function colorScale(id) {
  const scale = layerColorScale(id, store.layerModule(id));
  return scale && { gradient: `linear-gradient(90deg, ${scale.colors.join(', ')})`, label: scale.label, range: scale.range };
}
// Groups that show the same as before stay as they were across the tick.
const sameSideGroup = (a, b) => sameValue(a, b, 5);
const sideGroups = computed((previous) => keepItems(previous, sideTiles.value
  .map((group) => ({ ...group, tiles: group.tiles.filter((tile) => !isFolded(tile)) }))
  .filter((group) => group.tiles.length), sameSideGroup, (group) => group.key));
const countLine = (tile) => Number.isFinite(tile.count) ? formatNumber(tile.count) : '';
// What a layer says of itself in Context (getContextSummary): its items by
// legend band, the ones worth a look, and its coverage.
// A layer's summary that holds the same as before stays the object it was,
// and the record stays while every summary does.
const sameSummary = (a, b) => sameValue(a, b, 4);
const summaries = computed((previous) => {
  if (!store.inspector.shown || contextNeedle.value) return keepRecord(previous, {}, sameSummary);
  void tick.value;
  void view.value;
  void store.layerRevision;
  return keepRecord(previous, Object.fromEntries(
    liveLayers.value.flatMap((layer) => {
      let summary = null;
      try {
        const module = store.layerModule(layer.id);
        if (typeof module?.getContextPopulation === 'function') {
          const group = displayedByLayer.value.get(layer.id)
            ?? store.inspectorGroup(layer.id);
          summary = group?.summary ?? null;
          if (summary && layer.id === 'air-quality' && group.scope !== 'view') {
            const scope = scopeLabel(group.scope);
            if (scope) summary = { ...summary, itemsLabel: [layer.name, scope].join(' · ') };
          }
        }
      } catch {
        summary = null;
      }
      return summary && typeof summary === 'object' ? [[layer.id, summary]] : [];
    }),
  ), sameSummary);
});
// A summary row opens where it is: an item's own card, or the spot itself,
// flying there as Nearby's rows do.
function openSummaryItem(layerId, item, event) {
  const rowKey = event.currentTarget?.dataset?.rowKey;
  const keyboard = event.detail === 0 && event.currentTarget === globalThis.document?.activeElement;
  const row = item.record ? recordRow(layerId, item.record) : null;
  const opened = row
    ? store.open(row.identity)
    : Number.isFinite(item.lat) && Number.isFinite(item.lon) &&
      store.select(placeIdentity({ lat: item.lat, lon: item.lon, from: 'spot' }), { fly: true, explicit: true });
  if (opened && keyboard && store.card?.key) emit('keyboardSelection', rowKey || store.card.key);
}
// Layers with records get counts even if they also have a point reading.
// Without records, a layer is a field or an overlay.
function layerKind(layerId) {
  return layerKindOf(store.layerModule(layerId));
}
// A field or an overlay has no count worth showing: its state instead, and
// how fresh its picture is.
function stateText(layer) {
  if (layer.tone === 'loading') return '…';
  if (layer.updatedAt) return t('Updated {age}', { age: contextAgeText((layer.atMs ?? Date.now()) - layer.updatedAt) });
  return layer.toneText;
}

// The slider starts at Regional for Satellites and aircraft. Aircraft also
// need a ground footprint smaller than a hemisphere. Search hides the slider.
const showRange = computed(() => !contextNeedle.value && !globeView.value && placeScale.value && !props.inlineSpatialCard &&
  liveLayers.value.some(({ id }) => isOverheadLayer(id) &&
    (id === 'satellites' || aircraftOverheadView(view.value))));
// Keep the cards below in place as zoom changes the slider's availability.
const rangeSlot = computed(() => !contextNeedle.value && !props.inlineSpatialCard &&
  liveLayers.value.some(({ id }) => isOverheadLayer(id)));
// The dimmed slider cannot hold focus: it moves to the cards before it dims.
watch(showRange, (shown) => {
  if (!shown && globalThis.document?.activeElement?.matches('.view-context__radius input'))
    rowFallback(viewBox.value)?.focus({ preventScroll: true });
});
// Refresh the enabled layers' nearest rows on the Inspector tick. The
// store's readLayers owns the per-layer cache and expiry.
function readGroups(query) {
  if (!store.inspector.shown) return [];
  void store.layerRevision;
  void tick.value;
  // Search uses the viewport; browsing uses the enabled layers’ local scopes.
  const groups = readViewGroups(store, {
    query, globe: globeView.value, missionsOn: missions.enabled, live: liveLayers.value, nonItems: nonItemIds.value,
    where: view.value, overheadRadius: showRange.value ? overheadRangeKm.value : undefined, satellitesApart: !props.inlineSpatialCard,
  });
  return groups.map(group => ({
    ...group,
    inView: !['overhead', 'closest'].includes(group.scope) && (query || ['view', 'nearest'].includes(group.scope)),
  }));
}
const displayedGroups = computed(() => readGroups(''));
const lists = computed(() => contextNeedle.value ? readGroups(contextNeedle.value) : displayedGroups.value);
const globeGroups = computed(() => Object.fromEntries(lists.value.map(group => [group.layerId, group])));
const displayedByLayer = computed(() => new Map(displayedGroups.value.map(group => [group.layerId, group])));
const inlineGroup = group => !contextNeedle.value && supportsLocalScopes(group.layerId);
const scopeLabel = (scope) => inspectorScopeLabel(scope, overheadRangeKm.value);
function tileScopeLabel(tile) {
  if (tile.scope === 'loaded' && tile.countNoun) return [tile.countNoun, scopeLabel('loaded')].join(' · ');
  if (tile.scope !== 'total' && (tile.readFailed || tile.loading || (!tile.count && ['unavailable', 'loading'].includes(tile.tone)))) return '';
  if (tile.id === 'flights' && !tile.count && countStatus(tile)) return '';
  if (tile.id === 'flights' && !contextNeedle.value && tile.scope === 'none' && !tile.count && !tile.list?.overhead?.count && !flightsFeedStatus(tile)) return t('No nearby aircraft');
  const scope = scopeLabel(tile.scope);
  if (tile.scope !== 'total') return scope;
  const age = inspectorNow.value - tile.totalAt;
  const known = Number.isFinite(tile.totalAt) && age >= LAYER_COUNTS_REFETCH_MS && t('Last known {age}', { age: contextAgeText(age) });
  return [scope, liveMark.value, known].filter(Boolean).join(' · ');
}
// Rows keep their place while counts change (see countLayerRank).
const layerRank = (id) => countLayerRank(id, liveLayers.value);
const tileOrder = (a, b) => smart.autoRank(a.id) - smart.autoRank(b.id) || layerRank(a.id) - layerRank(b.id);
const tiles = computed(() => {
  if (!store.inspector.shown) return [];
  if (globeView.value)
    return [
      ...liveLayers.value.map((layer) => {
        if (contextNeedle.value) {
          const matches = globeGroups.value[layer.id];
          return {
            ...layer,
            scope: 'view',
            count: matches?.count ?? null,
            readFailed: matches?.readFailed,
            bar: splitBar(matches?.breakdown, 1),
          };
        }
        const group = displayedByLayer.value.get(layer.id);
        if (!group && (INCIDENT_SCENES.has(layer.id) || layerKind(layer.id) !== 'items'))
          return { ...layer, count: null, state: stateText(layer) };
        const known = worldwideCountOf(counts, layer.id, layer.tone, layer.stats);
        const total = known?.count;
        const count = total ?? group?.count ?? null;
        return {
          ...layer,
          readFailed: total == null && group?.readFailed,
          sampleFailed: total != null && group?.readFailed,
          loading: total == null && group?.loading,
          count: total ?? (count === 0 && layer.tone === 'loading' ? null : count),
          scope: total != null ? 'total' : group?.scope,
          totalAt: known?.at,
          bar: splitBar(group?.breakdown, 1),
        };
      }),
    ].sort(tileOrder);
  // Every layer with items gets a tile, also with none of them within the
  // radius (0, or why it holds none), so a layer that is on never goes
  // missing.
  const listed = new Set(lists.value.map((list) => list.layerId));
  const quiet = liveLayers.value
    .filter((layer) => !listed.has(layer.id) && layerKind(layer.id) === 'items')
    .map((layer) => ({ ...layer, count: null }));
  return [...lists.value.map((list) => ({
    ...(layerById.value[list.layerId] || {
      id: list.layerId,
      name: shownLayerName(list.layerName, list.layerId),
      icon: list.icon,
      tone: 'nominal',
      toneText: t('Live'),
    }),
    inView: list.inView,
    scope: list.scope,
    group: inlineGroup(list) ? list : null,
    list,
    loading: list.loading,
    readFailed: list.readFailed,
    // Still loading with nothing in: … rather than 0.
    count: list.count === 0 && layerById.value[list.layerId]?.tone === 'loading' ? null : list.count,
    bar: splitBar(list.breakdown, 1),
  })), ...quiet].sort(tileOrder);
});
// Why a count is missing: a feed state word, or the layer's own status line
// (`sentence`, e.g. "Zoom in to load mapped cameras").
function countState(tile) {
  if (tile.scope === 'total') return null;
  if (tile.id === 'flights' && !tile.count) {
    const feed = flightsFeedStatus(tile);
    if (feed) return { text: feed, sentence: false };
    return tile.statusText ? { text: tile.statusText, sentence: true } : null;
  }
  if (tile.readFailed) return { text: inspectorFeedLabel('unavailable'), sentence: false };
  if (tile.loading) return { text: inspectorFeedLabel('loading'), sentence: false };
  if (tile.count) return null;
  if (['unavailable', 'degraded', 'stale', 'attention'].includes(tile.tone)) return { text: tile.toneText, sentence: false };
  return tile.statusText ? { text: tile.statusText, sentence: true } : null;
}
const countStatus = (tile) => countState(tile)?.text ?? '';
const countText = (tile) => countStatus(tile) || (tile.count === null ? '…' : formatNumber(tile.count));
// At globe view, under each layer's card: a page of its items nearest the
// centre of the view on the visible hemisphere, to pick from when the
// globe's icons are too small to click. At this height the Inspector uses
// the visible hemisphere, while the omnibar uses the viewport bounds.
const globeTiles = computed(() => {
  if (!globeView.value) return [];
  return contextNeedle.value
    ? tiles.value.filter((tile) => globeGroups.value[tile.id]?.items.length)
    : tiles.value;
});
// Every items layer as one card, at every zoom: its count and what the
// count covers, the bar, then its items nearest first. Below globe the list
// carries on past the range ("Beyond the view") so it never dead-ends; a
// count read only for the view's window says the list stops there. A
// layer whose reading leads (Air Quality) keeps its compact tile.
// Each reading tile carries its lines, so a kept tile shows what it showed
// (the flights feed's words read the clock); one that shows the same as
// before stays as it was.
const sameReadingTile = (a, b) => sameValue(a, b, 4);
const readingTiles = computed((previous) => keepItems(previous, localTiles.value.filter((tile) => tile.reading).map((tile) => ({
  ...tile,
  scopeLine: tileScopeLabel(tile),
  countLine: countLine(tile),
  countState: countStatus(tile),
  countText: countText(tile),
})), sameReadingTile));
// What the view itself holds, as Cameras tests it: none at globe view or with only sky in view.
const measure = computed(() => viewMeasure(view.value, globeView.value));
// A card that shows the same as before (its rows by value, down to each
// row's identity) stays the card it was, and the list stays while every card
// does: the Inspector's tick then re-renders no card and runs nothing that
// reads the list.
const sameCard = (a, b) => sameFields(a, b, LAYER_CARD_FIELDS, 4);
// Each card's rows (composeViewRows). While the camera moves (the view is
// read about once a second) they are worked out a few cards a frame: a card
// seen before keeps the rows it showed until its turn comes, so no frame
// works out every card's rows at once; a read while it moves that only takes
// in rows worked out since (`rowsWorked`) queues none. Settled, and for a
// card shown for the first time, at once.
const CARD_ROWS_BUDGET_MS = 4;
const cardRows = new Map();
const rowsQueue = new Map();
const rowsWorked = ref(0);
let rowsTaken = 0;
// Without frames to spread them over, rows are worked out at once.
const nextFrame = globalThis.requestAnimationFrame?.bind(globalThis) ?? null;
const cancelFrame = globalThis.cancelAnimationFrame?.bind(globalThis) ?? null;
let rowsFrame = null;
const workRows = ({ module, id, list, count, scope, center, globe, measure, remembers }) =>
  composeViewRows(module, id, list, { count, scope, center, globe, measure, remembers });
function workQueuedRows() {
  rowsFrame = null;
  if (!rowsQueue.size) return;
  const start = performance.now();
  for (const [id, input] of rowsQueue) {
    rowsQueue.delete(id);
    cardRows.set(id, workRows(input));
    if (performance.now() - start >= CARD_ROWS_BUDGET_MS) break;
  }
  rowsWorked.value++;
  if (rowsQueue.size) rowsFrame = nextFrame(workQueuedRows);
}
/**
 * A card's rows: worked out now, or while the camera moves, the rows it
 * showed, its new ones queued when the cards are read `again` (not only to
 * take in rows worked out since).
 */
function rowsOf(input, again, moving) {
  const kept = cardRows.get(input.id);
  // Settled, every read works rows out at once, also one that takes in rows
  // worked out since: no newer input waits behind them.
  if (!kept || !moving || !nextFrame) {
    rowsQueue.delete(input.id);
    if (!rowsQueue.size && rowsFrame !== null) {
      cancelFrame?.(rowsFrame);
      rowsFrame = null;
    }
    const rows = workRows(input);
    cardRows.set(input.id, rows);
    return rows;
  }
  if (again) {
    rowsQueue.set(input.id, input);
    rowsFrame ??= nextFrame(workQueuedRows);
  }
  return kept;
}
// Rows of the other mode count something else: every card's are worked out at once.
watch(globeView, () => {
  cardRows.clear();
  rowsQueue.clear();
}, { flush: 'sync' });
onBeforeUnmount(() => {
  if (rowsFrame !== null) cancelFrame?.(rowsFrame);
  rowsFrame = null;
  rowsQueue.clear();
});
const layerCardsInOrder = computed((previous) => {
  const worked = rowsWorked.value;
  const again = worked === rowsTaken;
  rowsTaken = worked;
  const moving = store.viewMoving;
  const shown = globeView.value ? globeTiles.value : localTiles.value.filter((tile) => !tile.reading);
  // A card no longer shown keeps no rows and waits for none.
  for (const id of cardRows.keys()) if (!shown.some((tile) => tile.id === id)) cardRows.delete(id);
  for (const id of rowsQueue.keys()) if (!cardRows.has(id)) rowsQueue.delete(id);
  return keepItems(previous, shown.map((tile) => {
    const list = globeView.value ? globeGroups.value[tile.id] : tile.list;
    const { rows, beyond, count, fallback, listed, cities, recalled } = rowsOf({
      module: store.layerModule(tile.id), id: tile.id, list,
      count: tile.count, scope: tile.scope, center: view.value?.center,
      globe: globeView.value, measure: measure.value, remembers: !contextNeedle.value,
    }, again, moving);
    const card = { ...tile, count, scope: fallback ? 'none' : tile.scope };
    // A folded card counts its overhead aircraft too: alone under Overhead, or added to its own count under both labels.
    const fold = overheadFold({ count, overhead: list?.overhead, settled: !tile.loading && !tile.readFailed, additive: card.scope !== 'total' });
    const scopeText = fold.both ? [tileScopeLabel(card), scopeLabel('overhead')].filter(Boolean).join(' · ') : fold.overheadOnly ? scopeLabel('overhead') : fallback || card.scope === 'none' ? (rows.length || beyond.length || list?.overhead?.count ? scopeLabel('view') : tileScopeLabel(card)) : tileScopeLabel(card);
    const headline = summaries.value[tile.id]?.headline || (fold.overheadOnly ? formatNumber(fold.count) : (tile.state ?? countText(fold.both ? { ...card, count: fold.count } : card)));
    // A layer's status sentence ("Zoom in to load mapped cameras") reads
    // under its name; the headline keeps the count.
    const sentence = layerKind(tile.id) === 'items' && !summaries.value[tile.id]?.headline && !fold.overheadOnly && tile.state == null && Boolean(countState(fold.both ? { ...card, count: fold.count } : card)?.sentence);
    // Nothing in view but the nearest past it listed: the head counts those
    // rows and says none is in view.
    const beyondOnly = beyondOnlyHead({ globe: globeView.value, settled: !tile.loading && !tile.readFailed, count, rows: rows.length, beyond: beyond.length, fold, headline: summaries.value[tile.id]?.headline });
    return {
      ...tile,
      headline: beyondOnly ? formatNumber(beyond.length) : sentence ? formatNumber(Number.isFinite(count) ? count : 0) : headline,
      scopeText: layerKind(tile.id) === 'overlay' ? [overlayWhat(tile.id), overlayDetail(tile.id)].filter(Boolean).join('\n') : beyondOnly ? t('None in view') : sentence ? headline : scopeText,
      rows,
      beyond,
      overhead: list?.overhead,
      more: listed,
      divider: tile.scope === 'overhead' ? t('Beyond {n} km', { n: formatNumber(overheadRangeKm.value) }) : t('Beyond the view'),
      end: !globeView.value && !cities && !recalled && store.isViewLoaded(tile.id) && rows.length + beyond.length ? t('Only what is loaded for this view is listed') : '',
      rowsLabel: globeView.value ? t('Nearest to the view centre') : '',
    };
  }), sameCard);
});
// An Air Quality card with no station rows is a row in the weather card instead.
const foldedCard = (card) => isFolded(card) && !card.rows.length && !card.beyond.length;
const layerCards = computed(() => layerCardsInOrder.value.filter((card) => !foldedCard(card)));
// The cards in the order shown: the Radio and Missions rosters, the Cameras
// list, then the layer cards; the layer last opened from its tile leads.
const RADIO_ENTRY = Object.freeze({ id: 'radio', radio: true });
const MISSIONS_ENTRY = Object.freeze({ id: MISSIONS_LAYER, missions: true });
const CAMERAS_ENTRY = Object.freeze({ id: 'cctv', cameras: true });
const listsOn = computed(() => missions.enabled || store.inspectorRows.some((row) => row.enabled && (row.id === 'radio' || row.id === 'cctv')));
const layerSequence = computed(() => {
  const entries = [RADIO_ENTRY, ...(missions.enabled ? [MISSIONS_ENTRY] : []), CAMERAS_ENTRY, ...layerCards.value];
  if (smart.autoRank('cctv')) entries.sort((a, b) => smart.autoRank(a.id) - smart.autoRank(b.id));
  const lead = entries.find((entry) => entry.id === store.leadLayer);
  return lead ? [lead, ...entries.filter((entry) => entry !== lead)] : entries;
});
// A layer with a summary but no card (a field: GNSS) lists its bands below.
const fieldSummaries = computed(() => {
  if (globeView.value || contextNeedle.value) return [];
  const carded = new Set([...layerCardsInOrder.value, ...readingTiles.value].map(({ id }) => id));
  return liveLayers.value.filter(({ id }) => {
    const summary = summaries.value[id];
    return !carded.has(id) && (summary?.items?.length || summary?.bands?.some((band) => band.count > 0));
  });
});
// Only a new search, a new Overhead range or a switch between globe and closer views resets the page.
const listPageKey = computed(() => `${overheadRangeKm.value},${globeView.value},${contextNeedle.value}`);
const collapseCards = computed(() =>
  liveLayers.value.filter(({ id }) => layerKind(id) === 'items' && !smart.autoRank(id)).length >= 3,
);
// Own row focus in the view so it survives a switch between list layouts.
const viewBox = ref(null);
function selectRow(item, event) {
  const keyboard = event.detail === 0 && event.currentTarget === globalThis.document?.activeElement;
  if (store.open(item.identity) && keyboard)
    emit('keyboardSelection', item.key);
}
let heldFocus = null;
// Switching a layer can move the focused count tile to another page.
let heldTile = null;
let pagingTiles = false;
let awaitingRow = null;
onBeforeUpdate(() => {
  const active = globalThis.document?.activeElement;
  heldTile = !pagingTiles ? active?.closest?.('.view-context__tiles--counts [data-count-layer]')?.dataset.countLayer ?? null : null;
  heldFocus = null;
  if (awaitingRow && active === awaitingRow.fallback && viewBox.value?.contains(active)) {
    heldFocus = awaitingRow.row;
    return;
  }
  awaitingRow = null;
  if (!active || !viewBox.value?.contains(active)) return;
  heldFocus = focusedRow(viewBox.value, active);
  if (!heldFocus && active.matches('.layer-card__toggle, .context-list-card__page-button')) {
    heldFocus = { fallback: active.closest('.layer-card') ?? active };
  }
  // The imagery row goes while the camera moves and when its layer turns on.
  if (!heldFocus && active.matches('[data-imagery-row]')) heldFocus = { fallback: rowFallback(viewBox.value) };
  // Back to live goes when live returns or Timeline coverage comes back.
  if (!heldFocus && active.matches('[data-return-live]')) heldFocus = { fallback: viewBox.value, preventScroll: true };
  if (!heldFocus && active.matches('.view-context__block, .view-context__blocks, .nearby-lists__title')) {
    heldFocus = { fallback: active };
  }
});
onUpdated(() => {
  const tileId = heldTile;
  heldTile = null;
  if (pagingTiles) {
    pagingTiles = false;
    const doc = globalThis.document;
    const active = doc?.activeElement;
    if (!active || !active.isConnected || active === doc.body)
      viewBox.value?.querySelector('.view-context__tile-page[aria-current="page"]')?.focus({ preventScroll: true });
  }
  const lost = globalThis.document?.activeElement;
  if (tileId && (!lost || lost === globalThis.document.body)) {
    const at = countTiles.value.findIndex(tile => tile.id === tileId);
    if (at >= 0) tilePage.value = Math.floor(at / COUNT_TILE_PAGE);
    void nextTick(() => {
      const grid = tileGrid.value;
      (grid?.querySelector(`button[data-count-layer="${CSS.escape(tileId)}"]`) ??
        grid?.querySelector('button[data-count-layer]') ??
        viewBox.value?.querySelector('[data-counts-toggle]'))?.focus?.({ preventScroll: true });
    });
  }
  const was = heldFocus;
  heldFocus = null;
  const box = viewBox.value;
  const active = globalThis.document?.activeElement;
  if (!was || !box || (active?.isConnected && active !== globalThis.document.body && active !== awaitingRow?.fallback)) return;
  if (was.fallback) {
    const target = box.contains(was.fallback) ? was.fallback : rowFallback(box);
    if (was.preventScroll) target?.focus?.({ preventScroll: true });
    else target?.focus?.();
    return;
  }
  const next = replacementRow(box, was, '[data-via-key]');
  const block = [...box.querySelectorAll('.view-context__block')].find((node) => node.dataset.layer === was.layer);
  const fallback = block || rowFallback(box);
  const loading = displayedByLayer.value.get(was.layer)?.loading;
  awaitingRow = !next && loading && fallback ? { row: was, fallback } : null;
  (next || fallback)?.focus?.();
});
// Where a row's focus lands when its list is gone.
function rowFallback(box) {
  return box.querySelector('.view-context__blocks, .nearby-lists__title') || box.querySelector('.view-context__radius input') || box;
}
const nearbyLists = computed(() => lists.value.filter((list) => !list.readFailed));
const listFormatter = computed(() => new Intl.ListFormat(getLocale(), { type: 'unit' }));
function listOf(parts) {
  try {
    return listFormatter.value.format(parts);
  } catch {
    return parts.join(', ');
  }
}
const searchStatus = computed(() => {
  if (!contextNeedle.value) return '';
  const globe = globeView.value;
  const unavailable = tiles.value.filter((tile) =>
    (!globe || layerKind(tile.id) === 'items') &&
    (tile.tone === 'unavailable' || (globe ? globeGroups.value[tile.id]?.readFailed : tile.readFailed)),
  );
  if (unavailable.length)
    return t('Unavailable layers: {layers}', { layers: listOf(unavailable.map((tile) => tile.name)) });
  if (props.listSearchMatches) return '';
  if (missions.enabled && !props.inlineCamera && missions.roster?.entries?.some((entry) => matchesMissionSearch(entry))) return '';
  if (globe ? globeTiles.value.length : nearbyLists.value.some((list) => list.items.length)) return '';
  if (globe || view.value?.groundFootprint === false)
    return tn(0, '{n} results', '{n} results', { n: formatNumber(0) });
  return t('Nothing matches “{text}”.', { text: contextSearchText.value.trim() });
});

const look = computed(() => weatherLook(weather.value?.weatherCode));
// The weather block with layers on, zoomed in, from the same reading (no
// read of its own): the temperature and conditions, then wind, cloud,
// visibility and rain, as a selected item's card shows them. A reading older
// than half an hour (the server keeps one through an outage) says its age.
const WEATHER_STALE_MS = 30 * 60_000;
const weatherNote = computed(() => {
  const at = viewWeather.value?.freshnessAt;
  const age = inspectorNow.value - at;
  const stale = Number.isFinite(at) && age > WEATHER_STALE_MS && t('Updated {age}', { age: contextAgeText(age) });
  return [liveMark.value, stale].filter(Boolean).join(' · ');
});
const roundOf = (n) => (Number.isFinite(n) ? Math.round(n) : null);
const weatherNow = computed(() => {
  const now = weather.value;
  if (!Number.isFinite(now?.temperatureC)) return null;
  return {
    temperature: t('{n} °C', { n: formatNumber(roundOf(now.temperatureC)) }),
    conditions: [t(look.value.label), Number.isFinite(now.apparentTemperatureC) ? t('feels {n}°', { n: formatNumber(roundOf(now.apparentTemperatureC)) }) : null].filter(Boolean).join(' · '),
    // With the Wind layer's own reading in view, the card's wind says it
    // is the current reading, so the two sources read apart.
    facts: weatherFacts(now).map((fact) => (fact.field === 'wind' && valueTiles.value.some(({ id }) => id === 'wind') ? { ...fact, label: t('Wind now') } : fact)),
    note: weatherNote.value,
    weatherCredit: now.source === 'open-meteo',
  };
});
watch(() => props.inlineCamera ? weatherCard.value : null,
  (weather) => { store.inlineWeather = weather; }, { immediate: true, flush: 'post' });
onBeforeUnmount(() => { store.inlineWeather = null; });
// Shown in every no-selection state, at every zoom; never while a card is open.
// Tiles that show the same as before stay as they were, so the Inspector's
// tick re-renders nothing when no count or age changed.
const sameCountTile = (a, b) => sameFields(a, b, COUNT_TILE_FIELDS);
const countTiles = computed((previous) => {
  if (store.card) return keepItems(previous, [], sameCountTile);
  const now = inspectorNow.value;
  const tiles = selectCountTiles(store.inspectorRows, {
    autoRank: smart.autoRank,
    worldwide: counts.state.counts,
    // A layer registered local-only shows no count kept from before.
    recent: (id, at) => (store.isLocalOnly?.(id) ? null : lastLoadedCounts.recent(id, at)),
    now,
    toneOf: (row) => presentLayerRow(row).tone,
    kindOf: layerKind,
    settled: counts.state.settled || {},
  });
  return keepItems(previous, tiles.map(({ id, row, count, at, worldwide, on, pending, shown }) => {
    const metadata = COUNT_TILE_LAYERS.find((layer) => layer.id === id);
    const icon = metadata?.icon ?? tileIcon(id);
    const name = metadata ? t(metadata.label) : shownLayerName(row.name, id);
    if (count === null) return { id, icon, name, hint: '', count: '—', at: null, age: '', worldwide, on, pending };
    return {
      id,
      icon,
      name,
      hint: worldwide && metadata?.hint ? t(metadata.hint) : '',
      count: formatNumber(count),
      live: worldwide && liveMark.value,
      countNoun: typeof row.stats?.countNoun === 'string' ? row.stats.countNoun : '',
      // A capped layer says how much of the worldwide count it shows.
      shownText: shown != null ? t('{n} shown', { n: formatCappedCounts(shown, count).shown }) : '',
      at,
      age: at === null ? '' : contextAgeShort(Math.max(0, now - at)),
      worldwide,
      on,
    };
  }), sameCountTile);
});
// A tile whose layer is on opens that layer's card below, moves it to the
// top of the Layers list and folds every other card (the Radio and Cameras
// lists too); focus moves to the card, and the panel scrolls only as far as
// it takes to bring the card into view. Cameras and Radio are lists with
// their own fold memory.
const LIST_CARDS = Object.freeze({ cctv: 'cctv', radio: 'radio' });
const listCardOf = (id) => id === MISSIONS_LAYER && missions.enabled ? 'space-missions' : LIST_CARDS[id] ?? null;
const cardMemoryId = (id) => listCardOf(id) ?? `layer:${id}`;
// Refresh the tiles only when the set of available cards changes.
const cardIdsKey = computed(() => [
  ...layerCards.value,
  ...store.inspectorRows.filter(({ id, enabled }) => enabled && id in LIST_CARDS),
].map(({ id }) => id).join('|'));
const cardIds = computed(() => new Set(cardIdsKey.value.split('|')));
function tileOpens(tile) {
  if (!tile.on) return false;
  if (tile.id === MISSIONS_LAYER && missions.enabled) return !props.inlineCamera;
  return cardIds.value.has(tile.id);
}
function showLayerCard(id) {
  emit('layerCardOpened');
  store.leadLayer = id;
  const ids = new Set([...layerCards.value.map((card) => card.id), ...Object.keys(LIST_CARDS), id]);
  if (missions.enabled) ids.add(MISSIONS_LAYER);
  for (const other of ids) listCardMemory(cardMemoryId(other)).open = other === id;
  void nextTick(() => {
    const listId = listCardOf(id);
    const selector = listId ? `[data-list-card="${CSS.escape(listId)}"]` : `.view-context__blocks [data-layer="${CSS.escape(id)}"]`;
    const block = viewBox.value?.querySelector(selector);
    const target = block?.querySelector('h4[tabindex]') ?? block;
    target?.focus?.({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  });
}
const tilePage = ref(0);
// The count tiles fold under their heading; the choice is kept in this
// browser (storage that is blocked only loses it).
const COUNTS_FOLDED_KEY = 'gevLayerCountsFolded';
const countsFolded = ref((() => {
  try {
    return globalThis.localStorage?.getItem(COUNTS_FOLDED_KEY) === '1';
  } catch {
    return false;
  }
})());
function toggleCounts() {
  countsFolded.value = !countsFolded.value;
  try {
    globalThis.localStorage?.setItem(COUNTS_FOLDED_KEY, countsFolded.value ? '1' : '0');
  } catch {
    // Storage unavailable: the fold lasts for this session only.
  }
}
const tilePages = computed(() => Math.ceil(countTiles.value.length / COUNT_TILE_PAGE));
const currentTilePage = computed(() => Math.min(tilePage.value, Math.max(0, tilePages.value - 1)));
// The page's tiles as before while they are: the grid is not measured again.
const shownTiles = computed((previous) => {
  const page = currentTilePage.value;
  return keepItems(previous, countTiles.value.slice(page * COUNT_TILE_PAGE, (page + 1) * COUNT_TILE_PAGE), Object.is);
});
// Turning pages keeps the grid at the tallest page seen, so the panel below
// does not move; a change in how many pages there are or in the grid's width
// measures afresh.
const tileGrid = ref(null);
const tileGridHeight = ref(0);
watch(tilePages, () => {
  tileGridHeight.value = 0;
});
// One page keeps no height: its grid's height is not read (a forced layout).
function measureTileGrid() {
  if (tilePages.value <= 1) return;
  const height = tileGrid.value?.offsetHeight ?? 0;
  if (height > tileGridHeight.value) tileGridHeight.value = height;
}
// A new page count measures too: page one keeps its tiles (and shownTiles its
// array) when tiles are added past it. Neither moves on an unchanged tick.
watch([shownTiles, tilePages], measureTileGrid, { flush: 'post' });
// Dropping the height removes the min-height in the next render, so the
// measure after it sees the new layout bare.
function remeasureTileGrid() {
  tileGridHeight.value = 0;
  void nextTick(measureTileGrid);
}
// A new width (the panel's clamp, docking, the one-column rule) rewraps the
// tiles: measure afresh. Only width counts: the min-height changes height.
let tileGridWidth = 0;
const tileGridResize = typeof ResizeObserver === 'function'
  ? new ResizeObserver(([entry]) => {
    const width = Math.round(entry.contentRect.width);
    // A folded grid (v-show) reads 0 wide: it keeps the height it had.
    if (width === 0 || width === tileGridWidth) return;
    const first = tileGridWidth === 0;
    tileGridWidth = width;
    // Its first width (also after starting folded) measures it; a new one measures afresh.
    if (first) measureTileGrid();
    else remeasureTileGrid();
  })
  : null;
watch(tileGrid, (el, old) => {
  if (old) tileGridResize?.unobserve(old);
  if (el) tileGridResize?.observe(el);
}, { flush: 'post' });
onBeforeUnmount(() => tileGridResize?.disconnect());
function turnTilePage(page) {
  const target = Math.max(0, Math.min(tilePages.value - 1, page));
  if (target === currentTilePage.value) return;
  pagingTiles = true;
  tilePage.value = target;
}
function openTile(tile) {
  if (tileOpens(tile)) showLayerCard(tile.id);
}
const hasLoadedCounts = computed(() => countTiles.value.some((tile) => !tile.worldwide && !tile.pending));
function countCaptionLead(tile) {
  const scope = (hasLoadedCounts.value || tile.shownText) && (tile.worldwide ? t('Worldwide') : scopeLabel('loaded'));
  return [tile.countNoun, scope, tile.shownText, tile.live].filter(Boolean).join(' · ');
}
const countsTitle = computed(() => hasLoadedCounts.value ? t('Layer counts') : t('Worldwide, last known'));
const cameraTick = ref(0);
watch([view, tick], () => cameraTick.value++);
// A day's length in the page's own units: "10h 32m" on the tile, "45m"
// under an hour, and "10 hours 32 minutes" in its title.
function dayLength(minutes, display) {
  const unit = (n, name) => formatNumber(n, { style: 'unit', unit: name, unitDisplay: display });
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? `${unit(hours, 'hour')} ${unit(rest, 'minute')}` : unit(rest, 'minute');
}
const placeFacts = computed(() => {
  // Globe view shows no place facts; with layers on, only replay adds Daylight.
  if (globeView.value || (anyOn.value && !replaying.value)) return [];
  const facts = [];
  if (!anyOn.value && !weatherFailed.value && pointReads.value) {
    const now = weatherNow.value;
    facts.push({
      label: t('Weather'),
      section: 'weather',
      value: now?.temperature ?? '…',
      title: weather.value ? t(look.value.label) : '',
      weatherCredit: Boolean(now?.weatherCredit),
      note: now?.note ?? '',
      busy: !now,
    });
  }
  const center = view.value?.center;
  if (center) {
    const minutes = dayLengthForDay(center.lat, daylightDayNumber.value);
    facts.push({ label: t('Daylight'), value: dayLength(minutes, 'narrow'), title: dayLength(minutes, 'long') });
  }
  if (!anyOn.value && Number.isFinite(view.value?.groundM))
    facts.push({ label: t('Elevation'), value: t('{n} m', { n: formatNumber(Math.round(view.value.groundM)) }) });
  return facts;
});
function openDataLayers() {
  finder.clearAll();
  revealDataLayers(chrome);
}

// The date stays on one line in every locale, including those without word spaces.
const imageryRow = computed(() => {
  const offer = store.viewImagery;
  if (!offer || store.card || contextNeedle.value || globeView.value) return null;
  const text = t('Recent imagery · clear {resolution} on {date}', {
    resolution: displayMetres(offer.resolutionM),
    date: '\u0000',
  });
  const at = text.indexOf('\u0000');
  if (at < 0) return { before: text, date: '', after: '' };
  return { before: text.slice(0, at), date: displayDay(offer.day), after: text.slice(at + 1) };
});

// The Imagery readout shows in its run's panel (Context ▸ Runs) on its next
// panel frame. After the timeout, focus stays where the row's removal put it.
const IMAGERY_SHOW_WAIT_MS = 2_000;
const supersedeWeatherReveal = inject('supersedeWeatherReveal', null);
// The layer's own search lists the days. Focus waits on the day list until
// then, and moves only if it is still there.
const IMAGERY_DAY_WAIT_MS = 15_000;

// The row opens Recent imagery's Setup. Without the workflow the layer turns
// on: when the row goes, hand its focus to the imagery days unless the user moved it.
async function openImagery(event) {
  supersedeWeatherReveal?.();
  const button = event.currentTarget;
  const doc = globalThis.document;
  const held = button?.contains(doc?.activeElement);
  const opened = await store.openViewImagery();
  await nextTick();
  // A workflow's Setup: focus goes to its Run, as nothing is on the map yet.
  if (opened === 'setup') {
    if (held) doc.querySelector('#workflow-setup-recent_imagery [data-workflow-action="run"]')?.focus({ preventScroll: true });
    return;
  }
  if (!held || button.isConnected) return;
  const fell = doc.activeElement;
  if (fell && fell !== doc.body && !(viewBox.value && fell === rowFallback(viewBox.value))) return;
  // The run's panel shows as soon as it starts: focus waits there (on the
  // panel itself until the readout's buttons arrive), not on the page,
  // until its days come.
  const waiting = doc.querySelector('[data-context-section="recent-imagery"]');
  const parked = waiting?.querySelector('button') ?? waiting;
  parked?.focus({ preventScroll: true });
  await waitForImageryInInspect(IMAGERY_SHOW_WAIT_MS);
  await nextTick();
  const active = doc.activeElement;
  if (active && active !== doc.body && active !== fell && active !== parked) return;
  const box = viewBox.value;
  // The run's panel in Context ▸ Runs.
  const section = doc.querySelector('[data-context-section="recent-imagery"]');
  const list = section?.querySelector('.context-list-card__head');
  const target =
    imageryDayButton(section) ??
    list ??
    section?.querySelector('button') ??
    section ??
    (box && rowFallback(box)) ??
    doc.querySelector('#global-context-panel [data-rail-scroller][tabindex]');
  target?.focus({ preventScroll: true });
  if (!list || target !== list) return;
  const day = await waitForImageryDay(section, IMAGERY_DAY_WAIT_MS);
  if (!day || doc.activeElement !== list) return;
  day.focus({ preventScroll: true });
  day.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}

const suggestions = computed(() => {
  if (!SUGGESTED_LAYERS_SHOWN || !finder.controlsMounted) return [];
  const rows = store.inspectorRows;
  const current = store.settledView;
  const grounded = Boolean(!anyOn.value && !contextNeedle.value && store.scopeTier &&
    current?.center && current.groundFootprint !== false);
  const ids = suggestLayers(rows, {
    globe: globeView.value,
    grounded,
    city: store.scopeTier?.city,
    center: current?.center,
    scaleKm: grounded ? inspectorViewScale(current) : undefined,
  });
  return ids.map((id) => {
    const row = rows.find((layer) => layer.id === id);
    const panelName = PANEL_LABEL_KEYS[id];
    return { id, name: panelName ? t(panelName) : shownLayerName(row?.name, id), icon: row?.icon || tileIcon(id) };
  });
});
function openSuggested() {
  revealDataLayers(chrome);
  finder.pick(suggestions.value.map((layer) => layer.id));
}

</script>

<template>
  <section ref="viewBox" class="view-context" :aria-label="globeView ? t('Globe view') : t('In view')" tabindex="-1">
    <!-- Where the view looks: the place and its local time, or the globe. -->
    <template v-if="globeView">
      <h3 class="view-context__title">{{ t('Globe view') }}</h3>
      <HeaderClock />
    </template>
    <template v-else>
      <p class="view-context__eyebrow">{{ t('In view') }}<template v-if="!store.card && !missionSetAside"> · {{ t('Nothing selected') }}</template></p>
      <h3 class="view-context__title view-context__title--place">
        <span :title="placeName">{{ placeName }}</span>
        <UiButton v-if="headerPin" class="view-context__pin" :pressed="headerPinned" pressed-class="is-on" :label="headerPinLabel" @click="toggleHeaderPin">
          <UiIcon name="keep" :size="null" />
        </UiButton>
      </h3>
      <HeaderClock />
    </template>
    <UiButton v-if="replayWithoutTimeline" class="view-context__return-live" data-return-live variant="action" @click="worldTime.goLive()">{{ t('Back to live') }}</UiButton>
    <!-- Worldwide counts lead every no-selection view, above the Radio and
         Missions rosters; layer cards follow. -->
    <template v-if="countTiles.length">
      <div class="view-context__counts-head">
        <h4 id="view-context-counts-title" class="view-context__label">{{ countsTitle }}</h4>
        <UiButton class="layer-card__toggle view-context__counts-toggle" data-counts-toggle :aria-expanded="String(!countsFolded)" aria-controls="view-context-counts" :label="countsFolded ? t('Expand {name}', { name: countsTitle }) : t('Collapse {name}', { name: countsTitle })" @click="toggleCounts">
          <UiIcon name="chevron_right" :size="null" />
        </UiButton>
      </div>
      <div v-show="!countsFolded" id="view-context-counts">
      <div ref="tileGrid" class="view-context__tiles view-context__tiles--counts" :style="tilePages > 1 && tileGridHeight ? { minHeight: `${tileGridHeight}px` } : undefined">
        <component :is="tileOpens(tile) ? 'button' : 'div'" v-for="tile in shownTiles" :key="tile.id" class="view-context__tile" :class="{ 'view-context__tile--pending': tile.pending, 'view-context__tile--on': tile.on }" :data-count-layer="tile.id" :type="tileOpens(tile) ? 'button' : undefined" @click="openTile(tile)" :title="[tile.name, tile.hint, tile.age && t('Last known {age}', { age: tile.age })].filter(Boolean).join(' · ') || undefined">
          <span class="view-context__tile-name">
            <UiIcon :name="tile.icon" :size="null" />
            <span class="view-context__tile-label">{{ tile.name }}</span>
          </span>
          <span class="view-context__tile-on" :data-on="String(Boolean(tile.on))">{{ tile.on ? t('On') : t('Off') }}</span>
          <strong>{{ tile.count }}</strong>
          <small v-if="hasLoadedCounts || tile.age || tile.shownText || tile.live" class="view-context__tile-age">{{ countCaptionLead(tile) }}<template v-if="countCaptionLead(tile) && tile.age"> · </template><span v-if="tile.age" class="view-context__tile-age-value">{{ tile.age }}</span></small>
        </component>
        <!-- A short last page keeps the grid's height: blanks take the empty places. -->
        <div v-for="n in (tilePages > 1 ? COUNT_TILE_PAGE - shownTiles.length : 0)" :key="`blank-${n}`" class="view-context__tile view-context__tile--blank" aria-hidden="true"></div>
      </div>
      <nav v-if="tilePages > 1" class="view-context__tile-pages" :aria-label="t('Pages')">
        <UiButton class="view-context__tile-step" data-tile-step="previous" :label="t('Previous')" :disabled="currentTilePage === 0" @click="turnTilePage(currentTilePage - 1)"><UiIcon name="chevron_left" :size="null" /></UiButton>
        <UiButton v-for="n in tilePages" :key="n" class="view-context__tile-page" :aria-current="currentTilePage === n - 1 ? 'page' : undefined" :label="formatNumber(n)" @click="turnTilePage(n - 1)" />
        <UiButton class="view-context__tile-step" data-tile-step="next" :label="t('Next')" :disabled="currentTilePage >= tilePages - 1" @click="turnTilePage(currentTilePage + 1)"><UiIcon name="chevron_right" :size="null" /></UiButton>
      </nav>
      </div>
    </template>

    <p v-if="!anyOn && contextNeedle" class="view-context__empty" role="status">{{ tn(0, '{n} results', '{n} results', { n: formatNumber(0) }) }}</p>
    <div v-if="!anyOn || placeFacts.length" class="view-context__tiles view-context__tiles--facts">
      <div v-for="fact in placeFacts" :key="fact.label" class="view-context__tile" :data-context-section="fact.section || undefined" :title="fact.title || undefined" :aria-busy="fact.busy || undefined">
        <span class="view-context__tile-name">{{ fact.label }}</span>
        <strong>{{ fact.value }}</strong>
        <small v-if="fact.note" class="view-context__tile-age">{{ fact.note }}</small>
        <a v-if="fact.weatherCredit" class="ui-chip view-context__weather-source" href="https://open-meteo.com/" target="_blank" rel="noopener" :aria-label="t('Weather data by Open-Meteo.com')" translate="no">Open-Meteo</a>
      </div>
    </div>
    <template v-if="!anyOn">
      <AltitudeGraph v-if="Number.isFinite(view?.heightM)" class="view-context__camera" :altitude-m="view.heightM" :tick="cameraTick" :label="t('Camera height')" unit="metric" compact />
      <!-- Keep the Radio and Cameras hosts mounted while both are off. -->
      <template v-if="!inlineCamera">
        <slot name="lead" />
        <NearbyMissions :feed="missionsFeed" />
      </template>
      <slot name="cameras" />
    </template>

    <template v-else>
      <ContextRadius v-if="rangeSlot" :class="{ 'view-context__radius--idle': !showRange }" :inert="!showRange || undefined" :aria-hidden="!showRange || undefined" :label="t('Overhead range')" overhead />

      <!-- The shapes the person drew, before the layers' lists. -->

      <h4 v-if="layerCards.length || readingTiles.length || overlayTiles.some((tile) => !isFolded(tile)) || listsOn" class="view-context__label">{{ t('Layers') }}</h4>
      <!-- Search status stays visible when search narrows the cards. The
           cards' box is the focus target when a row goes. -->
      <div class="view-context__blocks view-context__cards" tabindex="-1">
        <p v-if="searchStatus" class="view-context__empty" role="status">{{ searchStatus }}</p>
        <template v-for="card in layerSequence" :key="card.id">
        <!-- Radio, Space Missions and Cameras each have their own list. -->
        <template v-if="card.radio || card.missions">
          <template v-if="!inlineCamera">
            <slot v-if="card.radio" name="lead" />
            <NearbyMissions v-else :feed="missionsFeed" />
          </template>
        </template>
        <slot v-else-if="card.cameras" name="cameras" />
        <LayerCard
          v-else
          :key="card.id"
          :memory-id="`layer:${card.id}`"
          :layer-id="card.id"
          :name="card.name"
          :icon="card.icon"
          :tone="card.tone"
          :tone-text="card.toneText"
          :headline="card.headline"
          :scope="card.scopeText"
          :bar="summaries[card.id] ? null : card.bar"
          :rows="card.rows"
          :beyond="card.beyond"
          :overhead-rows="card.overhead?.items"
          :overhead-label="card.overhead?.count ? `${scopeLabel('overhead')} · ${formatNumber(card.overhead.count)}` : ''"
          :more="card.more"
          :divider="card.divider"
          :end="card.end"
          :rows-label="card.rowsLabel"
          :nearest-badge="!globeView"
          :collapsed="collapseCards"
          :page-key="listPageKey"
          :expanded="Boolean(contextNeedle)"
          :select-item="selectRow"
          :aria-label="[card.name, card.scopeText, card.headline].filter(Boolean).join(' · ')"
        >
          <template v-if="summaries[card.id]" #summary>
            <div class="view-context__summary" :data-layer="card.id">
              <ContextSummary
                :center="view?.center || null"
                :layer-id="card.id"
                :summary="summaries[card.id]"
                :caption="summaries[card.id].caption || (summaries[card.id].headline ? card.state || '' : '')"
                @pick="(item, event) => openSummaryItem(card.id, item, event)"
              />
            </div>
          </template>
          <template v-else-if="card.bar" #summary>
            <p v-if="card.scope === 'total'" class="view-context__count-unit">{{ scopeLabel('loaded') }}</p>
            <ContextBreakdownBar :parts="card.bar.parts" />
            <p v-if="card.id === 'satellites' && card.scope !== 'total' && card.bar.total !== card.count" class="view-context__bar-key">
              {{ t('Breakdown covers {n} of {total} loaded', { n: formatNumber(card.bar.total), total: formatNumber(card.count) }) }}
            </p>
          </template>
          <p v-if="card.sampleFailed" class="view-context__problem" role="status">{{ scopeLabel('loaded') }} · {{ inspectorFeedLabel('unavailable') }}</p>
          <p v-if="card.id === 'traffic' && Number.isFinite(card.count) && !countStatus(card)" class="view-context__count-unit">{{ t('Road segments') }}</p>
          <LayerFilters v-if="filtersInCard(store.layerModule(card.id))" :layer-id="card.id" />
          <template v-if="filtersInCard(store.layerModule(card.id))" #after="{ from, to, countRows }">
            <FilteredOut v-if="!contextNeedle" @keyboard-selection="emit('keyboardSelection', $event)" :from="from" :to="to" :count-rows="countRows" :layer-id="card.id" :lat="view?.center?.lat ?? null" :lon="view?.center?.lon ?? null" />
          </template>
        </LayerCard>
        </template>
      </div>
      <!-- Readings run full width, one row a layer, as the weather card's do. -->
      <div v-if="readingTiles.length" class="view-context__tiles view-context__tiles--rows">
        <div v-for="tile in readingTiles" :key="tile.id" class="view-context__tile view-context__tile--value" :data-layer="tile.id" :aria-label="[tile.name, tile.scopeLine, tile.countText].filter(Boolean).join(' · ')" :title="tile.reading.detail || undefined">
          <span class="view-context__tile-name">
            <i class="view-context__dot" :class="`view-context__dot--${tile.tone}`" role="img" :aria-label="tile.toneText" :title="tile.toneText"></i>
            <UiIcon :name="tile.icon" :size="null" />
            <span>{{ tile.name }}</span>
          </span>
          <FieldPill :text="tile.reading.short || tile.reading.value" :level="tile.reading.level || ''" :color="tile.reading.color || ''" />
          <small v-if="tile.reading.measure" class="view-context__tile-age">{{ tile.reading.measure }}</small>
          <small v-if="tile.reading.detail" class="view-context__tile-age">{{ tile.reading.detail }}</small>
          <small v-if="tile.countLine" class="view-context__tile-age view-context__tile-count">{{ tile.countLine }}</small>
          <small v-if="tile.countState" class="view-context__tile-age" role="status">{{ tile.countState }}</small>
          <small v-if="tile.reading.age" class="view-context__tile-age">{{ tile.reading.age }}</small>
          <small v-if="tile.scopeLine" class="view-context__tile-age">{{ tile.scopeLine }}</small>
          <div v-if="tile.group && (summaries[tile.id]?.items?.length || summaries[tile.id]?.caption)" class="view-context__summary" :data-layer="tile.id">
            <span v-if="summaries[tile.id].items?.length" class="view-context__block-name">{{ summaries[tile.id].itemsLabel || tile.name }}</span>
            <ContextSummary :center="view?.center || null" :layer-id="tile.id" :summary="summaries[tile.id]" :caption="summaries[tile.id].caption || ''" @pick="(item, event) => openSummaryItem(tile.id, item, event)" />
          </div>
        </div>
      </div>
      <template v-if="!globeView">
        <template v-for="group in sideGroups" :key="group.key">
          <h4 v-if="group.key === 'values' && pointReads" class="view-context__label">{{ t('At the centre of the view') }}</h4>
          <div v-if="group.key === 'overlays'" class="view-context__blocks">
          <div v-for="tile in group.tiles" :key="tile.id" class="view-context__block layer-card layer-card--empty" :data-layer="tile.id" :aria-label="[tile.name, tile.value, tile.detail].filter(Boolean).join(' · ')">
            <div class="view-context__block-head">
              <i class="view-context__dot" :class="`view-context__dot--${tile.tone}`" role="img" :aria-label="tile.toneText" :title="tile.toneText"></i>
              <UiIcon class="entity-mark entity-mark--glyph" :name="tile.icon" :size="null" />
              <span class="view-context__block-name">{{ tile.name }}</span>
              <strong>{{ tile.value }}</strong>
            </div>
            <p v-if="tile.what" class="view-context__tile-age layer-card__scope">{{ tile.what }}</p>
            <p v-if="tile.detail" class="view-context__tile-age layer-card__scope">{{ tile.detail }}</p>
          </div>
          </div>
          <div v-else class="view-context__tiles view-context__tiles--rows">
            <div v-for="tile in group.tiles" :key="tile.id" class="view-context__tile view-context__tile--value" :data-layer="tile.id" :title="tile.detail || undefined">
              <span class="view-context__tile-name">
                <i class="view-context__dot" :class="`view-context__dot--${tile.tone}`" role="img" :aria-label="tile.toneText" :title="tile.toneText"></i>
                <UiIcon :name="tile.icon" :size="null" />
                <span>{{ tile.name }}</span>
              </span>
              <FieldPill :text="tile.short || tile.value" :level="tile.level || ''" :color="tile.color || ''" />
              <small v-if="tile.measure" class="view-context__tile-age">{{ tile.measure }}</small>
              <small v-if="tile.detail" class="view-context__tile-age">{{ tile.detail }}</small>
              <small v-if="tile.age" class="view-context__tile-age">{{ tile.age }}</small>
            </div>
          </div>
        </template>
      </template>
      <!-- A field's own list under the tiles: its areas by band (GNSS). -->
      <template v-if="!globeView">
        <div v-for="layer in fieldSummaries" :key="layer.id" class="view-context__block view-context__summary" :data-layer="layer.id">
          <div class="view-context__block-head">
            <UiIcon class="entity-mark entity-mark--glyph" :name="layer.icon" :size="null" />
            <span class="view-context__block-name">{{ summaries[layer.id].itemsLabel || layer.name }}</span>
          </div>
          <ContextSummary :center="view?.center || null" :layer-id="layer.id" :summary="summaries[layer.id]" :caption="summaries[layer.id].caption || ''" @pick="(item, event) => openSummaryItem(layer.id, item, event)" />
        </div>
      </template>
      <!-- The weather where the view looks, from the reading that also gives
           the local time. -->
      <!-- A camera opened in the view takes the weather above its details. -->
      <ViewWeather v-if="!inlineCamera" v-bind="weatherCard" />
      <p v-for="layer in problems" :key="layer.id" class="view-context__problem" :class="{ 'view-context__problem--quiet': layer.problemQuiet }">{{ layer.name }} · {{ layer.problem }}</p>

      <p v-if="globeView" class="view-context__hint">{{ t('Click anything on the globe to see its card.') }}</p>
    </template>
    <UiButton v-if="imageryRow" class="view-context__pointer" data-imagery-row @click="openImagery">
      <UiIcon :name="FIELD_ICONS['recent-imagery']" :size="null" />
      <span class="view-context__pointer-text">{{ imageryRow.before }}<span class="view-context__pointer-date">{{ imageryRow.date }}</span>{{ imageryRow.after }}</span>
      <span class="view-context__pointer-go">{{ t('Open') }}<UiIcon name="chevron_right" directional :size="12" /></span>
    </UiButton>

    <SuggestedLayers v-if="hasDataLayers" :layers="suggestions" @open="openSuggested" />
    <UiButton v-if="hasDataLayers && !dataLayersOpen && (contextNeedle || (!anyOn && !suggestions.length))" class="view-context__pointer" @click="openDataLayers">
      <UiIcon name="layers" :size="null" />
      <span class="view-context__pointer-text">{{ anyOn ? t('Open Data Layers') : globeView ? t('Turn on layers to see the world now') : t('Turn on layers to see what is around') }}</span>
      <span v-if="!anyOn" class="view-context__pointer-go">{{ t('Open') }} <UiIcon name="chevron_right" directional :size="14" /></span>
    </UiButton>
  </section>
</template>
