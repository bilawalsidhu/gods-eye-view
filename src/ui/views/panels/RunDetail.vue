<script setup>
// One run: what it started from, its state, its notes and steps, and the
// evidence it found, each item with Fly to, Open, Path (its track drawn
// with the run's overlays) and Image (that pass's picture in Recent Imagery)
// where it has them, under a heading per section
// (a passes list's coming up and recent). Within a section, a
// constellation's items fold into its first, whose row ends in the
// constellation's toggle; opened, the others follow as rows of their own,
// each marked with its name. Every item starts at the same edge. All of it
// reads the run's record; nothing here calls the workflow again. A live
// workflow's run (registry.js `live`) shows its own panel instead, with Live
// while it holds the map, Edit and Remove.
import { computed, ref } from 'vue';
import { formatNumber, t, tn, translateKnown } from '../../../i18n/index.js';
import { formatRunTime, runStatusText, runText, scopeLabel } from '../../../workflows/runText.js';
import { placeOf } from '../../../workflows/place.js';
import { useRunsStore } from '../../stores/runs.js';
import { countdownText } from '../../contextTime.js';
import { useNow } from '../../useNow.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

const props = defineProps({ run: { type: Object, required: true } });
defineEmits(['close']);
const store = useRunsStore();

const active = computed(() => props.run.status === 'queued' || props.run.status === 'running');
const live = computed(() =>
  props.run.live ? store.workflows.find((def) => def.workflowId === props.run.workflowId)?.live ?? null : null,
);
const place = computed(() => (live.value ? placeOf(props.run.resolvedInput.scope) : null));
const status = computed(() => runText(runStatusText(props.run)));
const hasOverlays = computed(() => props.run.mapArtifacts.length > 0);
const busy = computed(() =>
  store.runs.some(
    (other) => other.workflowId === props.run.workflowId && (other.status === 'queued' || other.status === 'running'),
  ),
);

// Consecutive items of one section under its heading, and within it
// consecutive items of one constellation (`group`) as one cluster.
const groups = computed(() => {
  const list = [];
  props.run.evidence.forEach((item, index) => {
    const key = item.section ?? '';
    let group = list[list.length - 1];
    if (!group || group.key !== key) list.push((group = { key, entries: [], clusters: [] }));
    group.entries.push({ item, index });
    const name = typeof item.group === 'string' && item.group ? item.group : null;
    let cluster = group.clusters[group.clusters.length - 1];
    if (!cluster || !name || cluster.name !== name) group.clusters.push((cluster = { key: `${index}`, name, entries: [] }));
    cluster.entries.push({ item, index });
  });
  return list.map((group) => ({ ...group, heading: sectionHeading(group.key, group.entries.length) }));
});
// A constellation's cluster shows its first item until it is opened.
const opened = ref(new Set());
const clusterId = (group, cluster) => `${group.key}|${cluster.name}`;
const folds = (cluster) => Boolean(cluster.name) && cluster.entries.length > 1;
const isOpen = (group, cluster) => opened.value.has(clusterId(group, cluster));
function toggleCluster(group, cluster) {
  const next = new Set(opened.value);
  const id = clusterId(group, cluster);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  opened.value = next;
}
const shownEntries = (group, cluster) =>
  folds(cluster) && !isOpen(group, cluster) ? cluster.entries.slice(0, 1) : cluster.entries;
function sectionHeading(key, count) {
  const n = formatNumber(count);
  if (key === 'upcoming') return t('Coming up · {n}', { n });
  if (key === 'recent') return t('Recent · {n}', { n });
  return '';
}
const hasPath = (item) => Array.isArray(item.track) && item.track.length > 1;

// A pass counts down to its start, then what is left of it, by the second.
const hasWindows = computed(() => props.run.evidence.some((item) => item.window));
const now = useNow(1000, () => hasWindows.value);
const span = (item) => [Date.parse(item.window.from), Date.parse(item.window.to)];
const countdownOf = (item) => countdownText(now.value, ...span(item));
const upNow = (item) => {
  const [from, to] = span(item);
  return from <= now.value && now.value <= to;
};

