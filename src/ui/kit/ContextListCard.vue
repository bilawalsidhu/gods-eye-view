<script>
import { reactive } from 'vue';

// The card's per-card memory for the session and the split of its items
// into groups for the bar under its heading.

import { LIST_PAGE_SIZE } from '../contextNearby.js';

/** How many groups the bar names before "Other". */
export const GROUPS_NAMED = 3;

// Each card's page, by its id, for the session (never saved):
// a card that leaves the page and comes back is where it was.
const memory = reactive({});

/**
 * A card's memory, made on first use.
 * @param {string} id
 * @param {number} size The page size.
 * @returns {{page: number, size: number}}
 */
export function listCardMemory(id, size = LIST_PAGE_SIZE) {
  if (!memory[id]) memory[id] = { page: 0, size };
  return memory[id];
}

/** For tests: forget every card's page. */
export function resetListCardMemory() {
  for (const id of Object.keys(memory)) delete memory[id];
}

/**
 * Items split into groups by `groupBy`, the largest first: the first `named`
 * groups, then the rest together as one `other` part. Groups of the same
 * size keep the order their first item has.
 * @template T
 * @param {T[]} items
 * @param {(item: T) => string} groupBy
 * @param {number} [named]
 * @returns {{label: string, count: number, share: number, other: boolean}[]}
 */
export function groupSplit(items, groupBy, named = GROUPS_NAMED) {
  const list = items || [];
  const counts = new Map();
  for (const item of list) {
    const label = groupBy(item);
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const part = (label, count, other) => ({
    label,
    count,
    share: count / list.length,
    other,
  });
  const ranked = [...counts].sort((a, b) => b[1] - a[1]);
  const parts = ranked
    .slice(0, named)
    .map(([label, count]) => part(label, count, false));
  const rest = ranked.slice(named).reduce((sum, [, count]) => sum + count, 0);
  if (rest) parts.push(part('', rest, true));
  return parts;
}
</script>

<script setup>
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onBeforeUpdate,
  onMounted,
  onUpdated,
  ref,
  shallowRef,
  watch,
} from 'vue';
import { formatNumber, t } from '../../i18n/index.js';
import UiButton from './UiButton.vue';
import UiCloseButton from './UiCloseButton.vue';
import UiIcon from './UiIcon.vue';

