<script setup>
// Context ▸ Runs: a workflow's Setup while TOOLS has one open, else the
// session's analysis runs, newest first, and one run's detail
// (src/workflows/runs.js). The tab names the list, so the card's own head
// is for screen readers only, and Clear all asks first. Each row reads the run's name and one line about it: a passes
// run's next pass, a refused run's reason, else when it ran. A row opens
// the run and frames the camera as its workflow says.
import { computed, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { t, tn, formatNumber, translateKnown } from '../../../i18n/index.js';
import { formatRunTime, nextPassOf, runName, runStatusText, runText } from '../../../workflows/runText.js';
import { useRunsStore } from '../../stores/runs.js';
import { countdownText } from '../../contextTime.js';
import { useNow } from '../../useNow.js';
import ContextListCard from '../../kit/ContextListCard.vue';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import RunDetail from './RunDetail.vue';
import RunSetup from './RunSetup.vue';

const store = useRunsStore();
const { runs, selectedRunId, setupWorkflowId } = storeToRefs(store);

const STATUS_ICONS = {
  queued: 'hourglass_empty',
  running: 'progress_activity',
  succeeded: 'check_circle',
  failed: 'error',
  cancelled: 'cancel',
};
const statusIcon = (status) => STATUS_ICONS[status];
const active = computed(() => runs.value.some((run) => run.status === 'queued' || run.status === 'running'));
const failedCount = computed(() => runs.value.filter((run) => run.status === 'failed').length);
const tone = computed(() => (active.value ? 'loading' : failedCount.value ? 'stale' : 'nominal'));
const toneText = computed(() => (active.value ? t('Running') : failedCount.value ? t('Some runs failed') : t('Done')));

// A passes run's line counts down to its next pass, by the second.
const hasPasses = computed(() => runs.value.some((run) => run.evidence.some((item) => item.window)));
const now = useNow(1000, () => hasPasses.value && !selectedRunId.value);
function lineOf(run) {
  if (run.status === 'failed') return runText(runStatusText(run));
  const pass = run.status === 'succeeded' ? nextPassOf(run, now.value) : null;
  if (pass) {
    const when = countdownText(now.value, Date.parse(pass.window.from), Date.parse(pass.window.to));
    return t('Next pass {when}', { when });
  }
  return formatRunTime(new Date(run.createdAt).toISOString());
}

// Clear all asks first: how many go, and what leaves the map with them.
const confirming = ref(false);
watch(
  () => runs.value.length,
  (count) => {
    if (!count) confirming.value = false;
  },
);
const leavingMap = computed(() => [
  ...new Set(
    runs.value.filter((run) => run.liveOn).map((run) => translateKnown(run.title)),
  ),
]);
function removeAll() {
  store.clearAll();
  confirming.value = false;
}
</script>

<template>
  <RunSetup v-if="setupWorkflowId" />
  <ContextListCard
    v-else
    id="workflow-runs"
    class="workflow-runs"
    :title="t('Runs')"
    icon="play_circle"
    hide-head
    detail-close
    :tone="tone"
    :tone-text="toneText"
    :items="runs"
    :item-key="(run) => run.runId"
    :selected="selectedRunId"
    :back-title="t('All runs')"
    @select="(run) => store.openRun(run.runId)"
    @back="store.select(null)"
  >
    <template #filter>
      <div v-if="runs.length" class="workflow-runs__tools">
        <UiButton v-if="!confirming" variant="action" tone="danger" class="workflow-runs__clear" data-runs-action="clear-all" @click="confirming = true">{{ t('Clear all') }}</UiButton>
        <div v-else class="workflow-runs__confirm" role="alertdialog" data-runs-confirm :aria-label="t('Clear all')">
          <p class="workflow-runs__confirm-ask">{{ tn(runs.length, 'Remove the run?', 'Remove all {n} runs?', { n: formatNumber(runs.length) }) }}</p>
          <p class="workflow-runs__confirm-note">
            <template v-for="name in leavingMap" :key="name">{{ t('{name} leaves the map.', { name }) }} </template>{{ t('Drawn areas stay.') }}
          </p>
          <div class="workflow-runs__confirm-actions">
            <UiButton variant="action" tone="danger" data-runs-action="remove-all" @click="removeAll">{{ t('Remove all') }}</UiButton>
            <UiButton variant="action" data-runs-action="keep" @click="confirming = false">{{ t('Keep them') }}</UiButton>
          </div>
        </div>
      </div>
    </template>
    <template #row="{ item }">
      <UiIcon class="workflow-runs__status" :name="statusIcon(item.status)" :size="16" />
      <span class="workflow-runs__text">
        <span class="workflow-runs__name">
          <span class="nearby-lists__name" :title="runText(runStatusText(item))">{{ runName(item) }}</span>
          <span v-if="item.liveOn" class="workflow-runs__live" data-run-live>{{ t('Live') }}</span>
        </span>
        <span class="nearby-lists__meta workflow-runs__line" data-run-line :data-status="item.status">{{ lineOf(item) }}</span>
      </span>
    </template>
    <template #detail="{ item, close }"><RunDetail v-if="item" :run="item" @close="close" /></template>
    <template #empty>{{ t('No runs yet.') }}</template>
  </ContextListCard>
</template>