function toggleOverlays() {
  if (props.run.artifactsShown) store.hideArtifacts(props.run.runId);
  else store.showArtifacts(props.run.runId);
}
// Setup again from this run's settings, to change one and run.
function setupAgain() {
  store.openSetup(props.run.workflowId, { params: props.run.resolvedInput.params });
}
// Setup on this run's own place and settings; its Run updates this run.
function edit() {
  const { workflowId, runId, resolvedInput } = props.run;
  store.openSetup(workflowId, {
    params: resolvedInput.params,
    place: { label: scopeLabel(resolvedInput.scope), scope: resolvedInput.scope },
    editRunId: runId,
  });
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
    <p class="run-detail__status" role="status" aria-live="polite" :data-status="run.status">
      <span v-if="run.liveOn" class="run-detail__live" data-run-live>{{ t('Live') }}</span>{{ status }}
    </p>
    <div v-if="live" class="run-detail__actions">
      <UiButton variant="action" size="compact" data-run-action="edit" @click="edit">{{ t('Edit') }}</UiButton>
      <UiButton variant="action" size="compact" data-run-action="clear" @click="store.clear(run.runId)">{{ t('Remove') }}</UiButton>
    </div>
    <component :is="live.panel" v-if="live" :run="run" :place="place" />
    <template v-else>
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
      <UiButton v-if="!active" variant="action" size="compact" data-run-action="setup" @click="setupAgain">{{ t('Setup') }}</UiButton>
      <UiButton variant="action" size="compact" data-run-action="clear" @click="store.clear(run.runId)">{{ t('Remove') }}</UiButton>
    </div>
    <ul v-if="run.fallbacks.length" class="run-detail__notes" :aria-label="t('Notes')">
      <li v-for="(note, index) in run.fallbacks" :key="index"><UiIcon name="info" :size="14" /><span class="run-detail__note">{{ runText(note) }}</span></li>
    </ul>
    <template v-for="group in groups" :key="group.key">
    <h5 v-if="group.heading" class="run-detail__section" :data-section="group.key">{{ group.heading }}</h5>
    <ul class="run-detail__evidence" :data-section="group.key || undefined" :aria-label="group.heading || t('Found')">
      <template v-for="cluster in group.clusters" :key="cluster.key">
      <li
        v-for="({ item, index }, position) in shownEntries(group, cluster)"
        :key="index"
        class="run-detail__item"
        :data-run-group="cluster.name || undefined"
      >
        <span class="run-detail__head"
          ><span class="run-detail__label">{{ runText(item.label) }}</span
          ><UiButton
            v-if="folds(cluster) && position === 0"
            class="run-detail__cluster-toggle"
            data-run-action="group"
            :data-run-group="cluster.name"
            :aria-expanded="String(isOpen(group, cluster))"
            :title="isOpen(group, cluster) ? t('Show only the first {name} satellite', { name: cluster.name }) : t('Show every {name} satellite', { name: cluster.name })"
            @click="toggleCluster(group, cluster)"
            ><UiIcon :name="isOpen(group, cluster) ? 'arrow_drop_down' : 'arrow_right'" :size="14" /><span class="run-detail__cluster-name">{{ cluster.name }}</span
            ><span class="run-detail__cluster-count">{{ tn(cluster.entries.length, '{n} satellites', '{n} satellites', { n: formatNumber(cluster.entries.length) }) }}</span></UiButton
          ><span v-else-if="folds(cluster)" class="run-detail__cluster-tag">{{ cluster.name }}</span></span
        >
        <span v-if="item.time" class="run-detail__meta run-detail__when"
          ><span dir="ltr">{{ formatRunTime(item.time) }}</span
          ><span v-if="item.window" class="run-detail__countdown" :class="{ 'run-detail__countdown--now': upNow(item) }">{{ countdownOf(item) }}</span></span
        >
        <span v-if="item.detail" class="run-detail__meta">{{ runText(item.detail) }}</span>
        <span class="run-detail__item-actions">
          <UiButton v-if="item.at" variant="action" size="compact" data-run-action="fly" :title="t('Fly to {name}', { name: runText(item.label) })" @click="store.flyTo(item.at)"><UiIcon name="near_me" :size="14" />{{ t('Fly to') }}</UiButton>
          <UiButton
            v-if="hasPath(item)"
            variant="action"
            size="compact"
            data-run-action="path"
            :pressed="run.pathShown === index && Boolean(run.artifactsShown)"
            :title="t('Show the path of {name}', { name: runText(item.label) })"
            @click="store.showPath(run.runId, index)"
            ><UiIcon name="timeline" :size="14" />{{ t('Path') }}</UiButton
          >
          <UiButton
            v-if="item.imagery"
            variant="action"
            size="compact"
            data-run-action="imagery"
            :title="t('Show the image {name} took on {day} in Recent Imagery', { name: runText(item.label), day: item.imagery.day })"
            @click="store.showImagery(run.runId, index)"
            ><UiIcon name="satellite_alt" :size="14" />{{ t('Image') }}</UiButton
          >
          <UiButton v-if="item.open" variant="action" size="compact" data-run-action="open" :title="t('Open {name}', { name: runText(item.label) })" @click="store.open(item.open)"><UiIcon name="open_in_new" :size="14" />{{ t('Open') }}</UiButton>
        </span>
      </li>
      </template>
    </ul>
    </template>
    <details v-if="run.steps.length" class="run-detail__steps">
      <summary>{{ t('Steps') }}</summary>
      <ol>
        <li v-for="(step, index) in run.steps" :key="index" :data-status="step.status">{{ runText(step.label) }}</li>
      </ol>
    </details>
    </template>
  </div>
</template>
