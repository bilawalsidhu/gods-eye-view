<script setup>
// One run: "‹ All runs" back to the list with when it ran on the same line
// (LIVE before it for LIVE_MINUTES while it holds the map), its name
// (Rename), a line of where, how big and its head settings, its state, the
// notes that change the answer (`tone: 'warning'`), and "Area modified, Run
// again" when its drawn area changed since. Its actions share the width
// under the name, each an icon over its word: Run again, Edit, Hide (on
// map) and Remove; Cancel takes Run again's place while it runs. A live workflow's run (registry.js `live`)
// shows its own panel under them; Hide lets go of the map and Show takes it
// again. A tool run shows a passes list's next pass, then the evidence it
// found, each item with Fly to, Open, Path (its
// track drawn with the run's overlays) and Image (that pass's picture in
// Recent Imagery) where it has them, under a heading per section (a passes
// list's coming up and recent). Within a section, a constellation's items
// fold into its first, whose row ends in the constellation's toggle;
// opened, the others follow as rows of their own, each marked with its
// name. Every item starts at the same edge. A passes run laid out as a
// list (`layout: 'passList'`) shows RunPassList in place of the card and
// the evidence. At the foot, the Steps row
// folds when it ran and where, its settings, the notes that only explain
// the answer, and its steps. All of it reads the run's record; nothing here
// calls the workflow again.
import { computed, nextTick, ref, watch } from 'vue';
import { formatNumber, t, tn } from '../../../i18n/index.js';
import { formatRunTime, keptLineOf, nextPassOf, rerunFailureText, runName, runRanAt, runSettingsText, runStatusText, runText, scopeLabel } from '../../../workflows/runText.js';
import { placeOf } from '../../../workflows/place.js';
import { RUN_TOWN_REACH, liveFresh, runHeadLine, scopeCentre } from '../../../workflows/runHead.js';
import { nearestCity } from '../../../data/wikidataCities.js';
import { useRunsStore } from '../../stores/runs.js';
import { countdownText } from '../../contextTime.js';
import { useNow } from '../../useNow.js';
import UiToggle from '../../kit/UiToggle.vue';
import UiButton from '../../kit/UiButton.vue';
import UiChip from '../../kit/UiChip.vue';
import UiIcon from '../../kit/UiIcon.vue';
import RunPassList from './RunPassList.vue';

const props = defineProps({ run: { type: Object, required: true } });
const emit = defineEmits(['close']);
const store = useRunsStore();

const active = computed(() => props.run.status === 'queued' || props.run.status === 'running');
const def = computed(() => store.workflows.find((item) => item.workflowId === props.run.workflowId) ?? null);
const live = computed(() => (props.run.live ? def.value?.live ?? null : null));
const place = computed(() => (live.value ? placeOf(props.run.resolvedInput.scope) : null));
// A Run again that failed says why above the earlier result it left shown.
const rerunFailure = computed(() => rerunFailureText(props.run));
// The status line's tone: failed while a Run again failure shows.
const tone = computed(() => (rerunFailure.value ? 'failed' : props.run.status));
// A run that succeeded without a summary (Recent imagery: its head line
// says where) shows no status line rather than "Done"; screen readers still
// hear "Done" from the status region, which stays mounted.
const status = computed(() =>
  rerunFailure.value || (props.run.status === 'succeeded' && !props.run.summary ? '' : runText(runStatusText(props.run))),
);
const spokenStatus = computed(() => status.value || (props.run.status === 'succeeded' ? t('Done') : ''));
const hasOverlays = computed(() => props.run.mapArtifacts.length > 0);
const busy = computed(() =>
  store.runs.some(
    (other) => other.workflowId === props.run.workflowId && (other.status === 'queued' || other.status === 'running'),
  ),
);
const name = computed(() => runName(props.run));
const placeText = computed(() => (props.run.placeName ? runText(props.run.placeName) : scopeLabel(props.run.resolvedInput.scope)));
const settingsText = computed(() => runSettingsText(def.value, props.run.resolvedInput.params));
// Notes that change the answer stay on top; the rest explain it, in the Steps row.
const warnings = computed(() => props.run.fallbacks.filter((note) => note?.tone === 'warning'));
const notes = computed(() => props.run.fallbacks.filter((note) => note?.tone !== 'warning'));
// The head: when it ran, LIVE while it is fresh, and the line under the name.
const ranText = computed(() => formatRunTime(new Date(runRanAt(props.run)).toISOString()));
const clock = useNow(15_000, () => Boolean(props.run.liveOn));
// A run kept from an earlier visit is not live, whatever its workflow is.
const fresh = computed(() => !props.run.kept && liveFresh(props.run, clock.value));
// The town of the run's place from the bundled city index (RUN_TOWN_REACH);
// no town in reach: the line shows the coordinates.
const city = ref(null);
watch(
  () => scopeCentre(props.run.resolvedInput.scope),
  (centre, _old, onCleanup) => {
    city.value = null;
    if (!centre) return;
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    nearestCity(centre.lat, centre.lon, RUN_TOWN_REACH)
      .then((found) => {
        if (!stale) city.value = found?.name ?? null;
      })
      .catch(() => {});
  },
  { immediate: true, deep: true },
);
const headLine = computed(() =>
  runHeadLine({ scope: props.run.resolvedInput.scope, def: def.value, params: props.run.resolvedInput.params, city: city.value }),
);
const modified = computed(() => store.areaModified(props.run));
// On the map: a live run while it holds it, a tool run (or a kept live run,
// which is drawn from its kept result) while its overlays show.
const onMap = computed(() => (props.run.live && !props.run.kept ? Boolean(props.run.liveOn) : Boolean(props.run.artifactsShown)));
const mapToggle = computed(() => (props.run.live ? live.value?.mapToggle !== false : hasOverlays.value));

