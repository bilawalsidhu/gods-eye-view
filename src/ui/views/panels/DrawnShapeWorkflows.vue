<script setup>
// A drawn shape's card: the workflows that can run on the shape, one button
// each. A press opens the workflow's Setup in Context ▸ Runs on this shape.
import { computed } from 'vue';
import { storeToRefs } from 'pinia';
import { t, translateKnown } from '../../../i18n/index.js';
import { useRunsStore } from '../../stores/runs.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

const props = defineProps({ markId: { type: String, required: true } });
const store = useRunsStore();
// Read again when the workflows or the places change.
const { workflows, scopeOptions } = storeToRefs(store);
const fitting = computed(() => {
  void workflows.value;
  void scopeOptions.value;
  return store.workflowsForMark(props.markId);
});
</script>

<template>
  <section v-if="fitting.length" class="drawn-shape-workflows" :aria-label="t('Workflows')">
    <h4 class="drawn-shape-workflows__head">{{ t('Run a workflow here') }}</h4>
    <UiButton
      v-for="def in fitting"
      :key="def.workflowId"
      class="entity-card__action drawn-shape-workflows__run"
      :data-workflow="def.workflowId"
      :title="def.summary ? translateKnown(def.summary) : translateKnown(def.title)"
      @click="store.openSetup(def.workflowId, { markId })"
    >
      <UiIcon :name="def.icon ?? 'play_circle'" :size="null" />{{ translateKnown(def.title) }}
    </UiButton>
  </section>
</template>
