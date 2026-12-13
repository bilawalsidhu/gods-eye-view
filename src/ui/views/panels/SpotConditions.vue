<script setup>
import { computed, inject, nextTick, unref, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { formatNumber, onLocaleChange, t } from '../../../i18n/index.js';
import { contextAgeText } from '../../contextTime.js';
import { hazardReadNear, hazardRowCap, hazardSearchFields, HAZARD_LAYERS } from '../../spotConditions.js';
import { useOmnibarStore } from '../../stores/omnibar.js';
import { shownLayerName } from '../../layerNames.js';
import { flightsFeedStatus, inspectorFeedLabel, presentLayerRow, splitBar } from '../../layerRowState.js';
import { FIELD_ICONS, fieldReadingsAt } from '../../fieldReading.js';
import { cardFilter, filtersInCard } from '../../entityCardFacts.js';
import { entityKind } from '../../../data/entityContext.js';
import { greatCircleKm } from '../../../geoDistance.js';
import { isOverheadLayer, overheadFold, overheadUnlisted } from '../../inspectorOverhead.js';
import { contextRadiusKm, contextRadiusVisible, markRadiusChanged, overheadRangeKm, radiusChangedFor } from '../../contextRadius.js';
import { contextNeedle, matchesContextSearch } from '../../contextSearch.js';
import { LIST_BEYOND_ROWS, LIST_ROWS, composeNearbyRows, rememberedRows, sayWords, useEntityCardStore } from '../../stores/entityCard.js';
import { nearbyGroups, ownLayerFirst, remembersSeen } from '../../nearbyGroups.js';
import UiButton from '../../kit/UiButton.vue';
import { LIST_PAGE_SIZE } from '../../contextNearby.js';
import UiIcon from '../../kit/UiIcon.vue';
import LayerCard from './LayerCard.vue';
import LayerFilters from './LayerFilters.vue';
import FilteredOut from './FilteredOut.vue';
import CamsCredit from './CamsCredit.vue';
import { inspectorScopeLabel } from '../../inspectorSpatialIndex.js';
import ContextRadius from './ContextRadius.vue';
import { overheadAnchorAltitudeM } from '../../placeCard.js';
import { useCockpitStore } from '../../stores/cockpit.js';
import { focusCardTitle, focusedRow, replacementRow } from '../../cardFocus.js';

// Conditions here, then Nearby, at the foot of every card. Conditions here
// reads each field layer that is on (wind, GNSS integrity, air quality,
// recent imagery) at the item itself, worded as the Inspector's value tiles.
// Nearby groups items by enabled layer, the selected item's layer first,
// and sorts each group by distance. The Radius control sets how far the
// lists reach; with Flights or Local ADS-B on, the Overhead range slider sets
// how far aircraft count as overhead. A satellite groups loaded items inside
// and outside its swath, or within the radius without a sensor.
// Natural hazards near the item follow (earthquakes, tropical
// storms and wildfire perimeters from their public feeds, also while those
// layers are off; satellite fire hits only while FIRMS is on), then warnings
// broadcast by things nearby.
const props = defineProps({
  lat: { type: Number, required: true },
  lon: { type: Number, required: true },
  /** The selected item's own key, left out of the lists. */
  excludeKey: { type: String, default: '' },
  /** The selected item's row in its layer when that key is not `excludeKey` (a pinned mission's launch site). */
  rowExcludeKey: { type: String, default: '' },
  /** The selected item's layer, listed first. */
  ownLayer: { type: String, default: '' },
  approximate: Boolean,
  embedded: Boolean,
  /** A satellite's swath width: the lists look inside it instead. */
  swathKm: { type: Number, default: null },
  /**
   * How far the item moves before its hazards are read again: 1 km for
   * something that stays put (a correction of its position), 25 km for one
   * that moves.
   */
  settleKm: { type: Number, default: 1 },
  /** What the lists are near, when it is not the selected card (a mission). */
  name: { type: String, default: '' },
});

const store = useEntityCardStore();
// A layer whose filters live in its card (FIRMS) shows them under its list.
const omnibar = useOmnibarStore();
const shown = inject('contextViewShown', true);
const scopeOwner = () => unref(shown) && globalThis.document?.visibilityState !== 'hidden';
const releaseScope = store.setSelectedScopeOwner(scopeOwner);
onBeforeUnmount(releaseScope);
const isSatellite = computed(() => props.ownLayer === 'satellites');
// A mission stands at its pad even while another item's card is open beneath it.
const subjectCard = computed(() => store.card?.key === props.excludeKey ? store.card : null);
// The row left out of the lists: the item's own, or the mission a pinned launch site stands for.
const listExcludeKey = computed(() => props.rowExcludeKey || props.excludeKey);
// What Nearby reads at the item, as the assistant's export reads it.
const nearby = computed(() => {
  void tick.value;
  void store.layerRevision;
  if (!scopeOwner()) return { scoped: [], scopedIds: [], lists: [] };
  return nearbyGroups(store, {
    lat: props.lat, lon: props.lon, live: store.liveLayers(), radiusKm: radiusKm.value,
    ownLayer: props.ownLayer, excludeKey: listExcludeKey.value, query: contextNeedle.value, satellite: isSatellite.value,
    scopedRead: Boolean(store.view?.center), anchorAltitudeM: overheadAnchorAltitudeM(subjectCard.value),
    limit: LIST_ROWS, beyond: LIST_BEYOND_ROWS, page: LIST_PAGE_SIZE,
  });
});
// The layers read through Inspect's local scopes.
const spatialLayers = computed(() => nearby.value.scopedIds);
const scopedGroups = computed(() => nearby.value.scoped.map(group => ({ ...group, bar: splitBar(group.breakdown, 1), layerName: shownLayerName(group.layerName, group.layerId) })));
const groupLabel = scope => inspectorScopeLabel(scope, radiusKm.value, props.name || store.card?.title);


// What the layers have nearby moves with their records; read it often.
const tick = ref(0);
let timer = null;
onMounted(() => {
  timer = setInterval(() => {
    if (
      globalThis.document?.hidden ||
      globalThis.document?.visibilityState === 'hidden'
    )
      return;
    tick.value++;
  }, 4000);
});
onBeforeUnmount(() => clearInterval(timer));

const inSwath = computed(() => Number.isFinite(props.swathKm) && props.swathKm > 0);
const radiusKm = computed(() => (inSwath.value ? props.swathKm / 2 : contextRadiusKm.value));
// A new or cleared pick takes the ring away. Otherwise the bridge keeps it.
onBeforeUnmount(() => {
  // A mission's card goes when Context collapses, while Space Missions keeps it selected.
  const selected = store.card?.key === props.excludeKey || store.shownKey() === props.excludeKey;
  if (!selected || store.locationWithheld) store.setRadiusRing(null);
  else store.setRadiusRing(undefined, undefined, { owned: false });
});
const km = (n) => t('{n} km', { n: formatNumber(n) });
const title = computed(() =>
  inSwath.value
    ? t('Inside the swath · {width} wide', { width: km(Math.round(props.swathKm)) })
    : props.name || store.card?.title
      ? t('Near {item}', { item: props.name || store.card.title })
      : t('Nearby · {radius}', { radius: km(contextRadiusKm.value) }),
);

// Each field layer that is on, read at the item on the same poll as the
// lists: a layer that is off, or outside its coverage here, has no row, and
// none left leaves the group out.
const fields = computed(() => {
  if (!scopeOwner()) return [];
  void tick.value;
  void store.managerVersion;
  void store.layerRevision;
  // The item's own layer is the card itself: no second reading of it.
  return fieldReadingsAt(store, props.lat, props.lon, { ownLayer: props.ownLayer }).map(({ row, layer, reading }) => ({
    ...layer,
    ...reading,
    name: shownLayerName(row.name, row.id),
    icon: FIELD_ICONS[row.id] || entityKind(row.id).icon,
  }));
});

// The Context search narrows every list below to what holds its text.
const searching = computed(() => Boolean(contextNeedle.value));
// Flights answers with its closest aircraft outside a search and off a satellite card.
const closestFlights = computed(() => !(searching.value || isSatellite.value));
const shownFields = computed(() =>
  fields.value.filter((field) => matchesContextSearch(field.name, field.value, field.detail)),
);
const lists = computed(() => nearby.value.lists);

// Flights always answers in the card, from the item: aircraft within the
// radius sit in the lists; with none there, the closest three with their
// distance; with none loaded, why.
const FLIGHTS = 'flights';
const flightsBlock = computed(() => {
  void tick.value;
  void store.managerVersion;
  void store.layerRevision;
  if (!closestFlights.value || !scopeOwner()) return null;
  const row = store.allLayers().find((layer) => layer.id === FLIGHTS && layer.enabled);
  if (!row) return null;
  const group = scopedGroups.value.find((list) => list.layerId === FLIGHTS) ?? lists.value.find((list) => list.layerId === FLIGHTS);
  if (group?.items.length || group?.beyond?.length || group?.overhead?.count) return null;
  const name = shownLayerName(row.name, row.id);
  const { tone, updatedAt } = presentLayerRow(row);
  const status = flightsFeedStatus({
    readFailed: group?.readFailed,
    loading: group?.loading,
    tone,
    updatedAt: updatedAt ?? (row.stats?.count ? 0 : null),
  }) || t('No nearby aircraft');
  return { name, group: null, status };
});
// Each layer as one card, as in Inspect: the count within the radius, its
// bar, then its items nearest first, carrying on past the radius.
const tones = computed(() => {
  void tick.value;
  void store.layerRevision;
  return new Map(store.liveLayers().map((row) => [row.id, presentLayerRow(row).tone]));
});
const nearCards = computed(() => {
  const item = props.name || store.card?.title || '';
  const at = { lat: props.lat, lon: props.lon };
  // A short list fills from what the layer has seen; a satellite's card
  // only for the layers it lists past its swath.
  const remembers = (layerId) => remembersSeen(layerId, { query: contextNeedle.value, satellite: isSatellite.value });
  // A list with nothing in or past the radius: its remembered rows, kept for the card below.
  const seenAlone = new Map();
  const remembered = (list) => {
    if (!remembers(list.layerId)) return false;
    const seen = rememberedRows(store.layerModule(list.layerId), list.layerId, at, [], LIST_PAGE_SIZE, listExcludeKey.value);
    seenAlone.set(list.layerId, seen);
    return seen.length > 0;
  };
  // Keep a layer with no rows here only when it has remembered rows to show.
  const keepsFilters = (layerId) => {
    if (searching.value) return false;
    const module = store.layerModule(layerId);
    if (!filtersInCard(module)) return false;
    const { thresholdActive, optionActive } = cardFilter(module.getRowControls());
    return (module.getFilteredOutCount?.() ?? 0) > 0 || thresholdActive || optionActive;
  };
  const listed = lists.value.filter((list) => (list.layerId !== FLIGHTS || !flightsBlock.value) &&
    (list.items.length || list.beyond?.length || keepsFilters(list.layerId) || remembered(list)));
  // A layer whose filters live in its card keeps that card while they leave items out.
  if (scopeOwner())
    for (const { id, name } of store.liveLayers())
      if (filtersInCard(store.layerModule(id)) && keepsFilters(id) &&
          !lists.value.some((list) => list.layerId === id) && !scopedGroups.value.some((list) => list.layerId === id))
        listed.push({ layerId: id, layerName: shownLayerName(name, id), count: 0, items: [] });
  // A layer read under Conditions here (Air quality) has its value there,
  // and keeps its Nearby card while it has rows to list.
  const read = new Set(fields.value.filter((field) => !field.empty && !field.failed).map((field) => field.id));
  const cards = [...scopedGroups.value.filter(group => group.layerId !== FLIGHTS || !flightsBlock.value), ...listed];
  // The item's own layer leads.
  return ownLayerFirst(cards, props.ownLayer).map((group) => {
    const { rows, beyond, count } = composeNearbyRows(
      store.layerModule(group.layerId), group, {
        center: at, radiusKm: radiusKm.value, pageSize: LIST_PAGE_SIZE,
        remembers: remembers(group.layerId), excludeKey: listExcludeKey.value,
        seen: seenAlone.get(group.layerId),
      },
    );
    const tone = tones.value.get(group.layerId) || 'nominal';
    const unlisted = (Number.isFinite(count) ? Math.max(0, count - rows.length) : 0) + overheadUnlisted(group.overhead);
    const empty = !rows.length && !beyond.length;
    const fold = overheadFold({ count, overhead: group.overhead, settled: !group.readFailed && !group.loading });
    const overheadLabel = inspectorScopeLabel('overhead', overheadRangeKm.value);
    // Nothing within the radius but the nearest past it listed: the head
    // counts those rows, and the card opens on them.
    const beyondOnly = !inSwath.value && !count && !rows.length && beyond.length > 0 && !unlisted && !group.overhead?.count;
    return {
      beyondOnly,
      id: group.layerId,
      name: shownLayerName(group.layerName, group.layerId),
      icon: group.icon,
      tone,
      toneText: inspectorFeedLabel(tone),
      headline: group.readFailed ? t('Unavailable') : group.loading ? t('Loading') : formatNumber(beyondOnly ? beyond.length : fold.count),
      stateWord: Boolean(group.readFailed || group.loading),
      scope: group.readFailed || group.loading || inSwath.value ? '' : (fold.overheadOnly ? overheadLabel : fold.both ? [groupLabel('nearby'), overheadLabel].join(' · ') : groupLabel(empty || beyondOnly ? 'none' : 'nearby')),
      bar: group.bar ?? splitBar(group.breakdown, 1),
      rows,
      overhead: group.overhead,
      beyond: unlisted ? [] : beyond,
      more: searching.value ? 0 : unlisted,
    };
  }).filter((card) => !read.has(card.id) || card.rows.length || card.beyond.length || card.overhead?.count || card.more);
});
const divider = computed(() =>
  inSwath.value ? t('Outside the swath') : t('Beyond {n} km', { n: formatNumber(radiusKm.value) }),
);
// A card that goes (its layer has nothing left to list) takes its rows with
// it, which then cannot hand focus on: a focused row moves to the same row
// now listed elsewhere in Nearby, or one of the same layer, else to the
// card's title. Focus that moved elsewhere stays.
const root = ref(null);
// The title of the card these lists are in: a standalone mission card has no #entity-card.
const focusOwnTitle = () => focusCardTitle(root.value?.closest('.entity-card') ?? undefined);
watch(nearCards, () => {
  const doc = globalThis.document;
  const active = doc?.activeElement;
  if (!root.value?.contains(active)) return;
  const was = focusedRow(root.value, active);
  void nextTick(() => {
    const now = doc.activeElement;
    if (now && now !== doc.body && now.isConnected) return;
    const row = was && root.value && replacementRow(root.value, was, 'button[data-via-key]');
    if (row) row.focus();
    else focusOwnTitle();
  });
}, { flush: 'pre' });

const alerts = computed(() => {
  void tick.value;
  return store
    .alertsAt(props.lat, props.lon, {
      radiusKm: radiusKm.value,
      limit: searching.value ? 40 : 4,
      excludeKey: props.excludeKey,
    })
    .filter((alert) => matchesContextSearch(alert.title, sayWords(alert.words, alert.text), alert.text));
});

// Hazards near the item, from the feeds the hazard layers read, kept for
// five minutes whichever spot asks (spotConditions.js): the same cache
// guards every read here, the scheduled ones included, so a feed is asked at
// most once every five minutes. They look out as far as the Context radius,
// also on a satellite's card. They
// are read again once the item has moved more than `settleKm` (after a
// short settle), when the radius or FIRMS changes, in a new language, and
// every five minutes while the card stays open.

// Far enough out to see the markers (and pick one), not just the ground.
const HAZARD_RANGE_M = { quake: 120000, storm: 1500000, wildfire: 40000, hotspots: 180000 };
const SETTLE_MS = 350;
const REREAD_MS = 5 * 60_000;
const hazards = ref([]);
const hazardsPending = ref(true);
const hazardsFailed = ref([]);
let hazardsAt = null;
let readingHazards = 0;
let settleTimer = 0;
const layerRows = () => omnibar.controls?.layers() || [];
// Satellite fire hits need FIRMS on: read live wherever it decides a request
// or a row, never from a copy that may be seconds old.
const firmsLive = () => Boolean(layerRows().find((layer) => layer.id === HAZARD_LAYERS.hotspots)?.enabled);
// What the template follows to notice FIRMS turning on or off: at once, from
// manager changes, layer updates and the poll.
const firesOn = computed(() => {
  void store.managerVersion;
  void store.layerRevision;
  void tick.value;
  return firmsLive();
});
async function readHazards() {
  hazardsAt = { lat: props.lat, lon: props.lon };
  const mine = ++readingHazards;
  const { rows, failed } = await hazardReadNear(props.lat, props.lon, contextRadiusKm.value, { fires: firmsLive(), excludeKey: props.excludeKey })
    .catch(() => ({ rows: [], failed: Object.keys(HAZARD_LAYERS) }));
  if (readingHazards !== mine) return;
  hazards.value = rows;
  hazardsFailed.value = failed;
  hazardsPending.value = false;
}
watch(
  () => [props.lat, props.lon],
  () => {
    if (!hazardsAt) return void readHazards();
    if (greatCircleKm(hazardsAt, { lat: props.lat, lon: props.lon }) <= props.settleKm) return;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => void readHazards(), SETTLE_MS);
  },
  { immediate: true },
);
watch([contextRadiusKm, firesOn], () => void readHazards());
const stopLocale = onLocaleChange(() => void readHazards());
let rereadTimer = 0;
onMounted(() => {
  rereadTimer = setInterval(() => {
    if (
      globalThis.document?.hidden ||
      globalThis.document?.visibilityState === 'hidden'
    )
      return;
    void readHazards();
  }, REREAD_MS);
});
onBeforeUnmount(() => {
  clearInterval(rereadTimer);
  clearTimeout(settleTimer);
  stopLocale();
});
const hazardLayers = computed(() => {
  void store.managerVersion;
  void store.layerRevision;
  void tick.value;
  const rows = layerRows();
  return Object.fromEntries(
    Object.entries(HAZARD_LAYERS).map(([kind, id]) => {
      const row = rows.find((layer) => layer.id === id);
      return [kind, row ? { id, name: shownLayerName(row.name, id), on: Boolean(row.enabled) } : null];
    }),
  );
});
// Fire hits show only while FIRMS is on now, whatever a read found earlier.
const liveHazards = computed(() =>
  hazards.value.filter((hazard) => hazard.kind !== 'hotspots' || firesOn.value),
);
// The radius scopes the layers that are on and the hazards near: with no
// layer on and no hazard listed it scopes nothing, so neither the slider nor
// the ring shows. Once the radius is changed on this card the slider stays,
// kept for the card when Inspect is folded and reopened, so a radius that
// left nothing listed can be widened again.
const radiusChanged = ref(radiusChangedFor(props.excludeKey));
watch(contextRadiusKm, () => {
  radiusChanged.value = true;
  markRadiusChanged(props.excludeKey);
});
const radiusUseful = computed(() => {
  void tick.value;
  void store.layerRevision;
  return radiusChanged.value || inSwath.value || store.liveLayers().length > 0 || liveHazards.value.length > 0;
});
// Collapsing Context keeps the ring with the selection. The bridge follows
// a moving item in both states. Covered views and withheld positions hide it.
const cockpit = useCockpitStore();
watch(
  [contextRadiusVisible, () => props.lat, () => props.lon, radiusKm, () => Boolean(cockpit.presence?.active), () => Boolean(store.locationWithheld), radiusUseful],
  ([draw, lat, lon, radius, inCockpit, withheld, useful]) => {
    const shown = draw && useful && !inCockpit && !withheld;
    store.setRadiusRing(shown ? { lat, lon, altitudeM: subjectCard.value?.altitudeM, renderAltitudeM: subjectCard.value?.renderAltitudeM, onGround: subjectCard.value ? subjectCard.value.onGround : true, key: props.excludeKey } : null, radius, { owned: true });
  },
  { immediate: true },
);
const matchingHazards = computed(() =>
  liveHazards.value.filter((hazard) => matchesContextSearch(...hazardSearchFields(hazard, hazardLayers.value[hazard.kind]?.name))),
);
const shownHazards = computed(() => matchingHazards.value.slice(0, hazardRowCap(searching.value)).map(hazard => ({
  ...hazard,
  detail: [hazard.detail, Number.isFinite(hazard.time) ? contextAgeText(Date.now() - hazard.time) : ''].filter(Boolean).join(' · '),
})));
const failedKinds = computed(() => hazardsFailed.value.filter((kind) => kind !== 'hotspots' || firesOn.value));
const hazardState = computed(() => {
  if (searching.value || shownHazards.value.length) return null;
  if (hazardsPending.value) return { mark: '…', label: t('Loading') };
  return failedKinds.value.length ? { mark: '—', label: t('Unavailable') } : null;
});
// Picking a hazard opens it on its own layer, turning that layer on when
// it is off; a hazard with no single item (fire hits) flies to the spot.
// One hazard open at a time: a later pick, another selection or leaving the
// card stops the wait for the layer's item.
const HAZARD_WAIT_MS = 60_000;
// The kind of the last picked hazard its layer never showed, until the next pick.
const hazardMissing = ref('');
const HAZARD_MISSING = {
  quake: () => t("Couldn't find that quake on its layer"),
  storm: () => t("Couldn't find that storm on its layer"),
  wildfire: () => t("Couldn't find that fire on its layer"),
};
const hazardMissingNote = computed(() => HAZARD_MISSING[hazardMissing.value]?.() ?? '');
let hazardOpen = 0;
let stopHazardWait = null;
onBeforeUnmount(() => {
  hazardOpen++;
  stopHazardWait?.();
});
// Leaving the card (another phone sheet, Context collapsed) drops a pick still waiting.
watch(() => unref(shown), (visible) => {
  if (visible) return;
  hazardOpen++;
  stopHazardWait?.();
});
async function openHazardItem(item, kind, keyboard) {
  stopHazardWait?.();
  const mine = ++hazardOpen;
  // A photo or place still loading gives way to this pick, and this one to a later one.
  const ownsPick = store.claimDeferredPick();
  const generation = store.selectionGeneration();
  const camera = store.cameraRevision();
  const cover = store.selectionCover();
  // Once its layer is on, turning it off again drops the pick.
  let enabling = true;
  const current = () => {
    const now = store.selectionCover();
    return mine === hazardOpen && ownsPick() && unref(shown) && store.selectionGeneration() === generation && store.cameraRevision() === camera
      && now?.cleanView === cover?.cleanView && now?.reconstruction === cover?.reconstruction
      && (enabling || !store.layerOff(item.layerId));
  };
  // Off as the row says it is (the omnibar's layer list).
  if (!layerRows().find((row) => row.id === item.layerId)?.enabled) {
    // As a click on the layer's row would (the omnibar's layer control).
    if (!omnibar.controls?.setLayer) return;
    const enabled = await Promise.resolve(omnibar.controls.setLayer(item.layerId, true)).catch(() => false);
    if (enabled === false || !current()) return;
  }
  enabling = false;
  // Retry when the layer updates, until the item opens or the wait expires.
  const open = () => {
    const opened = store.open({ layerId: item.layerId, id: item.id }, { fromCard: true, fly: true, viaKey: hazardRowKey(item) });
    if (opened && keyboard) {
      const selection = store.selectionGeneration();
      void nextTick(() => {
        const doc = globalThis.document;
        if (store.selectionGeneration() === selection && (!doc.activeElement || doc.activeElement === doc.body))
          focusCardTitle();
      });
    }
    return opened;
  };
  if (!current() || open()) return;
  await new Promise((resolve) => {
    const deadline = setTimeout(() => {
      if (current()) hazardMissing.value = kind;
      stop();
    }, HAZARD_WAIT_MS);
    const unwatch = watch(() => [store.layerRevision, store.managerVersion], () => {
      if (!current() || open()) stop();
    });
    function stop() {
      clearTimeout(deadline);
      unwatch();
      if (stopHazardWait === stop) stopHazardWait = null;
      resolve();
    }
    stopHazardWait = stop;
  });
}

