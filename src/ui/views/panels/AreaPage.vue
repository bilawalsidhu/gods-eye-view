<script setup>
// One area's page in Context ▸ Areas: back to the list, its name and what
// it is (a drawn shape, or which feature of which file), the workflows that
// run on it, Zoom, Copy as GeoJSON, and the runs made on it. A drawn shape
// keeps its own controls (DrawnShapeControls: name, colour, hide, remove);
// an imported feature hides with its file, from the list.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { formatNumber, t, translateKnown } from '../../../i18n/index.js';
import { runName, runStatusText, runText } from '../../../workflows/runText.js';
import { areaById, areaGeoJson, areaRuns, areaSizeText, featureName, importedScopeOf } from '../../areaList.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import { useAreasStore } from '../../stores/areas.js';
import { useDisplayStore } from '../../stores/display.js';
import { useRunsStore } from '../../stores/runs.js';
import { useEntityCardStore } from '../../stores/entityCard.js';
import { usePinnedStore } from '../../stores/pinned.js';
import { openDrawnShapeCard } from '../../drawnShapeCards.js';
import DrawnShapeControls from './DrawnShapeControls.vue';
import DrawnShapeWorkflows from './DrawnShapeWorkflows.vue';

const props = defineProps({ areaId: { type: String, required: true } });
const display = useDisplayStore();
const { draw, geoImport } = storeToRefs(display);
const areas = useAreasStore();
const store = useRunsStore();
const { runs, workflows, scopeOptions } = storeToRefs(store);

// A drawn shape's run place carries its outline (Copy). The places are
// published again whenever one changes, so the list is read on each.
const area = computed(() => {
  void scopeOptions.value;
  return areaById(props.areaId, {
    marks: draw.value?.marks ?? [],
    files: geoImport.value?.files ?? [],
    scopes: store.placeScopes(),
  });
});
const drawn = computed(() => area.value?.source === 'drawn');
const title = computed(() =>
  drawn.value ? area.value.mark.title : area.value ? featureName(area.value.feature) : '',
);
const KIND_WORDS = { area: 'area', line: 'line', point: 'point', polygon: 'polygon' };
const subtitle = computed(() => {
  const found = area.value;
  if (!found) return '';
  const size = areaSizeText(found);
  if (drawn.value)
    return [t('Drawn'), t(KIND_WORDS[found.mark.kind] ?? 'area'), size].filter(Boolean).join(' · ');
  const features = found.file.features ?? [];
  return [
    found.fileName,
    t('feature {i} of {n}', {
      i: formatNumber(features.indexOf(found.feature) + 1),
      n: formatNumber(features.length),
    }),
    t(KIND_WORDS[found.feature.kind] ?? 'polygon'),
    size,
  ]
    .filter(Boolean)
    .join(' · ');
});

// An imported feature's place for a run, and the workflows that fit it.
const scope = computed(() => (drawn.value || !area.value ? null : importedScopeOf(area.value.feature)));
const fitting = computed(() => {
  void workflows.value;
  return store.workflowsForScope(scope.value);
});
function runWorkflow(def) {
  store.openSetup(def.workflowId, {
    place: { scope: scope.value, label: title.value, detail: areaSizeText(area.value) ?? '' },
  });
}

function zoom() {
  const found = area.value;
  if (!found) return;
  if (drawn.value) display.act('flyToDrawMark', found.mark.id);
  else display.act('flyToGeoImportFeature', found.file.id, found.feature.index);
}

const geojson = computed(() => areaGeoJson(area.value));
const copyNote = computed(() => {
  if (geojson.value) return '';
  return drawn.value && area.value.mark.hidden
    ? t('Show the shape on the map to copy it')
    : t('This shape crosses the date line');
});
const copied = ref(false);
watch(() => props.areaId, () => (copied.value = false));
async function copy() {
  if (!geojson.value) return;
  try {
    await globalThis.navigator?.clipboard?.writeText(JSON.stringify(geojson.value));
    copied.value = true;
  } catch {
    copied.value = false;
  }
}

// A drawn shape's card on Inspect: what is inside it now, its figures.
const cards = useEntityCardStore();
const pinned = usePinnedStore();
function inside() {
  if (drawn.value) openDrawnShapeCard(area.value.mark, { cards, pinned });
}

// An imported area shows thick and filled on the map while its page shows;
// a drawn one has the annotation engine's own selection look.
watch(
  () => (drawn.value || !area.value ? null : [area.value.file.id, area.value.feature.index]),
  (open, before) => {
    if (open && before && open[0] === before[0] && open[1] === before[1]) return;
    if (open) display.act('highlightGeoImportFeature', open[0], open[1]);
    else if (before) display.act('highlightGeoImportFeature', null);
  },
  { immediate: true },
);
onBeforeUnmount(() => display.act('highlightGeoImportFeature', null));

const here = computed(() => areaRuns(props.areaId, runs.value));
function openRun(run) {
  store.openRun(run.runId);
  store.show();
}
</script>

<template>
  <div v-if="area" class="area-page" :data-area-page="areaId">
    <UiButton class="context-list-card__back area-page__back" data-area-back @click="areas.closeArea()"><span aria-hidden="true">‹</span> {{ t('All areas') }}</UiButton>
    <h3 class="area-page__title" data-area-title>{{ title }}</h3>
    <p class="area-page__subtitle" data-area-subtitle>{{ subtitle }}</p>
    <div class="area-page__actions">
      <UiButton variant="action" data-area-action="zoom" @click="zoom"><UiIcon name="my_location" :size="null" />{{ t('Zoom') }}</UiButton>
      <UiButton v-if="drawn" variant="action" data-area-action="inside" @click="inside"><UiIcon name="travel_explore" :size="null" />{{ t("What's inside") }}</UiButton>
      <UiButton variant="action" data-area-action="copy" :disabled="!geojson" @click="copy"><UiIcon name="content_copy" :size="null" />{{ t('Copy GeoJSON') }}</UiButton>
      <span v-if="copied" class="area-page__note" data-area-copied role="status">{{ t('Copied') }}</span>
      <span v-else-if="copyNote" class="area-page__note" data-area-copy-note>{{ copyNote }}</span>
    </div>
    <template v-if="drawn">
      <DrawnShapeWorkflows :mark-id="area.mark.id" />
      <DrawnShapeControls :mark-id="area.mark.id" />
    </template>
    <section v-else-if="fitting.length" class="drawn-shape-workflows" :aria-label="t('Workflows')">
      <h4 class="drawn-shape-workflows__head">{{ t('Run a workflow here') }}</h4>
      <UiButton v-for="def in fitting" :key="def.workflowId" class="entity-card__action drawn-shape-workflows__run" :data-area-workflow="def.workflowId" :title="def.summary ? translateKnown(def.summary) : translateKnown(def.title)" @click="runWorkflow(def)">
        <UiIcon :name="def.icon ?? 'play_circle'" :size="null" />{{ translateKnown(def.title) }}
      </UiButton>
    </section>
    <section v-if="here.length" class="area-page__runs" :aria-label="t('Runs here')">
      <h4 class="drawn-shape-workflows__head" data-area-runs-head>{{ t('Runs here · {n}', { n: formatNumber(here.length) }) }}</h4>
      <ul class="area-page__run-list">
        <li v-for="run in here" :key="run.runId">
          <UiButton class="area-page__run" :data-area-run="run.runId" @click="openRun(run)">
            <span class="nearby-lists__name">{{ runName(run) }}</span>
            <span class="nearby-lists__meta">{{ runText(runStatusText(run)) }}</span>
          </UiButton>
        </li>
      </ul>
    </section>
  </div>
</template>