// A list card in Context: a layer block's head (feed dot, icon, title and
// how many), an optional bar of what those are made of (the largest groups
// named, the rest as Other), then the items five at a time, with caret
// arrows either side of the current range. A row emits `select`;
// with `selected` set, the item's detail (the `detail` slot) shows in the
// list's place with a return control that emits `back`; Escape does the same.
// Focus follows: onto Back, then back onto the item's row. The card keeps
// its page for the session by `id`, and reports the order it
// lists in (`order`), for a caller that walks it. It knows nothing of what
// it lists: the caller's `sort`, `filter`, `groupBy`, `filter` slot (its
// controls, above the list), `row` and `footer` slots do.
const props = defineProps({
  /** Names the card's memory for the session, and its heading's id. */
  id: { type: String, required: true },
  title: { type: String, required: true },
  /** A Material Symbols name. */
  icon: { type: String, default: '' },
  /** The feed dot: `nominal`, `loading`, `stale`, `attention`, …, with its words. */
  tone: { type: String, default: 'nominal' },
  toneText: { type: String, default: '' },
  items: { type: Array, default: () => [] },
  pageWindow: { type: Object, default: null },
  pageSize: { type: Number, default: LIST_PAGE_SIZE },
  /** An item's key, unique in `items`. */
  itemKey: { type: Function, default: (item) => item.id },
  /** The items in list order; their own order when not given. */
  sort: { type: Function, default: null },
  /** Which items show (a search); every one when not given. */
  filter: { type: Function, default: null },
  /** What the filter matches; a change starts the list at page one. */
  query: { type: String, default: '' },
  /** An item's group for the bar; no bar when not given. */
  groupBy: { type: Function, default: null },
  /** How many groups the bar names before Other. */
  groupsNamed: { type: Number, default: GROUPS_NAMED },
  /** No block around the card, and its head a plain section label: no feed
   * dot or icon, the count at its end. */
  plain: Boolean,
  /** Which listed items belong to the headline count and breakdown. */
  summaryFilter: { type: Function, default: null },
  /** Let this roster fold away its filters, rows and pager. */
  collapsible: Boolean,
  /** The caller draws Previous and Next in its filter slot, from the slot's
   * `pager` and `turn`; none under the rows. */
  pagerInFilter: Boolean,
  /** The head for screen readers only: a card that is a tab's whole content,
   * whose tab already names it. */
  hideHead: Boolean,
  /** Keep matching rows open during search. */
  forceOpen: Boolean,
  /** The key of the item whose detail shows, or null for the list. */
  selected: { type: [String, Number], default: null },
  /** An item whose detail stays mounted, hidden, while the list shows (a camera's enlarged view outlives Inspect's overview). */
  heldKey: { type: [String, Number], default: null },
  /** `ready`, or `loading`, `empty` or `failed` with nothing to list. */
  state: { type: String, default: 'ready' },
  /** Each row a button; false for rows that hold controls of their own,
   * which get `select` in the row slot instead. */
  rowButton: { type: Boolean, default: true },
  /** Close the detail from the header in place of its total. */
  headerClose: Boolean,
  /** The detail supplies its own Close control using the slot callback. */
  detailClose: Boolean,
  /** A selected camera can move outside the current radius. */
  allowUnlisted: Boolean,
  /** Accessible return-to-list label. */
  backTitle: { type: String, default: '' },
  /** A line under the head: what the count is of (Cameras: "In view · 7,350 loaded"). */
  scopeText: { type: String, default: '' },
  /** A caller-supplied revision opts into holding row order after a pick. */
  returnRevision: { type: [Number, String], default: null },
});
const emit = defineEmits([
  'select',
  'back',
  'order',
  'row-pointer',
  'row-focus',
  'row-blur',
]);

const headId = computed(() => `context-list-card-${props.id}`);
const memory = listCardMemory(props.id, props.pageSize);
// A folded card with no matching rows has no toggle, so it opens to keep its
// filters reachable; the stored fold comes back with the rows.
const rowsOpen = computed(
  () =>
    !props.collapsible ||
    props.forceOpen ||
    (memory.open ?? true) ||
    (['ready', 'empty'].includes(presentationState.value) &&
      !order.value.length),
);
// Working inside a card opened by its empty filter keeps it open when rows return.
function keepSelfOpened(event) {
  if (
    memory.open !== false ||
    props.forceOpen ||
    order.value.length ||
    !rowsOpen.value
  )
    return;
  if (event.target?.closest?.('.context-list-card__head')) return;
  memory.open = true;
}
function toggleRows() {
  memory.open = !rowsOpen.value;
}

const shown = computed(() =>
  props.filter ? props.items.filter((item) => props.filter(item)) : props.items,
);
// Keep positions by key so a refresh can still update or remove its rows.
const returnOrder = shallowRef(null);
const orderedItems = computed(() => {
  const sorted = props.sort ? props.sort(shown.value) : shown.value;
  const remembered = returnOrder.value?.positions;
  if (!remembered) return sorted;
  const position = (item) =>
    remembered.get(props.itemKey(item)) ?? remembered.size;
  return [...sorted].sort((a, b) => position(a) - position(b));
});
function releaseOrder() {
  if (!returnOrder.value) return;
  returnOrder.value = null;
}
watch(
  [() => props.query, () => props.returnRevision],
  ([query], [previous]) => {
    releaseOrder();
    if (query !== previous) memory.page = 0;
  },
);