// A hazard row with an item names it, so Back returns focus to the row.
const hazardRowKey = (item) => `hazard:${item.layerId}:${item.id}`;
function flyToHazard(hazard, event) {
  // A fire-hit row left over from before FIRMS went off does nothing.
  if (hazard.kind === 'hotspots' && !firmsLive()) return;
  hazardMissing.value = '';
  // The hazard opens as itself: its layer turns on, its item is selected
  // (marker and label on the map), and Back returns to this card.
  if (hazard.item) {
    const keyboard = event.detail === 0 && event.currentTarget === globalThis.document?.activeElement;
    void openHazardItem(hazard.item, hazard.kind, keyboard);
    return;
  }
  hazardOpen++;
  stopHazardWait?.();
  omnibar.runner?.('fly_to_location', {
    latitude: hazard.at.lat,
    longitude: hazard.at.lon,
    viewMode: 'overview',
    rangeM: HAZARD_RANGE_M[hazard.kind] ?? 100000,
  });
}

// The feeds behind the hazard rows, credited in the card: their layers may
// be off, so the map's own credits do not name them.
const HAZARD_SOURCE = { quake: 'USGS', storm: 'NOAA NHC', wildfire: 'NIFC WFIGS', hotspots: 'NASA FIRMS' };
const hazardSources = computed(() => {
  if (hazardsPending.value) return t('Loading');
  const sources = new Set(liveHazards.value.map((hazard) => HAZARD_SOURCE[hazard.kind]).filter(Boolean));
  for (const kind of failedKinds.value) {
    if (HAZARD_SOURCE[kind]) sources.add(`${HAZARD_SOURCE[kind]}: ${t('Unavailable')}`);
  }
  return [...sources].join(' · ');
});

