<script setup>
import { computed, onBeforeUnmount, ref } from 'vue';
import { formatNumber, t } from '../../../i18n/index.js';
import { useEntityCardStore } from '../../stores/entityCard.js';
import UiChip from '../../kit/UiChip.vue';
import UiButton from '../../kit/UiButton.vue';
import {
  isResultRowSelected,
  resultRowCount,
  resultRowIdentity,
  resultRowKey,
  selectResultRow,
} from '../../../voice/resultRows.js';

// A result's ranked rows, in the voice card and in chat's result cards. A row
// that names an item is a button: it selects the item and flies to it, as a
// click on the map does, and Context opens its card. Rows keep the identity
// the result gave them, so an older turn's rows still open their own items.
const props = defineProps({
  result: { type: Object, required: true },
  listId: { type: String, default: undefined },
});
const cards = useEntityCardStore();
// The row whose open attempt missed its feed or threw, for a moment.
const rowNotice = ref(null);
let noticeTimer = 0;
const NOTICE_MS = 4000;

const rows = computed(() => props.result.referents || []);
const count = computed(() => resultRowCount(props.result));
const countText = computed(() =>
  count.value
    ? t('{shown} of {total} shown', {
        shown: formatNumber(count.value.shown),
        total: formatNumber(count.value.total),
      })
    : '',
);
const selected = (row) => isResultRowSelected(cards.card, row);
const keyOf = (row, index) => resultRowKey(row) ?? `row-${index}`;
const noticeFor = (row, index) =>
  rowNotice.value?.key === keyOf(row, index) ? rowNotice.value.outcome : null;

function open(row, index) {
  clearTimeout(noticeTimer);
  const outcome = selectResultRow(cards, row);
  rowNotice.value =
    outcome === 'gone' || outcome === 'error'
      ? { key: keyOf(row, index), outcome }
      : null;
  if (rowNotice.value)
    noticeTimer = setTimeout(() => {
      rowNotice.value = null;
    }, NOTICE_MS);
}
onBeforeUnmount(() => clearTimeout(noticeTimer));
</script>

<template>
  <div class="gev-result-rows" :hidden="rows.length === 0">
    <UiChip v-if="countText" class="gev-result-rows-count" data-result-count>{{ countText }}</UiChip>
    <ol :id="props.listId" class="gev-result-rows-list" :aria-label="t('Referenced items')" :hidden="rows.length === 0">
      <li v-for="(row, index) in rows" :key="keyOf(row, index)" :value="row.n" class="gev-result-row" :data-selected="selected(row) ? 'true' : undefined" :data-gone="noticeFor(row, index) === 'gone' ? 'true' : undefined" :data-open-failed="noticeFor(row, index) === 'error' ? 'true' : undefined">
        <UiButton v-if="resultRowIdentity(row)" class="gev-result-row-button" :aria-current="selected(row) ? 'true' : undefined" :data-layer-id="row.layerId" :data-entity-id="row.id" @click="open(row, index)">
          <span class="gev-result-row-n" aria-hidden="true">{{ row.n }}</span>
          <span class="gev-result-row-label"><bdi>{{ row.label }}</bdi></span>
          <span v-if="noticeFor(row, index) === 'gone'" class="gev-result-row-gone" role="status">{{ t('No longer in feed') }}</span>
          <span v-else-if="noticeFor(row, index) === 'error'" class="gev-result-row-gone" role="status">{{ t('Could not open', { context: 'result row' }) }}</span>
          <svg v-else class="gev-result-row-go" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 6l6 6-6 6"></path></svg>
        </UiButton>
        <span v-else class="gev-result-row-static"><span class="gev-result-row-n" aria-hidden="true">{{ row.n }}</span><span class="gev-result-row-label"><bdi>{{ row.label }}</bdi></span></span>
      </li>
    </ol>
  </div>
</template>
