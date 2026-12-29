<script setup>
// Context ▸ Runs: a workflow's Setup while TOOLS has one open, else the
// session's analysis runs, newest first, and one run's detail
// (src/workflows/runs.js). The tab names the list, so the card's own head
// is for screen readers only. A count row under it has a trash icon, as Areas
// does: tick boxes on the rows, Select all / Deselect all, then the trash icon
// removes the ticked runs or Remove
// all, each asked first. Each row reads the run's name (LIVE beside it for
// LIVE_MINUTES while it holds the map) and one line about it: "Area
// modified, Run again" when its drawn area changed since, a passes run's
// next pass, a refused run's reason, else when it ran. A row opens
// the run and frames the camera as its workflow says. A run made on an area
// names it as a link in the area's colour, which opens the area's page;
// the search finds runs by name and, above them, the areas it matches.
import { computed, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useContextConfirmation } from '../../openDialogs.js';
import { t, tn, formatNumber, translateKnown } from '../../../i18n/index.js';
import { formatRunTime, nextPassOf, runName, runRanAt, runStatusText, runText } from '../../../workflows/runText.js';
import { useRunsStore } from '../../stores/runs.js';
import { useAreasStore } from '../../stores/areas.js';
import { useDisplayStore } from '../../stores/display.js';
import { areaGroups, runAreaId } from '../../areaList.js';
import { DRAW_COLOR_CSS } from '../../../annotations/drawMarks.js';
import { countdownText } from '../../contextTime.js';
import { useNow } from '../../useNow.js';
import { liveFresh } from '../../../workflows/runHead.js';
import ContextListCard from '../../kit/ContextListCard.vue';
import UiButton from '../../kit/UiButton.vue';
import UiCheckbox from '../../kit/UiCheckbox.vue';
import UiChip from '../../kit/UiChip.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiSearchField from '../../kit/UiSearchField.vue';
import RunDetail from './RunDetail.vue';
import RunSetup from './RunSetup.vue';

const store = useRunsStore();
const { runs, selectedRunId, setupWorkflowId, hostNote } = storeToRefs(store);
const areas = useAreasStore();
const { draw, geoImport } = storeToRefs(useDisplayStore());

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
const tone = computed(() => (active.value ? 'loading' : failedCount.value ? 'attention' : 'nominal'));
const toneText = computed(() => (active.value ? t('Running') : failedCount.value ? t('Some runs failed') : t('Done')));

// Runs kept from the last visit start hidden; the line under the count says so
// while any still is, and each such row is dimmed.
const keptHidden = (run) => Boolean(run.kept) && !run.artifactsShown;
const anyKeptHidden = computed(() => runs.value.some(keptHidden));
// The host's note puts its action inside the sentence where the action's
// words stand (Sign in), else after it.
const noteParts = computed(() => {
  const note = hostNote.value;
  const label = note?.action?.label;
  const at = label ? note.text.indexOf(label) : -1;
  if (at < 0) return note ? { before: note.text, after: '' } : null;
  return { before: note.text.slice(0, at), after: note.text.slice(at + label.length) };
});

// A passes run's line counts down to its next pass, by the second.
const hasPasses = computed(() => runs.value.some((run) => run.evidence.some((item) => item.window)));
const now = useNow(1000, () => hasPasses.value && !selectedRunId.value);
// LIVE goes LIVE_MINUTES after a run ran, so the rows check it now and then.
const clock = useNow(15_000, () => runs.value.some((run) => run.liveOn));
// Present only on a run whose drawn area changed since it ran.
function modifiedAttr(run) {
  return store.areaModified(run) ? 'true' : undefined;
}
// "Area modified, Run again" is a button of its own over the row's line, so
// pressing it runs again rather than opening the run; not while removing.
function againOnRow(run) {
  return !removing.value && store.areaModified(run);
}
// A run of the same workflow still going holds Run again, as on the card.
function busyWith(run) {
  return runs.value.some((other) => other.workflowId === run.workflowId && (other.status === 'queued' || other.status === 'running'));
}
function lineOf(run) {
  if (store.areaModified(run)) return t('Area modified, Run again');
  if (run.status === 'failed') return runText(runStatusText(run));
  const pass = run.status === 'succeeded' ? nextPassOf(run, now.value) : null;
  if (pass) {
    const when = countdownText(now.value, Date.parse(pass.window.from), Date.parse(pass.window.to));
    return t('Next pass {when}', { when });
  }
  return formatRunTime(new Date(runRanAt(run)).toISOString());
}

