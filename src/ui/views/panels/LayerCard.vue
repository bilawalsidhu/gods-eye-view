<script setup>
import { computed, nextTick, onBeforeUnmount, onBeforeUpdate, onUpdated, ref, shallowRef, useId, watch } from 'vue';
import { formatNumber, t } from '../../../i18n/index.js';
import { listCardMemory } from '../../kit/ContextListCard.vue';
import { LIST_PAGE_SIZE } from '../../contextNearby.js';
import { clearCardShown, setCardShown } from '../../cardsShown.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import EntityMark from './EntityMark.vue';
import ContextBreakdownBar from './ContextBreakdownBar.vue';
import NearbyLists from './NearbyLists.vue';

// One layer's card in Context, at every zoom and under a selected item: its
// head (feed dot, mark, name, count), one line saying what the count covers,
// the breakdown bar, then its items nearest first, five at a time. The items
// in range come first; a divider ("Beyond the view", "Beyond 250 km") leads
// into the nearest ones past it, so paging never ends on an empty range. A
// collapsed card shows its head and bar; its head opens the rows. The card
// keeps its page and whether it is open for the session, by `memoryId`.
const rowsId = useId();
const props = defineProps({
  memoryId: { type: String, required: true },
  layerId: { type: String, required: true },
  name: { type: String, required: true },
  icon: { type: String, default: '' },
  tone: { type: String, default: 'nominal' },
  toneText: { type: String, default: '' },
  /** The head's figure: a count, or the feed's state in its place. */
  headline: { type: String, default: '' },
  /** The headline is the feed's state, not a count. */
  stateWord: Boolean,
  /** What the count covers ("In view", "Within 250 km of …"). */
  scope: { type: String, default: '' },
  bar: { type: Object, default: null },
  /** Items in range, nearest first (a `NearbyLists` group's rows). */
  rows: { type: Array, default: () => [] },
  /** In range but not listed (the list keeps the nearest). */
  more: { type: Number, default: 0 },
  /** Aircraft or satellites above 10° of elevation, listed under their own divider. */
  overheadRows: { type: Array, default: () => [] },
  /** That divider's text ("Overhead within 250 km · 3"). */
  overheadLabel: { type: String, default: '' },
  /** The nearest items past the range. */
  beyond: { type: Array, default: () => [] },
  divider: { type: String, default: '' },
  /** Said under the last row: why the list ends there. */
  end: { type: String, default: '' },
  /** Names the rows ("Nearest to the view centre"). */
  rowsLabel: { type: String, default: '' },
  collapsed: Boolean,
  /** Rows shown whatever the card's folded state (a search's matches). */
  expanded: Boolean,
  approximate: Boolean,
  /** Mark the first row Nearest (not at globe, where the label says it). */
  nearestBadge: { type: Boolean, default: true },
  selectItem: { type: Function, default: null },
  /** What the list is measured from (the view, the item and radius): a new one starts at page one. */
  pageKey: { type: String, default: '' },
  /** The panel around the card keeps row focus (Inspect); else `focus-lost`. */
  externalFocus: { type: Boolean, default: true },
});
const emit = defineEmits(['focus-lost']);
const memory = listCardMemory(props.memoryId);
// Folded or not follows `collapsed` (how many layers are on) until the
// card's own toggle is used.
const open = computed(() => props.expanded || (memory.open ?? !props.collapsed));
function toggle() {
  memory.open = !open.value;
}

// Every item, the divider's place among them, and the page shown.
const entries = computed(() => [...props.rows, ...props.overheadRows, ...props.beyond]);
// The layer's filtered-out rows continue after its ordinary rows on the same pager.
const afterCount = ref(0);
const afterShown = shallowRef([]);
const countAfter = (n, rows = []) => { afterCount.value = n; afterShown.value = rows; };
const total = computed(() => entries.value.length + afterCount.value);
const pages = computed(() => Math.max(1, Math.ceil(total.value / LIST_PAGE_SIZE)));
const page = computed(() => Math.min(memory.page, pages.value - 1));
const first = computed(() => page.value * LIST_PAGE_SIZE);
const shown = computed(() => entries.value.slice(first.value, first.value + LIST_PAGE_SIZE));
const afterFrom = computed(() => Math.max(0, first.value - entries.value.length));
const afterTo = computed(() => Math.max(0, first.value + LIST_PAGE_SIZE - entries.value.length));
const rowsEnd = computed(() => first.value + shown.value.length >= entries.value.length);
const split = computed(() => Math.max(0, props.rows.length - first.value));
const above = computed(() => shown.value.slice(0, split.value));
const endOverhead = computed(() => Math.max(split.value, props.rows.length + props.overheadRows.length - first.value));
const overhead = computed(() => shown.value.slice(split.value, endOverhead.value));
const below = computed(() => shown.value.slice(endOverhead.value));
// Keep the outside scope visible when paging past the range boundary.
const dividerShown = computed(() => Boolean(props.divider) && below.value.length > 0);
const lastPage = computed(() => page.value === pages.value - 1);
const rangeText = computed(() =>
  t('{from}–{to} of {total}', {
    from: formatNumber(total.value ? first.value + 1 : 0),
    to: formatNumber(Math.min(total.value, first.value + LIST_PAGE_SIZE)),
    total: formatNumber(total.value),
  }),
);
watch(
  () => props.pageKey,
  (next) => {
    if (next !== memory.pageKey) memory.page = 0;
    memory.pageKey = next;
  },
  { immediate: true },
);
// What the card shows, for the assistant's export: its rows split as its
// dividers split them, and the filtered-out rows on the page.
const owner = {};
watch(
  [open, page, pages, above, overhead, below, afterShown, total],
  ([isOpen, at, of, inRange, overheadRows, beyondRows, filtered, all]) =>
    setCardShown(props.memoryId, owner, {
      folded: !isOpen && all > 0,
      page: at,
      pages: of,
      rows: inRange,
      overhead: overheadRows,
      beyond: beyondRows,
      filteredOut: isOpen ? filtered : [],
    }),
  { immediate: true },
);
onBeforeUnmount(() => clearCardShown(props.memoryId, owner));
function turn(step) {
  const next = page.value + step;
  if (next < 0 || next >= pages.value) return;
  memory.page = next;
}
const group = (items, offset, nearestBadge) => ({ layerId: props.layerId, layerName: props.name, icon: props.icon, count: items.length, items, firstIndex: offset, noBadge: !nearestBadge });