const summaryItems = computed(() =>
  props.summaryFilter
    ? orderedItems.value.filter(props.summaryFilter)
    : orderedItems.value,
);
const providerGroups = computed(() => {
  if (!props.groupBy && !props.pageWindow?.groups) return [];
  const parts =
    props.pageWindow?.groups ??
    groupSplit(summaryItems.value, props.groupBy, props.groupsNamed);
  const other = t('Other');
  const aggregate = parts.some((part) => !part.other && part.label === other)
    ? t('Remaining groups')
    : other;
  return parts.map((part, index) => ({
    ...part,
    key: part.other ? 'aggregate' : `group:${part.label}`,
    label: part.other ? aggregate : part.label,
    tone: part.other ? 4 : index,
  }));
});

const pageView = computed(() => {
  const { pageWindow, state } = props;
  const order = orderedItems.value;
  const total = pageWindow?.total ?? order.length;
  const size = memory.size;
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(memory.page, pages - 1);
  const first = page * size;
  return {
    state,
    hasItems: props.items.length > 0,
    order,
    rows: pageWindow ? order : order.slice(first, first + size),
    groups: state === 'ready' ? providerGroups.value : [],
    total,
    size,
    pages,
    page,
    first,
  };
});
const order = computed(() => pageView.value.order);
watch(
  () => order.value.map((item) => props.itemKey(item)),
  (keys, before) => {
    if (!before || keys.join('\u0000') !== before.join('\u0000'))
      emit('order', keys);
  },
  { immediate: true },
);
const total = computed(() => pageView.value.total);
const headlineTotal = computed(() =>
  props.summaryFilter ? summaryItems.value.length : total.value,
);
const first = computed(() => pageView.value.first);
const rows = computed(() => pageView.value.rows);
const groups = computed(() => pageView.value.groups);
const presentationState = computed(() => pageView.value.state);
const atStart = computed(() => pageView.value.page === 0);
const atEnd = computed(() => pageView.value.page === pageView.value.pages - 1);
// Paged: more than the smallest page holds, so the range is a control.
const paged = computed(() => total.value > pageView.value.size);
const rangeText = computed(() =>
  t('{from}–{to} of {total}', {
    from: formatNumber(first.value + 1),
    to: formatNumber(Math.min(first.value + pageView.value.size, total.value)),
    total: formatNumber(total.value),
  }),
);
// Where the page stands, for a caller that draws its own Previous and Next.
const pager = computed(() => ({
  paged: paged.value,
  from: first.value + 1,
  to: Math.min(first.value + pageView.value.size, total.value),
  total: total.value,
  atStart: atStart.value,
  atEnd: atEnd.value,
}));
// At either end its button stays focusable (aria-disabled), so a key held
// on Next never drops focus to the page.
function turn(step) {
  if (step < 0 ? atStart.value : atEnd.value) return;
  const nextPage = pageView.value.page + step;
  releaseOrder();
  memory.page = nextPage;
}

const selectedItem = computed(() =>
  props.selected === null
    ? null
    : (props.items.find((item) => props.itemKey(item) === props.selected) ??
      null),
);
const detailShown = computed(
  () =>
    Boolean(selectedItem.value) ||
    (props.allowUnlisted && props.selected !== null),
);
// The page's rows as shown: none behind a detail, a closed list or a state.
const pageRows = computed(() =>
  !detailShown.value && rowsOpen.value && presentationState.value === 'ready'
    ? rows.value
    : [],
);
// Folded or not and the page shown, for a caller that reports what the card shows.
const shownPage = computed(() => ({
  folded: !rowsOpen.value,
  page: pageView.value.page,
  pages: pageView.value.pages,
}));
defineExpose({ visiblePageRows: pageRows, shownPage });
const detailMounted = computed(
  () => detailShown.value || props.heldKey !== null,
);
// A pick or Back made with the card's own controls moves focus with it,
// also when the click left focus on the page (Safari does not focus a
// clicked button). One made elsewhere (the globe, voice, a walk from the
// layer row) leaves focus where it is.
// The flag is set before the emit, as a listener may render at once, and
// cleared after the flush the emit queued, once the focus watcher has read it.
let actedHere = false;
function actHere(act) {
  actedHere = true;
  act();
  void nextTick(() => {
    actedHere = false;
  });
}
function select(item, event) {
  if (props.returnRevision !== null) {
    returnOrder.value = {
      positions: new Map(
        order.value.map((row, index) => [props.itemKey(row), index]),
      ),
      key: props.itemKey(item),
      index: rows.value.indexOf(item),
    };
  }
  actHere(() => emit('select', item, event));
}
function back() {
  actHere(() => emit('back'));
}
function onDetailKey(event) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing)
    return;
  // On a phone, Esc (back) closes the sheet first, as for every card; the
  // detail is still open when the sheet comes back.
  if (globalThis.document?.body?.classList.contains('mobile-shell')) return;
  event.preventDefault();
  back();
}