// Remove: a tick box on every row (a row click ticks it) and Select all /
// Deselect all; the trash icon asks first: how many go, and what leaves the
// map with them. A ticked run that is gone leaves the count. While searching,
// all of this works on the runs the search shows.
const removing = ref(false);
const ticked = ref(new Set());
// The ids the confirmation asks about, fixed when it opens; null when closed.
const askingIds = ref(null);
const { confirmTrigger, cancelButton, cancelConfirm } = useContextConfirmation(() => {
  askingIds.value = null;
});
const asking = computed(() => askingIds.value !== null);
const shownRuns = computed(() => (needle.value ? runs.value.filter(matchesRun) : runs.value));
const tickedIds = computed(() => shownRuns.value.map((run) => run.runId).filter((id) => ticked.value.has(id)));
const allTicked = computed(() => shownRuns.value.length > 0 && tickedIds.value.length === shownRuns.value.length);
function toggleAll() {
  const next = new Set(ticked.value);
  for (const run of shownRuns.value) {
    if (allTicked.value) next.delete(run.runId);
    else next.add(run.runId);
  }
  ticked.value = next;
}
function startRemoving() {
  removing.value = true;
  ticked.value = new Set();
  askingIds.value = null;
}
function stopRemoving() {
  removing.value = false;
  ticked.value = new Set();
  askingIds.value = null;
}
function setTick(runId, on) {
  const next = new Set(ticked.value);
  if (on) next.add(runId);
  else next.delete(runId);
  ticked.value = next;
}
watch(
  () => runs.value.length,
  (count) => {
    if (!count) stopRemoving();
  },
);
const going = computed(() => runs.value.filter((run) => askingIds.value?.includes(run.runId)));
const leavingMap = computed(() => [...new Set(going.value.filter((run) => run.liveOn).map((run) => translateKnown(run.title)))]);
const askText = computed(() => tn(going.value.length, 'Remove {n} run?', 'Remove {n} runs?', { n: formatNumber(going.value.length) }));
function confirmRemove() {
  for (const run of going.value) store.clear(run.runId);
  stopRemoving();
}

// Search: runs by name; above them, the first few areas it matches.
const AREAS_SHOWN = 5;
const query = ref('');
const needle = computed(() => query.value.trim().toLowerCase());
const matchesRun = (run) => runName(run).toLowerCase().includes(needle.value);
// Remove's question is about the runs ticked when it opened: a change of
// ticks or search asks again.
watch(
  () => tickedIds.value.join(' '),
  () => (askingIds.value = null),
);
const areaRows = (search) =>
  areaGroups({ marks: draw.value?.marks ?? [], files: geoImport.value?.files ?? [], query: search }).groups.flatMap((group) => group.rows);