const distance = (n) => {
  const value = t('{n} km', { n: n < 10 ? formatNumber(n, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : formatNumber(Math.round(n)) });
  return props.approximate ? `${value} (${t('approximate')})` : value;
};
</script>

<template>
  <section ref="root" class="spot-conditions" :aria-label="title">
    <div v-if="shownFields.length" class="spot-conditions__block spot-conditions__fields">
      <h4>
        <UiIcon name="location_on" :size="null" />
        <span>{{ t('Conditions here') }}</span>
      </h4>
      <ul>
        <li
          v-for="field in shownFields"
          :key="field.id"
          class="spot-conditions__field"
          :class="{ 'spot-conditions__field--empty': field.empty, 'spot-conditions__field--failed': field.failed }"
          :data-layer="field.id"
          :data-level="field.level || undefined"
          :style="field.color ? { '--field-band': field.color } : undefined"
          :title="field.detail || undefined"
        >
          <UiIcon :name="field.icon" :size="null" />
          <span class="spot-conditions__field-main">
            <span class="spot-conditions__field-head">
              <span class="spot-conditions__field-name">{{ field.name }}</span>
              <small v-if="!field.empty && !field.failed && ['stale', 'degraded', 'unavailable'].includes(field.tone)">{{ field.toneText }}</small>
              <small v-if="field.age" class="spot-conditions__field-age">{{ field.age }}</small>
            </span>
            <strong class="spot-conditions__field-value">
              <i v-if="field.color" class="spot-conditions__field-swatch" aria-hidden="true"></i>
              <i v-else-if="field.failed" class="view-context__dot" :class="`view-context__dot--${field.failedTone}`" aria-hidden="true"></i>
              <span>{{ field.value }}</span>
            </strong>
            <!-- A model value names its source and licence. -->
            <span v-if="field.credit === 'open-meteo'" class="spot-conditions__field-detail">{{ t('Model estimate') }} · <CamsCredit link-class="spot-conditions__field-source" separator=" · " /></span>
            <span v-else-if="field.detail" class="spot-conditions__field-detail">{{ field.detail }}</span>

          </span>
        </li>
      </ul>
    </div>

    <ContextRadius v-if="radiusUseful" class="spot-conditions__radius" :label="t('Radius')" :swath-km="inSwath ? swathKm : null" />
    <ContextRadius v-if="spatialLayers.some(id => isOverheadLayer(id))" :label="t('Overhead range')" overhead />
    <section v-if="nearCards.length" class="spot-conditions__near" :aria-label="title">
      <h4 class="nearby-lists__title spot-conditions__near-title" tabindex="-1">{{ title }}</h4>
      <LayerCard
        v-for="card in nearCards"
        :key="card.id"
        :memory-id="`near:${card.id}`"
        :layer-id="card.id"
        :data-spatial-layer="card.id"
        :name="card.name"
        :icon="card.icon"
        :tone="card.tone"
        :tone-text="card.toneText"
        :headline="card.headline"
        :state-word="card.stateWord"
        :scope="card.scope"
        :bar="card.bar"
        :rows="card.rows"
        :beyond="card.beyond"
        :overhead-rows="card.overhead?.items"
        :overhead-label="card.overhead?.count ? `${inspectorScopeLabel('overhead', overheadRangeKm)} · ${formatNumber(card.overhead.count)}` : ''"
        :more="card.more"
        :divider="divider"
        :collapsed="nearCards.length >= 3 && !card.beyondOnly"
        :page-key="`${excludeKey}:${radiusKm}:${overheadRangeKm}:${contextNeedle}`"
        :expanded="searching"
        :approximate="approximate"
        :external-focus="false"
        :aria-label="[card.name, card.scope, card.headline].filter(Boolean).join(' · ')"
        @focus-lost="focusOwnTitle()"
      >
        <LayerFilters v-if="filtersInCard(store.layerModule(card.id))" :layer-id="card.id" />
        <template v-if="filtersInCard(store.layerModule(card.id))" #after="{ from, to, countRows }">
          <FilteredOut v-if="!searching" :from="from" :to="to" :count-rows="countRows" from-card :layer-id="card.id" :lat="props.lat" :lon="props.lon" />
        </template>
      </LayerCard>
    </section>
    <section v-if="flightsBlock" class="spot-conditions__block" data-spatial-layer="flights">
      <h4>{{ flightsBlock.name }} · {{ flightsBlock.status }}</h4>
    </section>

    <div v-if="shownHazards.length || hazardState || hazardMissingNote" class="spot-conditions__block spot-conditions__hazards">
      <h4>
        <UiIcon name="warning" :size="null" />
        <span>{{ t('Hazards within {radius}', { radius: km(contextRadiusKm) }) }}</span>
        <span class="spot-conditions__count spot-conditions__count--hot" :title="hazardState?.label">{{ hazardState?.mark ?? matchingHazards.length }}</span>
      </h4>
      <ul>
        <li v-for="hazard in shownHazards" :key="`${hazard.kind}-${hazard.title}-${hazard.distanceKm}`" :class="`spot-conditions__hazard--${hazard.kind}`">
          <UiButton :data-row-key="hazard.item ? hazardRowKey(hazard.item) : null" @click="flyToHazard(hazard, $event)">
            <UiIcon :name="hazard.icon" :size="null" />
            <span class="spot-conditions__row-main">
              <span class="spot-conditions__row-title">{{ hazard.title }}</span>
              <span v-if="hazard.detail" class="spot-conditions__row-detail">{{ hazard.detail }}</span>
              <span v-if="hazardLayers[hazard.kind]" class="spot-conditions__row-layer" :class="{ 'is-on': hazardLayers[hazard.kind].on }" :title="hazardLayers[hazard.kind].on ? t('Layer on') : t('Layer off')">
                <span class="spot-conditions__row-dot" aria-hidden="true"></span>{{ hazardLayers[hazard.kind].name }}
              </span>
            </span>
            <span class="spot-conditions__row-meta">{{ distance(hazard.distanceKm) }}<template v-if="hazard.distanceKm >= 0.05 && hazard.direction"> {{ t(hazard.direction) }}</template></span>
          </UiButton>
        </li>
      </ul>
      <p v-if="hazardMissingNote" class="spot-conditions__source" role="status">{{ hazardMissingNote }}</p>
      <p v-if="hazardSources" class="spot-conditions__source">{{ hazardSources }}</p>
    </div>

    <div v-if="alerts.length" class="spot-conditions__block">
      <h4>
        <UiIcon name="emergency_home" :size="null" />
        <span>{{ t('Broadcast alerts') }}</span>
        <span class="spot-conditions__count spot-conditions__count--hot">{{ alerts.length }}</span>
      </h4>
      <ul>
        <li v-for="alert in alerts" :key="alert.key" class="spot-conditions__hazard--alert">
          <UiButton @click="store.open(alert.identity, { fromCard: true })">
            <UiIcon :name="alert.icon" :size="null" />
            <span class="spot-conditions__row-main">
              <span class="spot-conditions__row-title">{{ sayWords(alert.titleWords, alert.title) }}</span>
              <span class="spot-conditions__row-detail">{{ sayWords(alert.words, alert.text) }}</span>
            </span>
            <span class="spot-conditions__row-meta">{{ distance(alert.distanceKm) }}</span>
          </UiButton>
        </li>
      </ul>
    </div>
  </section>
</template>
