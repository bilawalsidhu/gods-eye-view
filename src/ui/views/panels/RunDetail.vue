<script setup>
// One run: what it started from, its state, its notes and steps, and the
// evidence it found, each item with Fly to and Open where it has them. All of
// it reads the run's record; nothing here calls the workflow again.
import { computed } from 'vue';
import { t, translateKnown } from '../../../i18n/index.js';
import { formatRunTime, runStatusText, runText, scopeLabel } from '../../../workflows/runText.js';
import { useRunsStore } from '../../stores/runs.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

const props = defineProps({ run: { type: Object, required: true } });
defineEmits(['close']);
const store = useRunsStore();

const active = computed(() => props.run.status === 'queued' || props.run.status === 'running');
const status = computed(() => runText(runStatusText(props.run)));
const hasOverlays = computed(() => props.run.mapArtifacts.length > 0);
const busy = computed(() =>
  store.runs.some(
    (other) => other.workflowId === props.run.workflowId && (other.status === 'queued' || other.status === 'running'),
  ),
);

function toggleOverlays() {
  if (props.run.artifactsShown) store.hideArtifacts(props.run.runId);
  else store.showArtifacts(props.run.runId);
}
function runAgain() {
  const { workflowId, resolvedInput } = props.run;
  store.start({ workflowId, params: resolvedInput.params, scope: resolvedInput.scope });
}
</script>

<template>
  <div class="run-detail" :data-run="run.runId" :data-status="run.status">
    <h4 class="run-detail__title">{{ translateKnown(run.title) }}</h4>
    <p class="run-detail__scope">{{ scopeLabel(run.resolvedInput.scope) }} · <span dir="ltr">{{ formatRunTime(new Date(run.createdAt).toISOString()) }}</span></p>
    <p class="run-detail__status" role="status" aria-live="polite" :data-status="run.status">{{ status }}</p>
    <div class="run-detail__actions">
      <UiButton v-if="active" variant="action" size="compact" data-run-action="cancel" @click="store.cancel(run.runId)">{{ t('Cancel') }}</UiButton>
      <UiButton
        v-if="hasOverlays"
        variant="action"
        size="compact"
        data-run-action="overlays"
        :pressed="Boolean(run.artifactsShown)"
        @click="toggleOverlays"
        >{{ run.artifactsShown ? t('Hide on map') : t('Show on map') }}</UiButton
      >
      <UiButton v-if="!active" variant="action" size="compact" data-run-action="again" :disabled="busy" @click="runAgain">{{ t('Run again') }}</UiButton>
      <UiButton variant="action" size="compact" data-run-action="clear" @click="store.clear(run.runId)">{{ t('Remove') }}</UiButton>
    </div>
    <ul v-if="run.fallbacks.length" class="run-detail__notes" :aria-label="t('Notes')">
      <li v-for="(note, index) in run.fallbacks" :key="index"><UiIcon name="info" :size="14" /><span class="run-detail__note">{{ runText(note) }}</span></li>
    </ul>
    <ul v-if="run.evidence.length" class="run-detail__evidence" :aria-label="t('Found')">
      <li v-for="(item, index) in run.evidence" :key="index" class="run-detail__item">
        <span class="run-detail__label">{{ runText(item.label) }}</span>
        <span v-if="item.time" class="run-detail__meta" dir="ltr">{{ formatRunTime(item.time) }}</span>
        <span v-if="item.detail" class="run-detail__meta">{{ runText(item.detail) }}</span>
        <span class="run-detail__item-actions">
          <UiButton v-if="item.at" variant="action" size="compact" data-run-action="fly" :title="t('Fly to {name}', { name: runText(item.label) })" @click="store.flyTo(item.at)"><UiIcon name="near_me" :size="14" />{{ t('Fly to') }}</UiButton>
          <UiButton v-if="item.open" variant="action" size="compact" data-run-action="open" :title="t('Open {name}', { name: runText(item.label) })" @click="store.open(item.open)"><UiIcon name="open_in_new" :size="14" />{{ t('Open') }}</UiButton>
        </span>
      </li>
    </ul>
    <details v-if="run.steps.length" class="run-detail__steps">
      <summary>{{ t('Steps') }}</summary>
      <ol>
        <li v-for="(step, index) in run.steps" :key="index" :data-status="step.status">{{ runText(step.label) }}</li>
      </ol>
    </details>
  </div>
</template>