const foundAreas = computed(() => (needle.value ? areaRows(needle.value) : []));
// Every area by id, for the run rows' links: a removed area has none.
const areaIndex = computed(() => new Map(areaRows('').map((row) => [row.id, row])));
const areaOf = (run) => areaIndex.value.get(runAreaId(run)) ?? null;
const swatch = (color) => DRAW_COLOR_CSS[color] ?? color ?? undefined;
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
    :filter="needle ? matchesRun : null"
    :query="needle"
    :force-open="Boolean(needle)"
    :row-button="false"
    :selected="selectedRunId"
    :back-title="t('All runs')"
    @select="(run) => store.openRun(run.runId)"
    @back="store.select(null)"
  >
    <template #filter>
      <UiSearchField v-if="runs.length" v-model="query" class="workflow-runs__search" data-runs-search :label="t('Search runs and areas')" :placeholder="t('Search runs and areas')" autocomplete="off" spellcheck="false" :clear-label="t('Clear search')" />
      <section v-if="foundAreas.length" class="workflow-runs__areas" data-runs-areas>
        <h5 class="nearby-lists__head">{{ t('Areas · {n}', { n: formatNumber(foundAreas.length) }) }}</h5>
        <ul>
          <li v-for="area in foundAreas.slice(0, AREAS_SHOWN)" :key="area.id">
            <UiButton class="workflow-runs__area" data-runs-area :style="{ '--area-color': swatch(area.color) }" @click="areas.openArea(area.id)">
              <UiIcon class="workflow-runs__area-icon" :name="area.icon" :size="16" />
              <span class="nearby-lists__name">{{ area.name }}</span>
            </UiButton>
          </li>
        </ul>
      </section>
      <!-- The host's note shows with no run too: every saved run may have
           failed to come back. -->
      <div v-if="runs.length || hostNote" class="workflow-runs__tools">
        <template v-if="runs.length">
          <div v-if="!removing" class="workflow-runs__summary">
            <span data-runs-summary>{{ tn(runs.length, '{n} run', '{n} runs', { n: formatNumber(runs.length) }) }}</span>
            <UiButton variant="action" class="workflow-runs__icon-button" data-runs-action="remove" :label="t('Remove')" @click="startRemoving"><UiIcon name="delete" :size="null" /></UiButton>
          </div>
          <div v-else class="workflow-runs__summary workflow-runs__selecting" data-runs-selecting>
            <span class="workflow-runs__selected" data-runs-selected>{{ tn(tickedIds.length, '{count} of {total} selected', '{count} of {total} selected', { count: formatNumber(tickedIds.length), total: formatNumber(shownRuns.length) }) }}</span>
            <template v-if="!asking">
              <UiButton variant="action" data-runs-action="select-all" :disabled="!shownRuns.length" @click="toggleAll">{{ allTicked ? t('Deselect all') : t('Select all') }}</UiButton>
              <UiButton variant="action" tone="danger" class="workflow-runs__icon-button" ref="confirmTrigger" data-runs-action="remove-ticked" :label="t('Remove')" :disabled="!tickedIds.length" @click="askingIds = [...tickedIds]"><UiIcon name="delete" :size="null" /></UiButton>
              <UiButton variant="action" data-runs-action="cancel" @click="stopRemoving">{{ t('Cancel') }}</UiButton>
            </template>
          </div>
        </template>
        <p v-if="anyKeptHidden" class="workflow-runs__note" data-runs-kept>{{ t('From your last visit · hidden until you open one') }}</p>
        <p v-if="hostNote" class="workflow-runs__note" data-runs-note>{{ noteParts.before }}<UiButton v-if="hostNote.action" class="workflow-runs__note-action" data-runs-note-action @click="hostNote.action.run()">{{ hostNote.action.label }}</UiButton>{{ noteParts.after }}</p>
        <div v-if="removing && asking" class="workflow-runs__confirm" role="alertdialog" data-owns-escape @keydown.esc.stop.prevent="cancelConfirm" data-runs-confirm :aria-label="t('Remove')">
          <span class="workflow-runs__ask" data-runs-ask>{{ askText }} <template v-for="name in leavingMap" :key="name">{{ t('{name} leaves the map.', { name }) }} </template>{{ t('Drawn areas stay.') }}</span>
          <UiButton variant="action" tone="danger" data-runs-action="confirm-remove" @click="confirmRemove">{{ t('Remove') }}</UiButton>
          <UiButton variant="action" ref="cancelButton" data-runs-action="keep" @click="cancelConfirm">{{ t('Cancel') }}</UiButton>
        </div>
      </div>
    </template>
    <template #row="{ item, select }">
      <div class="workflow-runs__row" :class="{ 'workflow-runs__row--modified': againOnRow(item), 'workflow-runs__row--kept': keptHidden(item) }">
        <UiCheckbox v-if="removing" class="workflow-runs__tick" :model-value="ticked.has(item.runId)" :input-attrs="{ 'data-run-tick': item.runId, 'aria-label': t('Select {name}', { name: runName(item) }) }" @update:model-value="(on) => setTick(item.runId, on)" />
        <UiButton class="workflow-runs__open" data-run-open data-list-primary @click="removing ? setTick(item.runId, !ticked.has(item.runId)) : select()">
          <UiIcon v-if="!removing" class="workflow-runs__status" :name="statusIcon(item.status)" :size="16" />
          <span class="workflow-runs__text">
            <span class="workflow-runs__name">
              <span class="nearby-lists__name" :title="runText(runStatusText(item))">{{ runName(item) }}</span>
              <UiChip v-if="liveFresh(item, clock)" selected class="workflow-runs__live" data-run-live>{{ t('Live') }}</UiChip>
            </span>
            <span class="nearby-lists__meta workflow-runs__line" data-run-line :data-modified="modifiedAttr(item)" :data-status="item.status">{{ lineOf(item) }}</span>
          </span>
        </UiButton>
        <UiButton v-if="againOnRow(item)" class="workflow-runs__again" data-run-action="again-area" :disabled="busyWith(item)" @click="store.runAgain(item.runId)">{{ t('Area modified, Run again') }}</UiButton>
        <UiButton v-if="areaOf(item)" class="run-place-link" :style="{ '--area-color': swatch(areaOf(item).color) }" :title="t('Open {name}', { name: areaOf(item).name })" @click="areas.openArea(areaOf(item).id)">{{ areaOf(item).name }}</UiButton>
      </div>
    </template>
    <template #detail="{ item, close }"><RunDetail v-if="item" :run="item" @close="close" /></template>
    <template #empty>{{ t('No runs yet.') }}</template>
    <template #no-matches>{{ t('No matching runs') }}</template>
  </ContextListCard>
</template>
