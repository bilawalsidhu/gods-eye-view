<script setup>
// What's inside now, on an area's page: for each layer that is on, how many
// of its items lie inside the outline, most first, each with a bar against
// the largest count; then each layer still loading or unavailable, which has
// no count yet. A row that holds only some of its items reads "23+", as do its
// bars. Read again as the layers change, and every few seconds while
// the page shows, since a moving feed can update without telling. A counted
// row opens in place, as the application's `areaLayerDetail` says (areaHost.js).
import { computed, onBeforeUnmount, reactive, ref } from 'vue';
import { formatNumber, t, tn } from '../../../i18n/index.js';
import { useAreasStore } from '../../stores/areas.js';
import { sayWords, useEntityCardStore } from '../../stores/entityCard.js';
import { usePinnedStore } from '../../stores/pinned.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiSegmented from '../../kit/UiSegmented.vue';

const REFRESH_MS = 5000;
const PAGE = 5;
const props = defineProps({
  geometry: { type: Object, required: true },
  /** The page's area, `{ id, source, title }`, handed to an application's component. */
  area: { type: Object, default: null },
});
const cards = useEntityCardStore();
const areas = useAreasStore();
const pinned = usePinnedStore();
const tick = ref(0);
const timer = setInterval(() => {
  if (globalThis.document?.visibilityState !== 'hidden') tick.value += 1;
}, REFRESH_MS);
onBeforeUnmount(() => clearInterval(timer));
const counts = computed(() => {
  void tick.value;
  return cards.countInside(props.geometry);
});
const waiting = computed(() => counts.value.waiting ?? []);
/** "23", or "23+" in a row whose layer has only some of the items inside. */
const countText = (row, count = row.count) => `${formatNumber(count)}${row.partial ? '+' : ''}`;
const most = computed(() => Math.max(1, ...counts.value.rows.map((row) => row.count)));

// The opened row, the way and bar picked in each layer, and how many of the
// picked bar's items show.
const opened = ref(null);
const picks = reactive({});
const shown = ref(PAGE);
// What the application gives for the opened layer: splits, rows or its own
// component; null for Core's plain list.
const given = computed(() => {
  if (!opened.value) return null;
  try {
    return areas.layerDetail?.(opened.value) ?? null;
  } catch (error) {
    console.warn("What's inside now: the application's layer detail failed", error);
    return null;
  }
});
const detail = computed(() => {
  if (!opened.value) return null;
  const found = counts.value.inside?.get(opened.value) ?? null;
  return cards.detailInside(opened.value, props.geometry, picks[opened.value] ?? {}, given.value, found);
});
const bucketMost = computed(() => Math.max(1, ...(detail.value?.buckets ?? []).map((bucket) => bucket.count)));
const pickedBucket = computed(() => detail.value?.buckets.find((bucket) => bucket.key === detail.value.bucket) ?? null);
const fieldOptions = computed(() => (detail.value?.fields ?? []).map((field) => ({
  value: field.key,
  label: field.title,
  attrs: { 'data-area-inside-field': field.key },
})));

// The application's button at the head of the listed items.
const action = computed(() => (typeof given.value?.action?.run === 'function' ? given.value.action : null));
function runAction(row) {
  const { fields, field, items } = detail.value;
  try {
    action.value.run({
      layerId: row.layerId,
      layerName: row.name,
      area: props.area,
      geometry: props.geometry,
      field: fields.find((entry) => entry.key === field) ?? null,
      bucket: pickedBucket.value,
      items,
    });
  } catch (error) {
    console.warn("What's inside now: the application's action failed", error);
  }
}

function toggle(layerId) {
  opened.value = opened.value === layerId ? null : layerId;
  shown.value = PAGE;
}
function pickField(field) {
  if (field === detail.value?.field) return;
  picks[opened.value] = { field, bucket: null };
  shown.value = PAGE;
}
function pickBucket(key) {
  const pick = picks[opened.value] ?? {};
  picks[opened.value] = { field: detail.value.field, bucket: pick.bucket === key ? null : key };
  shown.value = PAGE;
}
function openItem(item) {
  if (cards.openInside(item.identity, item.record, item.pin)) pinned.show('inspect');
}
</script>