// Row events for a caller's preview: the pointer on a row (once more on the
// first movement after the rows change, as a refresh resets a preview), and
// keyboard focus.
const root = ref(null);
const itemOf = (element) => {
  const key = element?.closest?.('[data-list-key]')?.dataset.listKey;
  return key === undefined || !root.value?.contains(element)
    ? null
    : (rows.value.find((item) => String(props.itemKey(item)) === key) ?? null);
};
let pointerStale = false;
function pointerEnter(item) {
  pointerStale = false;
  emit('row-pointer', item);
}
function pointerMove(item) {
  if (!pointerStale) return;
  pointerStale = false;
  emit('row-pointer', item);
}

// The open item's page is the list's page: a walk to the next item (Next or
// Previous on its layer row) or an item opened elsewhere moves the page with
// it, and Back lands on that item's row. An item the list does not show
// (filtered out, or not listed) leaves the page where it is.
watch(
  () => (detailShown.value ? props.selected : null),
  (key, before) => {
    const open = key ?? before;
    if (open === null || open === undefined) return;
    const index = orderedItems.value.findIndex(
      (item) => String(props.itemKey(item)) === String(open),
    );
    if (index < 0) return;
    memory.page = Math.floor(index / memory.size);
    if (returnOrder.value) {
      returnOrder.value.key = open;
      returnOrder.value.index = index % memory.size;
    }
  },
  { immediate: true },
);

// Focus is never sent back to the page. Opening a detail moves it onto
// Back and Back moves it onto the item's row (else the heading), when focus
// was in the card or its own control was used. A focused row that the rows
// leave (or move) hands it to the same item's row, else the row now in its
// place, else the pager or the heading; any other control that goes hands
// it to the last row. A card leaving the page hands it to the panel's body.
const scrollerOf = () => root.value?.closest('[data-rail-scroller]') ?? null;
const focusInCard = () => {
  const active = globalThis.document?.activeElement;
  return actedHere || Boolean(active && root.value?.contains(active));
};
const rowOf = (key) =>
  [...(root.value?.querySelectorAll('[data-list-key]') ?? [])].find(
    (button) => button.dataset.listKey === String(key),
  );
const rowFocusTarget = (row) =>
  row?.querySelector('[data-list-primary]') ?? row;
