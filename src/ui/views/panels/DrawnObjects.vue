<script setup>
// Inspect's Drawn shapes: while Draw is on, its settings (DrawSettings);
// then the shapes the person drew, as a Nearby card lists a layer's items:
// each shape's colour, kind, name and distance from the view centre, nearest
// first, five to a page; a row opens the shape's card (drawnShapeCards.js).
// Chips filter by kind once there are two kinds. Remove all asks once before
// it removes every drawn shape: Draw has no undo for that. Context's search
// narrows the rows by name.
import { computed, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { formatNumber, msg, t } from '../../../i18n/index.js';
import { DRAW_COLOR_CSS } from '../../../annotations/drawMarks.js';
import { DRAWN_KINDS, drawnObjectList } from '../../drawnObjects.js';
import { distanceText } from '../../distanceText.js';
import { DRAW_MARK_DETAILS_EVENT } from '../../contextEvents.js';
import { contextNeedle } from '../../contextSearch.js';
import { LIST_PAGE_SIZE } from '../../contextNearby.js';
import RailChips from '../../rail/RailChips.vue';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import { useDisplayStore } from '../../stores/display.js';
import { useEntityCardStore } from '../../stores/entityCard.js';
import DrawSettings from './DrawSettings.vue';

const KIND_WORDS = Object.freeze({ area: msg('Areas'), line: msg('Lines'), point: msg('Points') });

const display = useDisplayStore();
const { draw } = storeToRefs(display);
const { view } = storeToRefs(useEntityCardStore());
const hidden = ref(new Set());
const wantedPage = ref(0);
const confirming = ref(false);

const list = computed(() =>
  drawnObjectList(draw.value?.marks ?? [], view.value?.center, {
    kinds: DRAWN_KINDS.filter((kind) => !hidden.value.has(kind)),
    needle: contextNeedle.value,
  }),
);
const total = computed(() => DRAWN_KINDS.reduce((sum, kind) => sum + list.value.counts[kind], 0));
const present = computed(() => DRAWN_KINDS.filter((kind) => list.value.counts[kind]));
const chips = computed(() =>
  present.value.length < 2
    ? []
    : present.value.map((kind) => ({
        id: kind,
        label: `${t(KIND_WORDS[kind])} ${formatNumber(list.value.counts[kind])}`,
        active: !hidden.value.has(kind),
      })),
);
// The pager as a Nearby card's: a page past the end (after a removal or a
// filter) shows the last one.
const pages = computed(() => Math.max(1, Math.ceil(list.value.rows.length / LIST_PAGE_SIZE)));
const page = computed(() => Math.min(wantedPage.value, pages.value - 1));
const first = computed(() => page.value * LIST_PAGE_SIZE);
const shown = computed(() => list.value.rows.slice(first.value, first.value + LIST_PAGE_SIZE));
// No `>` in the template: the catalog reads its tags with a regex.
const paged = computed(() => pages.value > 1);
const lastPage = computed(() => page.value === pages.value - 1);
const rangeText = computed(() =>
  t('{from}–{to} of {total}', {
    from: formatNumber(first.value + 1),
    to: formatNumber(first.value + shown.value.length),
    total: formatNumber(list.value.rows.length),
  }),
);
function turn(step) {
  const next = page.value + step;
  if (next >= 0 && next < pages.value) wantedPage.value = next;
}
const drawing = computed(() => draw.value?.active === true);
// Drawing shows the block; searching shows it only when a shape matches.
const visible = computed(
  () => drawing.value || (total.value > 0 && (!contextNeedle.value || list.value.rows.length > 0)),
);

function toggleKind(chip) {
  const next = new Set(hidden.value);
  if (next.has(chip.id)) next.delete(chip.id);
  else next.add(chip.id);
  hidden.value = next;
}

function open(row) {
  document.dispatchEvent(new CustomEvent(DRAW_MARK_DETAILS_EVENT, { detail: { id: row.id } }));
}

function removeAll() {
  confirming.value = false;
  for (const row of draw.value?.marks ?? []) display.act('removeDrawMark', row.id);
}

// The check is for the shapes it was asked about: a new or removed shape asks again.
watch(total, () => (confirming.value = false));
</script>

<template>
  <section v-if="visible" class="view-context__block drawn-objects" data-context-section="drawn" :aria-label="t('Drawn shapes')">
    <div class="view-context__block-head">
      <UiIcon class="drawn-objects__mark" name="draw" :size="null" />
      <span class="view-context__block-name">{{ t('Drawn shapes') }}</span>
      <strong v-if="total">{{ formatNumber(total) }}</strong>
    </div>
    <DrawSettings v-if="drawing" />
    <div v-if="chips.length" class="data-toggle-controls drawn-objects__kinds"><RailChips :chips="chips" :on-select="toggleKind" /></div>
    <div v-if="shown.length" class="view-context__block-rows">
      <ul class="drawn-objects__rows" :aria-label="t('Nearest to the view centre')">
        <li v-for="row in shown" :key="row.id" :class="{ 'drawn-objects__row--hidden': row.hidden }">
          <UiButton class="drawn-objects__row" :data-mark-id="row.id" :data-kind="row.kind" @click="open(row)">
            <span class="drawn-objects__swatch" :style="{ background: DRAW_COLOR_CSS[row.color] }" aria-hidden="true"></span>
            <UiIcon class="drawn-objects__kind" :name="row.icon" :size="null" />
            <span class="nearby-lists__name drawn-objects__name" :title="row.title">{{ row.title }}</span>
            <span v-if="row.distanceKm !== null" class="nearby-lists__meta drawn-objects__meta">{{ distanceText(row.distanceKm) }}</span>
          </UiButton>
        </li>
      </ul>
    </div>
    <nav v-if="paged" class="context-list-card__pager context-list-card__pager--paged" :aria-label="t('Pages')">
      <UiButton class="context-list-card__page-button" data-list-previous :label="t('Previous')" :aria-disabled="String(page === 0)" @click="turn(-1)"><UiIcon name="chevron_left" :size="null" /></UiButton>
      <span class="context-list-card__range" data-list-range>{{ rangeText }}</span>
      <UiButton class="context-list-card__page-button" data-list-next :label="t('Next')" :aria-disabled="String(lastPage)" @click="turn(1)"><UiIcon name="chevron_right" :size="null" /></UiButton>
    </nav>
    <div v-if="total" class="drawn-objects__clear" role="group" :aria-label="t('Remove all')">
      <template v-if="confirming">
        <span class="drawn-objects__ask">{{ t('Remove all drawn shapes?') }}</span>
        <UiButton class="entity-card__action drawn-objects__confirm" data-drawn-remove-all @click="removeAll">{{ t('Remove all') }}</UiButton>
        <UiButton class="entity-card__action" data-drawn-cancel @click="confirming = false">{{ t('Cancel') }}</UiButton>
      </template>
      <UiButton v-else class="entity-card__action" data-drawn-clear @click="confirming = true"><UiIcon name="delete" :size="null" />{{ t('Remove all') }}</UiButton>
    </div>
  </section>
</template>
