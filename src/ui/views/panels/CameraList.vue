<script setup>
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { formatNumber, getLocale, t, tn } from '../../../i18n/index.js';
import { countriesAtPoints, listAdminCountries } from '../../../data/adminBoundaries.js';
import { countryName } from '../../../data/wikidataCities.js';
import { inViewTest, recordMatches } from '../../../data/entityContext.js';
import { greatCircleKm } from '../../../geoDistance.js';
import { distanceText } from '../../distanceText.js';
import { inspectorGroundDistance, inspectorScopeLabel } from '../../inspectorSpatialIndex.js';
import { inspectorScope, useEntityCardStore } from '../../stores/entityCard.js';
import { usePanelChromeStore } from '../../stores/panelChrome.js';
import { useCctvStore } from '../../stores/cctv.js';
import { inspectorFeedLabel } from '../../layerRowState.js';
import { contextRadiusKm } from '../../contextRadius.js';
import { contextNeedle, contextSearchText } from '../../contextSearch.js';
import EntityCard from './EntityCard.vue';
import ContextListCard from '../../kit/ContextListCard.vue';
import UiSelect from '../../kit/UiSelect.js';
import CityFilterChips from './CityFilterChips.vue';

const props = defineProps({
  shown: { type: Boolean, default: false },
  selected: { type: String, default: null },
  held: { type: String, default: null },
  near: { type: Object, default: null },
});

const emit = defineEmits(['has-matches']);
const store = useEntityCardStore();
const chrome = usePanelChromeStore();
const cctvView = useCctvStore();
const layer = computed(() => {
  void store.layerRevision;
  return store.liveLayers().find((row) => row.id === 'cctv');
});
const layerName = computed(() => layer.value?.name ?? '');
const catalogLoading = computed(() => {
  void store.layerRevision;
  return Boolean(layer.value?.stats?.loading);
});
const catalogKey = computed(() => {
  void store.layerRevision;
  if (!layer.value) return null;
  const stats = layer.value.stats;
  return `${store.managerVersion}:${stats?.count ?? ''}:${stats?.lastUpdate ?? ''}:${stats?.recordsRevision ?? ''}:${catalogLoading.value}`;
});
const cctv = () => store.layerModule('cctv');
const center = computed(() => {
  const at = store.view?.center;
  return Number.isFinite(at?.lat) && Number.isFinite(at?.lon) ? { lat: at.lat, lon: at.lon } : null;
});
const contextOpen = computed(() => chrome.panels['global-context-panel']?.collapsed === false);
// The visible catalog's walk uses its IDs. Only a hidden walk needs a
// moving center for the geographic fallback.
const shownCenter = computed((previous) =>
  props.shown && contextOpen.value ? previous ?? center.value : null,
);
const walkCenter = computed(() => props.near ?? (props.shown ? shownCenter.value : center.value));

// Read the catalog in source order once per camera update. ContextListCard
// renders just the current page, and the globe pose never invalidates it.
const catalog = computed((previous) => {
  if (catalogKey.value === null) return { items: [], failed: false };
  const module = cctv();
  if (!props.shown)
    return previous?.module === module ? previous : { module, items: [], failed: false };
  if (catalogLoading.value && previous?.module === module && previous?.items.length)
    return previous;
  try {
    const source = module?.getInspectorContextPoints?.();
    const items = source ? [...source.points] : module?.getAnalystRecords?.() ?? [];
    return { module, items, failed: false };
  } catch {
    return { module, items: [], failed: true };
  }
});
const countryData = shallowRef({
  state: 'loading',
  countries: [],
  byCamera: new Map(),
  counts: new Map(),
});
const selectedCountry = ref('');
const sameCameraIds = (left, right) =>
  left?.size === right?.size && [...right].every((id) => left.has(id));
