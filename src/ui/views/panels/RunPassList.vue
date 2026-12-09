<script setup>
// A passes run laid out as a list (`layout: 'passList'`, Next satellite
// pass), under the run's head: a card with one pass in full (the next not
// yet over, or the one a row picked): its countdown, Rises, Highest, Sets,
// Lasts, Visible, then Path and Open. Text sizes and edges are Context's:
// the label as a card's section head, the box as a Context block, the
// countdown as a card's figures, the facts as a card's rows and the buttons
// as a card's Fly to and Pin.
import { computed, ref } from 'vue';
import { t } from '../../../i18n/index.js';
import { runText } from '../../../workflows/runText.js';
import { useRunsStore } from '../../stores/runs.js';
import { countdownText } from '../../contextTime.js';
import { cardPassIndex, passEntries, passFacts } from '../../passList.js';
import { useNow } from '../../useNow.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

const props = defineProps({ run: { type: Object, required: true } });
const store = useRunsStore();

const entries = computed(() => passEntries(props.run));
const now = useNow(1000, () => entries.value.length > 0);
// The searched window, `{from, to}` (ISO), from the tool's answer.
const searched = computed(() => props.run.data?.window ?? { from: null, to: null });

// The pass in the card: a row's pick, else the next not over.
const picked = ref(null);
const cardIndex = computed(() => cardPassIndex(entries.value, now.value, picked.value));
const card = computed(() => (cardIndex.value == null ? null : props.run.evidence[cardIndex.value]));
const position = computed(() => entries.value.findIndex((entry) => entry.index === cardIndex.value));
const name = computed(() => runText(card.value?.label));
const span = (item) => [Date.parse(item.window.from), Date.parse(item.window.to)];
const isUp = (item) => {
  const [from, to] = span(item);
  return from <= now.value && now.value <= to;
};
const wholeWindow = computed(() => Boolean(card.value?.pass.before && card.value?.pass.after));
const cardUp = computed(() => Boolean(card.value) && isUp(card.value));
const label = computed(() => {
  if (picked.value != null && picked.value === cardIndex.value)
    return t('Pass {i} of {n} · {name}', { i: position.value + 1, n: entries.value.length, name: name.value });
  return cardUp.value ? t('Pass under way · {name}', { name: name.value }) : t('Next pass · {name}', { name: name.value });
});
const countdown = computed(() =>
  wholeWindow.value ? t('In view the whole window') : countdownText(now.value, ...span(card.value)),
);
const facts = computed(() => (card.value ? passFacts(card.value, searched.value) : []));
const hasPath = (item) => Array.isArray(item?.track) && item.track.length > 1;
</script>

<template>
  <section v-if="entries.length" class="run-passes" data-run-passes :aria-label="t('Passes')">
    <template v-if="card">
      <h5 class="drawn-shape-workflows__head run-passes__label" data-run-pass-label>{{ label }}</h5>
      <div class="view-context__block run-passes__box" data-run-pass-card>
        <p class="run-passes__figure" :class="{ 'run-passes__figure--now': cardUp }" data-run-pass-countdown>{{ countdown }}</p>
        <dl class="mission-card__rows run-passes__facts">
          <div v-for="fact in facts" :key="fact.key" class="mission-card__row" :data-fact="fact.key">
            <dt>{{ fact.label }}</dt>
            <dd dir="auto">{{ fact.value }}</dd>
          </div>
        </dl>
        <div class="run-passes__actions">
          <UiButton
            v-if="hasPath(card)"
            class="entity-card__action"
            data-run-action="path"
            :pressed="run.pathShown === cardIndex"
            :title="t('Show the path of {name}', { name })"
            @click="store.showPath(run.runId, cardIndex)"
            ><UiIcon name="timeline" :size="14" />{{ t('Path') }}</UiButton
          >
          <UiButton v-if="card.open" class="entity-card__action" data-run-action="open" @click="store.open(card.open)"
            ><UiIcon name="open_in_new" :size="14" />{{ t('Open {name}', { name }) }}</UiButton
          >
        </div>
      </div>
    </template>
    <p v-else class="view-context__block run-passes__over" data-run-passes-over>{{ t('All passes in this window are over') }}</p>
  </section>
</template>