watch(
  () => (detailShown.value ? props.selected : null),
  async (key, before) => {
    if (!focusInCard()) return;
    await nextTick();
    const returned = returnOrder.value;
    const buttons = root.value?.querySelectorAll('[data-list-key]');
    const rowIndex = returned?.index ?? -1;
    const neighbor =
      rowIndex >= 0 && buttons?.length
        ? buttons[Math.min(rowIndex, buttons.length - 1)]
        : null;
    const target =
      key !== null
        ? root.value?.querySelector('[data-list-back]')
        : (rowFocusTarget(
            rowOf(before) ??
              (returned ? rowOf(returned.key) : null) ??
              neighbor,
          ) ?? root.value?.querySelector(`#${headId.value}`));
    // Focus without the browser's own scroll, then only as far as it takes
    // to bring the control into view in its scroller.
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  },
);
let held = null;
onBeforeUpdate(() => {
  const active = globalThis.document?.activeElement;
  if (!active || !root.value?.contains(active)) {
    held = null;
    return;
  }
  const row = active.closest('[data-list-key]');
  held = {
    key: row?.dataset.listKey ?? null,
    index: row ? Number(row.dataset.listIndex) : Infinity,
  };
});
onUpdated(() => {
  pointerStale = true;
  const was = held;
  held = null;
  if (!was) return;
  const active = globalThis.document?.activeElement;
  if (active && active !== globalThis.document.body) return;
  const card = root.value;
  const buttons = [...(card?.querySelectorAll('[data-list-key]') ?? [])];
  const row =
    (was.key !== null &&
      buttons.find((button) => button.dataset.listKey === was.key)) ||
    buttons[Math.min(was.index, buttons.length - 1)];
  const next =
    rowFocusTarget(row) ||
    card?.querySelector('.context-list-card__pager button') ||
    card?.querySelector(`#${headId.value}`);
  next?.focus({ preventScroll: true });
});
onMounted(() => {
  root.value.addEventListener('pointerdown', keepSelfOpened);
  root.value.addEventListener('focusin', keepSelfOpened);
});
onBeforeUnmount(() => {
  root.value.removeEventListener('pointerdown', keepSelfOpened);
  root.value.removeEventListener('focusin', keepSelfOpened);
  const active = globalThis.document?.activeElement;
  if (!active || !root.value?.contains(active)) return;
  const scroller = scrollerOf();
  void nextTick(() => {
    const now = globalThis.document?.activeElement;
    if (scroller?.isConnected && (!now || now === globalThis.document.body))
      scroller.focus({ preventScroll: true });
  });
});
</script>