let observedCameraIds = null;
let classifiedCameraIds = null;
let activeCountryClassification = null;
watch(
  [catalogKey, () => props.shown],
  async ([key, shown]) => {
    if (key === null || !shown) {
      activeCountryClassification?.controller.abort();
      activeCountryClassification = null;
      observedCameraIds = null;
      classifiedCameraIds = null;
      countryData.value = {
        state: 'ready',
        countries: [],
        byCamera: new Map(),
        counts: new Map(),
      };
      return;
    }

    const items = catalog.value.items;
    const ids = new Set(items.map((camera) => String(camera.id)));
    if (sameCameraIds(ids, observedCameraIds)) return;
    observedCameraIds = ids;
    if (sameCameraIds(ids, classifiedCameraIds)) {
      activeCountryClassification?.controller.abort();
      activeCountryClassification = null;
      return;
    }
    if (sameCameraIds(ids, activeCountryClassification?.ids)) return;

    activeCountryClassification?.controller.abort();
    const controller = new AbortController();
    const classification = { ids, controller };
    activeCountryClassification = classification;
    if (classifiedCameraIds === null) {
      countryData.value = {
        state: 'loading',
        countries: [],
        byCamera: new Map(),
        counts: new Map(),
      };
    }
    try {
      const [countries, assignments] = await Promise.all([
        listAdminCountries(),
        countriesAtPoints(items, { signal: controller.signal }),
      ]);
      if (controller.signal.aborted || activeCountryClassification !== classification) return;
      const byCamera = new Map();
      const counts = new Map(countries.map(({ code }) => [code, 0]));
      items.forEach((camera, index) => {
        const code = assignments[index]?.code;
        if (!code) return;
        byCamera.set(String(camera.id), code);
        counts.set(code, (counts.get(code) ?? 0) + 1);
      });
      countryData.value = {
        state: 'ready',
        countries: countries.sort((a, b) =>
          new Intl.Collator(getLocale()).compare(
            countryName(a.code, getLocale()) || a.name,
            countryName(b.code, getLocale()) || b.name,
          ),
        ),
        byCamera,
        counts,
      };
      classifiedCameraIds = ids;
      activeCountryClassification = null;
    } catch (error) {
      if (
        controller.signal.aborted ||
        activeCountryClassification !== classification
      ) return;
      console.warn('[Live Camera] Could not classify camera countries:', error);
      activeCountryClassification = null;
      if (classifiedCameraIds === null) {
        countryData.value = {
          state: 'failed',
          countries: [],
          byCamera: new Map(),
          counts: new Map(),
        };
      }
    }
  },
  { immediate: true, flush: 'post' },
);
const catalogState = computed(() => {
  void store.layerRevision;
  if (catalog.value.items.length) return 'ready';
  const stats = layer.value?.stats;
  if (
    catalog.value.failed || stats?.sourceUnavailable || stats?.status === 'unavailable' ||
    stats?.error || stats?.managerRefreshError
  ) return 'failed';
  return stats?.loading ? 'loading' : 'ready';
});
const catalogTone = computed(() => ({ ready: 'nominal', failed: 'unavailable', loading: 'loading' })[catalogState.value]);
// In-view cameras lead the list, nearest the centre first. The rest of the
// catalog follows, ranked from the view edge. Globe keeps the source order.
const CLOSEST_CITY_SAMPLE = 3;
const localView = computed(() => {
  const where = store.settledView;
  return where?.center && store.scopeTier && !store.scopeTier.globe ? where : null;
});
const ranked = (cameras, distanceKm) =>
  cameras
    .map((camera) => ({ ...camera, distanceKm: distanceKm(camera) }))
    .sort((a, b) => a.distanceKm - b.distanceKm);
