<script setup>
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { sayWords, useEntityCardStore } from '../../stores/entityCard.js';
import { focusInCard } from '../../cardFocus.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

// Back on a card opened from another card: it names the card it returns to,
// and focus returns to the control that opened this card there (an airport
// link, a Nearby row), else that card's title.
const props = defineProps({ card: { type: Object, required: true } });
const store = useEntityCardStore();

const name = computed(() => {
  const to = store.backTo;
  if (!to || to.key !== props.card.key) return '';
  return sayWords(to.titleWords, to.title) || t('Picked spot');
});

function goBack() {
  const to = store.backTo;
  const leaving = props.card;
  const selectors = [];
  const ident = leaving.place?.airport?.ident || '';
  if (ident) {
    const origin = to?.fromNear ? '.place-line__near' : '.airport-link';
    const row = to?.viaKey ? `[data-via-key="${CSS.escape(to.viaKey)}"]` : '';
    selectors.push(`${origin}[data-airport="${CSS.escape(ident)}"]${row}`);
  }
  selectors.push(`[data-row-key="${CSS.escape(leaving.key)}"]`);
  if (store.back()) void focusInCard(selectors, store);
}
</script>

<template>
  <UiButton v-if="name" class="entity-card__back" :label="t('Back to {name}', { name })" :title="t('Back to {name}', { name })" @click="goBack">
    <UiIcon name="chevron_left" :size="null" /><span class="entity-card__back-name">{{ name }}</span>
  </UiButton>
</template>
