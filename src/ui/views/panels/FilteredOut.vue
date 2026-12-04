<script setup>
import { computed, onBeforeUnmount, onBeforeUpdate, onUpdated, ref, watch } from 'vue';
import { cardFilter } from '../../entityCardFacts.js';
import { frpNumber } from '../../contextTime.js';
import { t } from '../../../i18n/index.js';
import { focusInCard, focusedRow, replacementRow } from '../../cardFocus.js';
import { distanceText } from '../../distanceText.js';
import UiButton from '../../kit/UiButton.vue';
import { useEntityCardStore } from '../../stores/entityCard.js';
import EntityMark from './EntityMark.vue';
import { placeIdentity } from '../../placeCard.js';

// What the layer's own filter leaves out, nearest first, past the rows it
// shows: a divider naming the filter, then those items with their value, paged
// with the card's own rows. A row opens that item, drawn on the map past the filter.
const props = defineProps({
  layerId: { type: String, required: true },
  lat: { type: Number, default: null },
  lon: { type: Number, default: null },
  /** This page's share of the rows, as set by the card's pager. */
  from: { type: Number, default: 0 },
  to: { type: Number, default: 5 },
  /** Told how many rows the filter leaves out (to page them) and this page's share of them (for the export). */
  countRows: { type: Function, default: null },
  fromCard: Boolean,
});
const emit = defineEmits(['keyboardSelection']);
const store = useEntityCardStore();
const LIMIT = 100;

const filterText = computed(() => {
  void store.layerRevision;
  const { slider, active, segmented, thresholdActive } = cardFilter(
    store.layerModule(props.layerId)?.getRowControls?.(),
  );
  return [
    thresholdActive ? slider.valueText : null,
    active && segmented ? `${segmented.label} ${active.label}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
});
const wanted = computed(() => props.to > props.from);
// Something to read: a filter set and a place to measure from.
const ready = computed(() => Boolean(filterText.value) && Number.isFinite(props.lat) && Number.isFinite(props.lon));
function nearestRows() {
  void store.layerRevision;
  return ready.value
    ? store.layerModule(props.layerId)?.getFilteredOutNearest?.(props.lat, props.lon, LIMIT).rows ?? []
    : [];
}
const rows = computed(() => wanted.value ? nearestRows() : []);
const count = computed(() => {
  if (wanted.value) return rows.value.length;
  if (!ready.value) return 0;
  void store.layerRevision;
  return Math.min(LIMIT, store.layerModule(props.layerId)?.getFilteredOutCount?.() ?? 0);
});
const rowKey = (row) => `filtered:${row.key ?? row.id}`;
const shown = computed(() => rows.value.slice(props.from, props.to));
watch([count, shown], ([n, rows]) => props.countRows?.(n, rows), { immediate: true });
onBeforeUnmount(() => props.countRows?.(0, []));
// The layer keeps the picked item drawn past its filter, so it opens as any
// row does (its own card and marker); without that, the spot opens.
function open(row, event) {
  const keyboard = event.detail === 0 && event.currentTarget === globalThis.document?.activeElement;
  const module = store.layerModule(props.layerId);
  const identity = row.key && module?.revealFire?.(row.key)
    ? { layerId: props.layerId, id: row.key }
    : placeIdentity({ name: row.id, lat: row.lat, lon: row.lon, from: 'spot' });
  // Back on that card returns focus to this row (CardBack).
  const options = props.fromCard ? { fromCard: true, viaKey: rowKey(row) } : { fromCard: false };
  if (!store.open(identity, options) || !keyboard) return;
  if (props.fromCard) void focusInCard([], store);
  else emit('keyboardSelection', rowKey(row));
}
// A refresh that drops the focused row hands focus on, as NearbyLists does:
// to the same row, else the row now in its place, else the layer's card.
const root = ref(null);
let held = null;
onBeforeUpdate(() => {
  const row = focusedRow(root.value, globalThis.document?.activeElement);
  held = row && { row, card: root.value.closest('.layer-card') };
});
onUpdated(() => {
  const was = held;
  held = null;
  const doc = globalThis.document;
  if (!was || (doc.activeElement && doc.activeElement !== doc.body)) return;
  const next =
    (root.value && replacementRow(root.value, was.row, 'button[data-via-key]')) ||
    (was.card?.isConnected && (was.card.querySelector('.layer-card__toggle') ?? was.card));
  next?.focus?.();
});
const mw = (frp) => (frp === null ? '' : t('{n} MW', { n: frpNumber(frp) }));
</script>

<template>
  <section v-if="shown.length" ref="root" class="filtered-out" :data-filtered-out="layerId">
    <p class="layer-card__divider" role="separator">{{ t('Outside the filter') }} · {{ filterText }}</p>
    <ul class="filtered-out__rows">
      <li v-for="(row, index) in shown" :key="row.key ?? row.id">
        <UiButton class="filtered-out__row" :data-filtered-row="row.id" :data-row-key="rowKey(row)" :data-row-layer="layerId" :data-row-index="from + index" @click="open(row, $event)">
          <EntityMark class="nearby-lists__mark" :layer="layerId" icon="local_fire_department" :size="16" />
          <span class="nearby-lists__name">{{ row.id }}</span>
          <span class="filtered-out__value">{{ mw(row.frp) }}</span>
          <span class="nearby-lists__meta">{{ distanceText(row.distanceKm) }}</span>
        </UiButton>
      </li>
    </ul>
  </section>
</template>