const fromCentre = (where) => {
  const from = inspectorScope(where).noGround ? (where.eye ?? where.center) : where.center;
  return (camera) => greatCircleKm(from, camera);
};
// The search ranks the catalog once per view, not once per keystroke.
const rankedCatalog = computed(() => {
  const where = localView.value;
  return where ? ranked(catalog.value.items, fromCentre(where)) : [];
});
const selectedCity = ref('');
watch(() => props.near, (near) => { if (near) selectedCity.value = ''; });
const cameraCity = (camera) => camera.city?.trim() ?? '';
const cameraCountry = (camera) => countryData.value.byCamera.get(String(camera.id)) ?? '';
watch(selectedCountry, () => { selectedCity.value = ''; });
const countryOptions = computed(() =>
  countryData.value.countries.map((country) => ({
    ...country,
    label: countryName(country.code, getLocale()) || country.name,
    count: countryData.value.counts.get(country.code) ?? 0,
  })),
);
const countrySelectOptions = computed(() => [
  {
    value: '',
    label: `${t('All countries')} · ${formatNumber(catalog.value.items.length)}`,
  },
  ...countryOptions.value.map(({ code, label, count }) => ({
    value: code,
    label: `${label} · ${formatNumber(count)}`,
  })),
]);
const countryLabels = computed(
  () => new Map(countryOptions.value.map(({ code, label }) => [code, label])),
);
const selectedCountryInfo = computed(() =>
  countryOptions.value.find(({ code }) => code === selectedCountry.value) ?? null,
);
const countryCount = computed(() =>
  countryData.value.counts.get(selectedCountry.value) ?? 0,
);
const cityChoices = (cameras) => new Set(
  cameras.map(cameraCity).filter((city) => city && city.toLowerCase() !== 'global'),
);
const matchesCountry = computed(() => (camera) =>
  !selectedCountry.value || cameraCountry(camera) === selectedCountry.value,
);
const matchesLocation = computed(() => (camera) =>
  matchesCountry.value(camera) &&
  (!selectedCity.value || cameraCity(camera) === selectedCity.value),
);
const searching = computed(() => Boolean(contextNeedle.value));
const scoped = computed(() => {
  const items = catalog.value.items;
  if (props.near && !searching.value) return {
    scope: 'near',
    items: ranked(items, (camera) => greatCircleKm(props.near, camera))
      .filter(({ distanceKm }) => distanceKm <= contextRadiusKm.value),
  };
  const where = localView.value;
  if (!where) return { scope: 'loaded', items };
  if (searching.value) return { scope: 'search', items: rankedCatalog.value };
  const scope = inspectorScope(where);
  const member = scope.noGround
    ? () => false
    : inViewTest(where.rect, where.center, {
        hemisphere: scope.hemisphere,
        clipViewport: true,
        heightM: where.heightM,
        eye: where.eye,
        corners: where.corners,
      });
  const centreDistance = fromCentre(where);
  const outsideDistance = scope.noGround || !where.rect
    ? centreDistance
    : inspectorGroundDistance(where, where.rect, scope.hemisphere);
  const inView = [];
  const outside = [];
  for (const camera of items) (member(camera) ? inView : outside).push(camera);
  const first = ranked(inView, centreDistance);
  const rest = ranked(outside, outsideDistance);
  return {
    scope: 'view',
    items: [...first, ...rest],
    cityItems: first.length ? first : rest.slice(0, CLOSEST_CITY_SAMPLE),
    inViewIds: new Set(first.map((camera) => String(camera.id))),
  };
});
const summaryFilter = computed(() => {
  const inView = scoped.value.inViewIds;
  return inView ? (camera) => inView.has(String(camera.id)) : null;
});
// The local count and its breakdown describe the in-view cameras. The
// pager includes the rest of the loaded catalog.
const scopeText = computed(() => {
  const { scope } = scoped.value;
  if (scope === 'loaded' || catalogState.value !== 'ready') return '';
  const loaded = t('{n} loaded', {
    context: 'Cameras list',
    n: formatNumber(scope === 'near' ? scoped.value.items.length : catalog.value.items.length),
  });
  if (scope === 'near') return [props.near.name, distanceText(contextRadiusKm.value), loaded].join(' · ');
  return scope === 'search' ? loaded : [inspectorScopeLabel(scope), loaded].join(' · ');
});
const catalogCities = computed(() => cityChoices(catalog.value.items));
watch(catalogCities, (choices) => {
  if (selectedCity.value && catalogState.value === 'ready' && !choices.has(selectedCity.value))
    selectedCity.value = '';
});
const searchedCameras = computed(() => {
  const needle = contextNeedle.value;
  const items = scoped.value.items.filter(matchesCountry.value);
  if (!needle) return items;
  const title = t('Cameras');
  const name = layerName.value.toLowerCase();
  return name.includes(needle) ? items : items.filter((camera) => {
    const country = countryLabels.value.get(cameraCountry(camera));
    return recordMatches(camera, needle, title, 'cctv') ||
      country?.toLowerCase().includes(needle);
  });
});
const cities = computed(() => {
  const source = selectedCountry.value
    ? scoped.value.items
    : scoped.value.cityItems ?? searchedCameras.value;
  const choices = cityChoices(source.filter(matchesCountry.value));
  if (selectedCity.value) choices.add(selectedCity.value);
  return [...choices].sort(new Intl.Collator(getLocale()).compare);
});
const listQuery = computed(() => JSON.stringify([
  contextNeedle.value,
  selectedCountry.value,
  selectedCity.value,
  Boolean(localView.value),
  props.near,
]));
const noMatches = () => t('Nothing matches “{text}”.', { text: contextSearchText.value.trim() });
const providerOf = (camera) => camera.provider || t('Other');
const order = shallowRef([]);
const list = shallowRef(null);
watch(
  () => {
    if (!layer.value || !props.shown || props.selected !== null) return null;
    const state = catalogState.value;
    const ids = order.value;
    const inView = scoped.value.inViewIds;
    return {
      state,
      scope: scoped.value.scope,
      ...(scoped.value.scope === 'near' && {
        near: { name: props.near.name, lat: props.near.lat, lon: props.near.lon, radiusKm: contextRadiusKm.value },
      }),
      loadedCount: catalog.value.items.length,
      count: inView ? ids.filter((id) => inView.has(id)).length : ids.length,
      items: (list.value?.visiblePageRows ?? []).slice(0, 5).map((camera) => {
        const id = String(camera.id);
        return { id, title: camera.name, distanceKm: camera.distanceKm, inView: inView?.has(id) };
      }),
    };
  },
  (list) => store.setInspectorList('cameras', list),
  { immediate: true, flush: 'sync' },
);
onBeforeUnmount(() => store.setInspectorList('cameras', null));
// Expanding the paged catalog does not widen the layer's camera walk.
const walkOrder = computed(() => {
  const ids = order.value;
  const inView = scoped.value.inViewIds;
  if (!inView) return ids;
  return inView.size ? ids.filter((id) => inView.has(id)) : ids.slice(0, CLOSEST_CITY_SAMPLE);
});
watch(
  () => Boolean(layer.value && props.shown && contextNeedle.value && order.value.length),
  (matches) => emit('has-matches', matches),
  { immediate: true },
);