<template>
  <section class="area-inside" data-area-inside :aria-label="t('What\'s inside now')">
    <div class="area-inside__head">
      <h4 class="drawn-shape-workflows__head" data-area-inside-head>{{ t("What's inside now") }}</h4>
      <span v-if="counts.on" class="drawn-shape-workflows__head" data-area-inside-on>{{ tn(counts.on, '{count} layer on', '{count} layers on', { count: formatNumber(counts.on) }) }}</span>
    </div>
    <ul v-if="counts.rows.length || waiting.length" class="area-inside__rows">
      <li v-for="row in counts.rows" :key="row.layerId" class="area-inside__item" :data-area-inside-layer="row.layerId">
        <UiButton class="area-inside__row area-inside__toggle" :aria-expanded="opened === row.layerId ? 'true' : 'false'" data-area-inside-open @click="toggle(row.layerId)">
          <UiIcon class="area-inside__chevron" name="chevron_right" :size="null" />
          <span class="area-inside__name">{{ row.name }}</span>
          <span class="area-inside__bar" aria-hidden="true"><span class="area-inside__fill" :style="{ width: `${(row.count / most) * 100}%` }"></span></span>
          <span class="area-inside__count">{{ countText(row) }}</span>
        </UiButton>
        <div v-if="opened === row.layerId && detail" class="area-inside__detail" data-area-inside-detail>
          <component :is="given.component" v-if="given?.component" :records="detail.records" :geometry="geometry" :area="area" :layer-id="row.layerId" />
          <template v-else>
          <UiSegmented v-if="detail.fields.length > 1" class="area-inside__fields" :model-value="detail.field" :options="fieldOptions" :label="t('Group by')" @update:model-value="pickField" />
          <ul v-if="detail.buckets.length" class="area-inside__buckets">
            <li v-for="bucket in detail.buckets" :key="bucket.key">
              <UiButton class="area-inside__row area-inside__bucket" :pressed="bucket.key === detail.bucket" pressed-class="is-picked" :data-area-inside-bucket="bucket.key" @click="pickBucket(bucket.key)">
                <span class="area-inside__name">{{ bucket.label }}</span>
                <span class="area-inside__bar" aria-hidden="true"><span class="area-inside__fill" :style="{ width: `${(bucket.count / bucketMost) * 100}%` }"></span></span>
                <span class="area-inside__count">{{ countText(row, bucket.count) }}</span>
              </UiButton>
            </li>
          </ul>
          <template v-if="detail.items.length">
            <div v-if="pickedBucket || action" class="area-inside__list-top">
              <p v-if="pickedBucket" class="drawn-shape-workflows__head area-inside__list-head" data-area-inside-list-head>{{ pickedBucket.label }} · {{ countText(row, pickedBucket.count) }}</p>
              <UiButton v-if="action" class="area-inside__action" data-area-inside-action @click="runAction(row)"><UiIcon v-if="action.icon" :name="action.icon" :size="null" />{{ action.label }}</UiButton>
            </div>
            <ul class="area-inside__items">
              <li v-for="item in detail.items.slice(0, shown)" :key="item.key">
                <UiButton class="area-inside__thing" :data-area-inside-item="item.key" @click="openItem(item)">
                  <span class="area-inside__thing-title"><span v-if="item.dot" class="area-inside__dot" :style="{ backgroundColor: item.dot }" aria-hidden="true"></span>{{ sayWords(item.titleWords, item.title) }}</span>
                  <span class="area-inside__thing-detail">{{ item.detail }}</span>
                  <span class="area-inside__thing-value">{{ item.value }}<span v-if="item.trend" class="area-inside__trend" :aria-label="item.trendLabel || undefined" :title="item.trendLabel || undefined">{{ item.trend === 'up' ? '↑' : '↓' }}</span></span>
                </UiButton>
              </li>
            </ul>
            <UiButton v-if="detail.items.length > shown" class="area-inside__more" data-area-inside-more @click="shown += PAGE">{{ t('Show {count} more', { count: formatNumber(Math.min(PAGE, detail.items.length - shown)) }) }}</UiButton>
          </template>
          </template>
        </div>
      </li>
      <li v-for="row in waiting" :key="row.layerId" class="area-inside__row area-inside__waiting" :data-area-inside-layer="row.layerId" :data-area-inside-state="row.state">
        <span aria-hidden="true"></span>
        <span class="area-inside__name">{{ row.name }}</span>
        <span aria-hidden="true"></span>
        <span class="area-inside__count">{{ row.state === 'loading' ? t('Loading') : t('Unavailable') }}</span>
      </li>
    </ul>
    <p v-else class="area-page__note" data-area-inside-note>{{ counts.on ? t('Nothing from the layers on is inside') : t('Turn on a layer to count what is inside') }}</p>
  </section>
</template>
