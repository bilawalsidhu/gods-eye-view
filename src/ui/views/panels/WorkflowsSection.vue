<script setup>
// TOOLS ▸ Workflows: the registered analysis workflows, one row each. A
// press shows the workflow's Setup in Context ▸ Runs (where it runs, its
// options and Run) and keeps the row pressed while it shows, as Draw's row
// stays pressed while drawing. A host without workflows shows nothing here.
import { storeToRefs } from 'pinia';
import { t, translateKnown } from '../../../i18n/index.js';
import { useRunsStore } from '../../stores/runs.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

const store = useRunsStore();
const { workflows, runs, setupWorkflowId } = storeToRefs(store);
const running = (def) => runs.value.some((run) => run.workflowId === def.workflowId && (run.status === 'queued' || run.status === 'running'));
</script>

<template>
  <section v-if="workflows.length" class="workflow-section" id="workflow-group" :aria-label="t('Workflows')">
    <h3 class="data-layer-group-heading tools-heading" data-group="workflows">{{ t('Workflows') }}</h3>
    <div class="utilities-tools workflow-list">
      <UiButton
        v-for="def in workflows"
        :key="def.workflowId"
        class="pp-toggle-btn workflow-row"
        :data-workflow="def.workflowId"
        :pressed="setupWorkflowId === def.workflowId"
        pressed-class="active"
        :title="def.summary ? translateKnown(def.summary) : translateKnown(def.title)"
        @click="store.toggleSetup(def.workflowId)"
      >
        <UiIcon class="pp-icon" :name="def.icon ?? 'play_circle'" :size="null" />
        <span class="pp-label">{{ translateKnown(def.title) }}</span>
        <span v-if="running(def)" class="workflow-row__state">{{ t('Running') }}</span>
      </UiButton>
    </div>
  </section>
</template>