// The layer walks the local scope while Context is open; with Context closed its
// centre is not kept up to date, so they walk the cameras nearest the view.
// The list's own order counts only while it shows. A new search, the list
// showing or hiding, Context opening or closing, or a manual camera move
// starts a new walk; a fly-to does not.
const HIDDEN = Symbol('hidden list');
let walkedFor;
let walkedInput;
watch(
  [
    catalogKey,
    walkCenter,
    contextRadiusKm,
    contextOpen,
    walkOrder,
    () => props.shown,
    listQuery,
    () => store.view?.manualInputCount ?? 0,
  ],
  ([key, at, radiusKm, open, ids, shown, query, input]) => {
    const listed = key !== null && open && at;
    const listedFor = listed ? (shown ? query : HIDDEN) : null;
    const restart = walkedFor !== undefined && (listedFor !== walkedFor || input !== walkedInput);
    walkedFor = listedFor;
    walkedInput = input;
    try {
      cctv()?.setNearbyArea?.(listed ? { ...at, radiusKm, order: shown ? ids : null, restart } : restart ? { restart } : null);
    } catch {
      // The walk then goes by the view.
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  activeCountryClassification?.controller.abort();
  try {
    cctv()?.setNearbyArea?.(walkedFor != null ? { restart: true } : null);
  } catch {
    // Nothing to let go of.
  }
});

const detail = (camera) => [camera.city, camera.provider].filter(Boolean).join(' · ');
// The open camera's dot: live while its video plays, replay while that video
// is the past (the host plays recorded footage), else paused.
const openId = computed(() => cctvView.view?.activeCameraId ?? null);
const playing = computed(() => cctvView.liveState === 'playing');
const replaying = computed(() => playing.value && Boolean(cctvView.view?.showingPast));
const liveText = computed(() =>
  replaying.value ? t('Replay', { context: 'camera feed' }) : playing.value ? t('Live') : t('Paused'),
);
const dotClass = computed(() =>
  replaying.value ? 'view-context__dot--replay' : playing.value ? 'view-context__dot--nominal' : 'view-context__dot--stale',
);

function openCamera(camera) {
  // Another camera picked while one's card is open steps on from that card.
  store.open({ layerId: 'cctv', id: String(camera.id), label: camera.name, lat: camera.lat, lon: camera.lon }, { fromCard: props.selected !== null });
}
</script>

<template>
  <ContextListCard
    v-if="layer"
    ref="list"
    id="cctv"
    :class="{ 'camera-list--detail': selected !== null }"
    detail-close
    collapsible
    :force-open="searching || Boolean(near)"
    allow-unlisted
    :selected="selected"
    :held-key="held"
    @back="store.clear({ dismiss: true })"
    :title="t('Cameras')"
    icon="videocam"
    :items="searchedCameras"
    :item-key="(camera) => String(camera.id)"
    :query="listQuery"
    :page-size="5"
    :filter="matchesLocation"
    :group-by="providerOf"
    :summary-filter="summaryFilter"
    :return-revision="store.view?.manualInputCount ?? 0"
    :scope-text="scopeText"
    :state="catalogState"
    :tone="catalogTone"
    :tone-text="catalogTone === 'nominal' ? '' : inspectorFeedLabel(catalogTone)"
    @order="order = $event"
    @select="openCamera"
  >
    <template #filter>
      <label class="camera-list__country-filter">
        <span>{{ t('Country') }}</span>
        <UiSelect
          id="cctv-country-filter"
          v-model="selectedCountry"
          class="gev-field"
          :options="countrySelectOptions"
          :disabled="countryData.state !== 'ready'"
          :aria-label="t('Filter cameras by country')"
          :title="t('Counts reflect camera locations in connected sources only.')"
        />
      </label>
      <p v-if="countryData.state === 'failed'" class="camera-list__country-error" role="status">
        {{ t('Country filter is unavailable.') }}
      </p>
      <p
        v-else-if="countryData.state === 'loading'"
        class="camera-list__country-note"
        role="status"
      >
        {{ t('Loading country locations…') }}
      </p>
      <p class="camera-list__country-note">
        {{
          t(
            'Country is inferred from catalog coordinates; locations may be incomplete or mislocated.',
          )
        }}
      </p>
      <CityFilterChips v-model="selectedCity" :cities="cities" />
    </template>
    <!-- The enlarged frame lives over the map, including while another phone sheet is open. -->
    <template #detail="{ close }"><EntityCard v-if="shown || (contextOpen && cctvView.previewPopups.includes(selected ?? held))" embedded :embedded-close="close" /></template>
    <template #row="{ item: camera }">
      <i v-if="String(camera.id) === openId" class="view-context__dot" :class="dotClass" role="img" :aria-label="liveText" :title="liveText"></i>
      <span class="camera-list__text">
        <span class="nearby-lists__name" :title="camera.name">{{ camera.name || camera.id }}</span>
        <span v-if="detail(camera)" class="camera-list__detail" :title="detail(camera)">{{ detail(camera) }}</span>
      </span>
      <span v-if="Number.isFinite(camera.distanceKm)" class="nearby-lists__meta">{{ distanceText(camera.distanceKm) }}</span>
    </template>
    <template #empty>
      <span v-if="selectedCountry && countryData.state === 'ready' && countryCount === 0">
        {{ t('No cameras located in {country} in connected sources.', { country: selectedCountryInfo?.label || selectedCountry }) }}
      </span>
      <span v-else-if="selectedCountry && countryData.state === 'ready'">
        {{ t('No cameras in this view for {country}.', { country: selectedCountryInfo?.label || selectedCountry }) }}
      </span>
      <span v-else>{{ tn(0, '{n} results', '{n} results', { n: formatNumber(0) }) }}</span>
    </template>
    <template #no-matches>{{ contextNeedle ? noMatches() : inspectorScopeLabel('none') }}</template>
  </ContextListCard>
</template>

<style scoped>
.camera-list--detail.nearby-lists {
  margin-top: 0;
  border: 0;
  padding: 0;
  background: transparent;
}

.camera-list--detail :deep(.context-list-card__head > :is(.view-context__dot, .entity-mark)) {
  display: none;
}

/* Keep the section named for assistive technology. The selected card has
   its own visible heading. Only the head's own name: the Near blocks below
   use the same class and keep theirs. */
.camera-list--detail :deep(.context-list-card__head > .view-context__block-name) {
  position: absolute;
  inline-size: 1px;
  block-size: 1px;
  clip-path: inset(50%);
}

.camera-list__country-filter {
  display: grid;
  gap: 0.25rem;
  min-inline-size: 0;
  margin: 0.35rem 0.5rem;
  color: rgba(225, 236, 242, 0.8);
  font-size: 0.68rem;
}

.camera-list__country-filter select {
  inline-size: 100%;
}

.camera-list__country-note {
  margin: 0.25rem 0.5rem;
  color: rgba(225, 236, 242, 0.62);
  font-size: 0.65rem;
}

.camera-list__country-error {
  margin: 0.35rem 0.5rem;
  color: var(--warning, #ffd27a);
  font-size: 0.72rem;
}
</style>