// NearbyLists owns row focus. Keep the card's pager and disclosure focus
// local when a refresh removes one of those controls.
const root = ref(null);
const ownedControl = () => {
  const active = root.value?.ownerDocument.activeElement;
  return root.value?.contains(active) && active.matches('.layer-card__toggle, .context-list-card__page-button') ? active : null;
};
let heldControl = null;
onBeforeUpdate(() => {
  heldControl = ownedControl();
});
onUpdated(() => {
  const card = root.value;
  const document = card?.ownerDocument;
  if (heldControl && !heldControl.isConnected && document?.activeElement === document.body)
    (card.querySelector('.layer-card__toggle') ?? card).focus();
});
onBeforeUnmount(() => {
  if (!props.externalFocus && ownedControl()) void nextTick(() => emit('focus-lost'));
});
</script>

<template>
  <div ref="root" class="view-context__block layer-card" :class="{ 'layer-card--empty': !entries.length }" :data-layer="layerId" :data-list-memory="memoryId" tabindex="-1">
    <div class="view-context__block-head">
      <i class="view-context__dot" :class="`view-context__dot--${tone}`" role="img" :aria-label="toneText" :title="toneText"></i>
      <EntityMark :layer="layerId" :icon="icon" />
      <span class="view-context__block-name">{{ name }}</span>
      <strong :class="{ 'view-context__tile-status': stateWord }">{{ headline }}</strong>
      <UiButton v-if="(entries.length || afterCount) && !expanded" class="layer-card__toggle" :aria-expanded="String(open)" :aria-controls="open && shown.length ? rowsId : undefined" :label="open ? t('Hide {layer} rows', { layer: name }) : t('Show {layer} rows', { layer: name })" @click="toggle">
        <UiIcon name="chevron_right" :size="null" />
      </UiButton>
    </div>
    <p v-if="scope" class="view-context__tile-age layer-card__scope">{{ scope }}</p>
    <slot name="summary">
      <ContextBreakdownBar v-if="bar" :parts="bar.parts" />
    </slot>
    <slot />
    <div v-if="open && shown.length" :id="rowsId" class="layer-card__rows view-context__block-rows">
      <p v-if="rowsLabel && above.length" class="view-context__tile-age layer-card__rows-label">{{ rowsLabel }}</p>
      <NearbyLists v-if="above.length" :lists="[group(above, first, nearestBadge)]" :title="rowsLabel || name" rows-only :approximate="approximate" :select-item="selectItem" :external-focus="externalFocus" @focus-lost="emit('focus-lost')" />
      <p v-if="overhead.length" class="layer-card__divider" role="separator">{{ overheadLabel }}</p>
      <NearbyLists v-if="overhead.length" :lists="[group(overhead, first + above.length, false)]" :title="overheadLabel" rows-only :approximate="approximate" :select-item="selectItem" :external-focus="externalFocus" @focus-lost="emit('focus-lost')" />
      <p v-if="dividerShown" class="layer-card__divider" role="separator">{{ divider }}</p>
      <NearbyLists v-if="below.length" :lists="[group(below, first + above.length + overhead.length, false)]" :title="divider || name" rows-only :approximate="approximate" :select-item="selectItem" :external-focus="externalFocus" @focus-lost="emit('focus-lost')" />
      <p v-if="rowsEnd && more > 0" class="view-context__tile-age layer-card__end">{{ t('{n} more in range, farther out', { n: formatNumber(more) }) }}</p>
      <p v-if="rowsEnd && end" class="view-context__tile-age layer-card__end">{{ end }}</p>
    </div>
    <!-- Rows left out by the layer's filter continue on the same pager. -->
    <slot name="after" :from="open ? afterFrom : 0" :to="open ? afterTo : 0" :count-rows="countAfter" />
    <nav v-if="open && pages > 1" class="context-list-card__pager context-list-card__pager--paged" :aria-label="t('Pages')">
      <UiButton class="context-list-card__page-button" data-list-previous :label="t('Previous')" :aria-disabled="String(page === 0)" @click="turn(-1)"><UiIcon name="chevron_left" :size="null" /></UiButton>
      <span class="context-list-card__range" data-list-range>{{ rangeText }}</span>
      <UiButton class="context-list-card__page-button" data-list-next :label="t('Next')" :aria-disabled="String(lastPage)" @click="turn(1)"><UiIcon name="chevron_right" :size="null" /></UiButton>
    </nav>
  </div>
</template>