<template>
  <section
    ref="root"
    class="view-context__block nearby-lists context-list-card"
    :class="{
      'context-list-card--detail': detailShown,
      'context-list-card--plain': plain,
    }"
    :data-list-card="id"
    :aria-labelledby="headId"
  >
    <h4
      :id="headId"
      class="view-context__block-head context-list-card__head"
      :class="{ 'context-list-card__head--hidden': hideHead }"
      tabindex="-1"
    >
      <i
        v-if="!plain"
        class="view-context__dot"
        :class="`view-context__dot--${tone}`"
        :role="toneText ? 'img' : undefined"
        :aria-hidden="toneText ? undefined : true"
        :aria-label="toneText || undefined"
        :title="toneText || undefined"
      ></i>
      <UiIcon
        v-if="icon && !plain"
        class="entity-mark entity-mark--glyph"
        :name="icon"
        :size="null"
      />
      <span class="view-context__block-name">{{ title }}</span>
      <UiCloseButton
        v-if="headerClose && detailShown"
        class="context-list-card__close"
        data-list-back
        data-owns-escape
        :label="backTitle || t('Close card')"
        :title="backTitle || t('Close card')"
        @keydown="onDetailKey"
        @click="back"
      />
      <strong
        v-else-if="
          presentationState === 'ready' && !(detailClose && detailShown)
        "
        >{{ formatNumber(headlineTotal) }}</strong
      >
      <UiButton
        v-if="
          collapsible &&
          !forceOpen &&
          !detailShown &&
          presentationState === 'ready' &&
          order.length
        "
        class="layer-card__toggle"
        :aria-expanded="String(rowsOpen)"
        :label="
          rowsOpen
            ? t('Hide {layer} rows', { layer: title })
            : t('Show {layer} rows', { layer: title })
        "
        @click="toggleRows"
        ><UiIcon name="chevron_right" :size="null"
      /></UiButton>
    </h4>
    <p
      v-if="scopeText && !detailShown && presentationState === 'ready'"
      class="view-context__tile-age context-list-card__scope"
      data-list-scope
    >
      {{ scopeText }}
    </p>
    <!-- The detail in the list's place: Esc here is the card's (Back). -->
    <div
      v-if="detailMounted"
      v-show="detailShown"
      class="context-list-card__detail"
      data-owns-escape
      @keydown="onDetailKey"
    >
      <UiButton
        v-if="!headerClose && !detailClose"
        class="context-list-card__back"
        data-list-back
        :title="backTitle || undefined"
        @click="back"
        ><UiIcon name="chevron_left" directional :size="14" />
        {{ t('Back') }}</UiButton
      >
      <slot name="detail" :item="selectedItem" :close="back" />
    </div>
    <template v-if="!detailShown">
      <slot
        v-if="rowsOpen"
        name="filter"
        :page-items="pageRows"
        :pager="pager"
        :turn="turn"
      />
      <p
        v-if="presentationState === 'loading'"
        class="context-list-card__state"
      >
        <slot name="loading">{{ t('Loading') }}</slot>
      </p>
      <p
        v-else-if="presentationState === 'failed'"
        class="context-list-card__state"
      >
        <slot name="failed">{{ t('Unavailable') }}</slot>
      </p>
      <div
        v-else-if="presentationState === 'empty' || !pageView.hasItems"
        class="context-list-card__state"
      >
        <slot name="empty" />
      </div>
      <p v-else-if="!order.length" class="context-list-card__state">
        <slot name="no-matches" />
      </p>
      <template v-else>
        <template v-if="groups.length">
          <!-- What the count is made of; its legend says it in words. -->
          <div class="view-context__bar" aria-hidden="true">
            <span
              v-for="part in groups"
              :key="part.key"
              :data-tone="part.tone"
              :style="{ flexGrow: part.share }"
            ></span>
          </div>
          <p class="view-context__bar-key">
            <span v-for="part in groups" :key="part.key" :data-tone="part.tone"
              >{{ part.label }} {{ formatNumber(part.count) }}</span
            >
          </p>
        </template>
        <div v-if="rowsOpen" class="nearby-lists__layer">
          <ul>
            <li v-for="(item, index) in pageRows" :key="itemKey(item)">
              <div
                v-if="!rowButton"
                class="context-list-card__row"
                :data-list-key="itemKey(item)"
                :data-list-index="index"
                tabindex="-1"
              >
                <slot
                  name="row"
                  :item="item"
                  :index="first + index"
                  :select="() => select(item)"
                />
              </div>
              <UiButton
                v-else
                :data-list-key="itemKey(item)"
                :data-list-index="index"
                @click="select(item, $event)"
                @mouseenter="pointerEnter(item)"
                @mousemove="pointerMove(item)"
                @mouseleave="emit('row-pointer', null)"
                @focus="emit('row-focus', item)"
                @blur="emit('row-blur', itemOf($event.relatedTarget))"
              >
                <slot name="row" :item="item" :index="first + index" />
              </UiButton>
            </li>
          </ul>
          <!-- Previous, where the page is, Next: carets only. -->
          <nav
            v-if="!pagerInFilter"
            class="context-list-card__pager"
            :class="{ 'context-list-card__pager--paged': paged }"
            :aria-label="t('Pages')"
          >
            <UiButton
              v-if="paged"
              class="context-list-card__page-button"
              data-list-previous
              :label="t('Previous')"
              :aria-disabled="String(atStart)"
              @click="turn(-1)"
              ><UiIcon name="chevron_left" :size="null"
            /></UiButton>
            <span class="context-list-card__range" data-list-range>{{
              rangeText
            }}</span>
            <UiButton
              v-if="paged"
              class="context-list-card__page-button"
              data-list-next
              :label="t('Next')"
              :aria-disabled="String(atEnd)"
              @click="turn(1)"
              ><UiIcon name="chevron_right" :size="null"
            /></UiButton>
          </nav>
        </div>
      </template>
      <slot v-if="rowsOpen" name="footer" />
    </template>
  </section>
</template>