// Rename in place: Enter keeps the name, Esc or leaving the field does not.
const renaming = ref(false);
const draft = ref('');
const field = ref(null);
async function startRename() {
  draft.value = name.value;
  renaming.value = true;
  await nextTick();
  field.value?.focus();
  field.value?.select();
}
function saveRename() {
  if (!renaming.value) return;
  renaming.value = false;
  const next = draft.value.trim();
  // The default name typed back gives the run its default again, which
  // follows its drawn shape's renames.
  const fallback = runName({ ...props.run, name: null });
  store.rename(props.run.runId, next === fallback ? '' : next);
}
function onRenameKey(event) {
  // Enter that picks an IME conversion is not the end of the name.
  if (event.isComposing) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    saveRename();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    renaming.value = false;
  }
}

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

// A passes run laid out as a list has its own card, window and rows.
const passList = computed(() => props.run.layout === 'passList');
// A passes run's next pass, for the card above the list.
const nextPass = computed(() =>
  props.run.status === 'succeeded' && !passList.value ? nextPassOf(props.run, now.value) : null,
);
</script>

<template>
  <div class="run-detail" :data-run="run.runId" :data-status="run.status">
    <div class="run-detail__label-line">
      <UiButton class="run-detail__back" data-run-action="back" data-list-back @click="emit('close')"><UiIcon name="chevron_left" :size="null" />{{ t('All runs') }}</UiButton>
      <span class="run-detail__ran" data-run-when>
        <UiChip v-if="fresh" selected class="run-detail__live" data-run-live>{{ t('Live') }}</UiChip>
        <span v-if="fresh" aria-hidden="true">·</span>
        <span dir="ltr">{{ ranText }}</span>
      </span>
    </div>
    <div class="run-detail__head-row">
      <div v-if="renaming" class="run-detail__rename">
        <input ref="field" v-model="draft" type="text" spellcheck="false" :aria-label="t('Run name')" @keydown="onRenameKey" @blur="renaming = false" />
      </div>
      <div v-else class="run-detail__name">
        <h4 class="run-detail__title">{{ name }}</h4>
        <UiButton variant="icon" class="run-detail__rename-button" data-run-action="rename" :label="t('Rename this run')" @click="startRename"><UiIcon name="edit" :size="14" /></UiButton>
      </div>
      <p v-if="headLine" class="run-detail__place" data-run-place>{{ headLine }}</p>
      <p v-if="run.kept" class="run-detail__kept" data-run-kept>{{ keptLineOf(run) }}</p>
      <div class="run-detail__actions">
        <UiButton v-if="active" class="run-detail__action" data-run-action="cancel" @click="store.cancel(run.runId)"><UiIcon name="cancel" :size="18" /><span class="run-detail__caption">{{ t('Cancel') }}</span></UiButton>
        <UiButton v-else class="run-detail__action" data-run-action="again" :disabled="busy" @click="store.runAgain(run.runId)"><UiIcon name="refresh" :size="18" /><span class="run-detail__caption">{{ t('Run again') }}</span></UiButton>
        <UiButton class="run-detail__action" data-run-action="edit" @click="store.editRun(run.runId, placeText)"><UiIcon name="tune" :size="18" /><span class="run-detail__caption">{{ t('Edit') }}</span></UiButton>
        <label v-if="mapToggle" class="run-detail__visibility">
          <UiToggle data-run-action="overlays" :disabled="run.live && active" :pressed="onMap" :label="t('Show on map')" @click="store.toggleOnMap(run.runId)" />
          <span class="run-detail__caption">{{ t('Show on map') }}</span>
        </label>
        <UiButton class="run-detail__action" data-run-action="clear" @click="store.clear(run.runId)"><UiIcon name="delete" :size="18" /><span class="run-detail__caption">{{ t('Remove') }}</span></UiButton>
      </div>
    </div>
    <UiButton v-if="modified" class="run-detail__modified" data-run-action="again-area" :disabled="busy || active" @click="store.runAgain(run.runId)"><UiIcon name="warning" :size="14" />{{ t('Area modified, Run again') }}</UiButton>
    <p class="run-detail__status" :class="{ 'run-detail__status--spoken': !status }" role="status" aria-live="polite" :data-status="tone">
      {{ spokenStatus }}
    </p>
    <ul v-if="warnings.length" class="run-detail__warnings" data-run-warnings :aria-label="t('Notes')">
      <li v-for="(note, index) in warnings" :key="index"><UiIcon name="warning" :size="14" /><span class="run-detail__note">{{ runText(note) }}</span></li>
    </ul>
    <component :is="live.panel" v-if="live" :run="run" :place="place" />
    <template v-else>
    <section v-if="nextPass" class="run-detail__next" data-run-next-pass :aria-label="t('Next pass')">
      <h5 class="run-detail__section">{{ t('Next pass') }}</h5>
      <p class="run-detail__next-head">
        <span class="run-detail__label">{{ runText(nextPass.label) }}</span> · <span class="run-detail__countdown" :class="{ 'run-detail__countdown--now': upNow(nextPass) }">{{ countdownOf(nextPass) }}</span>
      </p>
      <p class="run-detail__meta"><span v-if="nextPass.time" dir="ltr">{{ formatRunTime(nextPass.time) }}</span><template v-if="nextPass.time && nextPass.detail"> · </template>{{ runText(nextPass.detail) }}</p>
    </section>
    <RunPassList v-if="passList" :run="run" />
    <template v-for="group in passList ? [] : groups" :key="group.key">
    <h5 v-if="group.heading" class="run-detail__section" :data-section="group.key">{{ group.heading }}</h5>
    <ul class="run-detail__evidence" :data-section="group.key || undefined" :aria-label="group.heading || t('Found')">
      <template v-for="cluster in group.clusters" :key="cluster.key">
      <li
        v-for="({ item, index }, position) in shownEntries(group, cluster)"
        :key="index"
        :id="position ? `run-evidence-${index}` : undefined"
        class="run-detail__item"
        :data-run-group="cluster.name || undefined"
      >
        <span class="run-detail__head"
          ><span class="run-detail__label">{{ runText(item.label) }}</span
          ><UiButton
            v-if="folds(cluster) && position === 0"
            variant="chip"
            size="compact"
            class="run-detail__cluster-toggle"
            :class="{ 'ui-chip--selected': isOpen(group, cluster) }"
            data-run-action="group"
            :data-run-group="cluster.name"
            :aria-expanded="String(isOpen(group, cluster))"
            :aria-controls="isOpen(group, cluster) ? cluster.entries.slice(1).map(entry => `run-evidence-${entry.index}`).join(' ') : undefined"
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
    </template>
    <details class="run-detail__steps-row" data-run-about>
      <summary><span class="run-detail__steps-title">{{ t('Steps') }}</span><span class="run-detail__steps-open" aria-hidden="true"><UiIcon name="chevron_right" :size="14" /></span></summary>
      <div class="run-detail__about-body">
        <p class="run-detail__about-line"><span class="run-detail__about-label">{{ t('Ran') }}</span> <span dir="ltr">{{ ranText }}</span> · {{ placeText }}</p>
        <p v-if="settingsText" class="run-detail__about-line"><span class="run-detail__about-label">{{ t('Settings') }}</span> {{ settingsText }}</p>
        <ul v-if="notes.length" class="run-detail__notes" :aria-label="t('Notes')">
          <li v-for="(note, index) in notes" :key="index"><UiIcon name="info" :size="14" /><span class="run-detail__note">{{ runText(note) }}</span></li>
        </ul>
        <ol v-if="run.steps.length" class="run-detail__steps">
          <li v-for="(step, index) in run.steps" :key="index" :data-status="step.status">{{ runText(step.label) }}</li>
        </ol>
      </div>
    </details>
  </div>
</template>
