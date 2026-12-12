<script setup>
// What's inside now, on an area's page: for each layer that is on, how many
// of its items lie inside the outline, most first, each with a bar against
// the largest count. Read again as the layers change.
import { computed } from 'vue';
import { formatNumber, t, tn } from '../../../i18n/index.js';
import { useEntityCardStore } from '../../stores/entityCard.js';

const props = defineProps({ geometry: { type: Object, required: true } });
const cards = useEntityCardStore();
const counts = computed(() => cards.countInside(props.geometry));
const most = computed(() => Math.max(1, ...counts.value.rows.map((row) => row.count)));
</script>

<template>
  <section class="area-inside" data-area-inside :aria-label="t('What\'s inside now')">
    <div class="area-inside__head">
      <h4 class="drawn-shape-workflows__head" data-area-inside-head>{{ t("What's inside now") }}</h4>
      <span v-if="counts.on" class="drawn-shape-workflows__head" data-area-inside-on>{{ tn(counts.on, '{count} layer on', '{count} layers on', { count: formatNumber(counts.on) }) }}</span>
    </div>
    <ul v-if="counts.rows.length" class="area-inside__rows">
      <li v-for="row in counts.rows" :key="row.layerId" class="area-inside__row" :data-area-inside-layer="row.layerId">
        <span class="area-inside__name">{{ row.name }}</span>
        <span class="area-inside__bar" aria-hidden="true"><span class="area-inside__fill" :style="{ width: `${(row.count / most) * 100}%` }"></span></span>
        <span class="area-inside__count">{{ formatNumber(row.count) }}</span>
      </li>
    </ul>
    <p v-else class="area-page__note" data-area-inside-note>{{ counts.on ? t('Nothing from the layers on is inside') : t('Turn on a layer to count what is inside') }}</p>
  </section>
</template>
