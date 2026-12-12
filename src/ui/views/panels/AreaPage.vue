<script setup>
// One area's page in Context ▸ Areas: back to the list, its name and what
// it is (a drawn shape, or which feature of which file), Run a workflow here
// (a menu of the workflows that run on it), then Zoom and Copy as GeoJSON on
// one row, and the runs made on it. A drawn shape's name row carries its
// colour and Rename, Hide and Remove as small icons; an application's own
// actions on it follow (DrawnShapeControls). An imported feature has Hide in
// the row, and hides with its file.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { formatNumber, msg, t, translateKnown } from '../../../i18n/index.js';
import { runName, runStatusText, runText } from '../../../workflows/runText.js';
import { DRAW_COLOR_CSS } from '../../../annotations/drawMarks.js';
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
import ColorBubble from './ColorBubble.vue';
import { drawMarkNaming } from '../../drawMarkNaming.js';

const props = defineProps({ areaId: { type: String, required: true } });
const display = useDisplayStore();
const { draw, geoImport } = storeToRefs(display);
const areas = useAreasStore();
const store = useRunsStore();
const { runs, workflows, scopeOptions } = storeToRefs(store);

const area = computed(() =>
  areaById(props.areaId, {
    marks: draw.value?.marks ?? [],
    files: geoImport.value?.files ?? [],
  }),
);
const drawn = computed(() => area.value?.source === 'drawn');
const title = computed(() =>
  drawn.value ? area.value.mark.title : area.value ? featureName(area.value.feature) : '',
);
// What a shape is, in the words an imported feature's kind uses: a drawn
// area is a polygon, as a file's is.
const KIND_WORDS = {
  area: msg('polygon'),
  line: msg('line'),
  point: msg('point'),
  polygon: msg('polygon'),
};
const kindWord = (kind) => t(KIND_WORDS[kind] ?? KIND_WORDS.polygon);
const color = computed(() => {
  const found = area.value;
  if (!found) return null;
  return drawn.value ? (DRAW_COLOR_CSS[found.mark.color] ?? null) : (found.file.color ?? null);
});
const subtitle = computed(() => {
  const found = area.value;
  if (!found) return '';
  const size = areaSizeText(found);
  if (drawn.value) return [t('Drawn'), kindWord(found.mark.kind), size].filter(Boolean).join(' · ');
  const features = found.file.features ?? [];
  return [
    found.fileName,
    t('feature {i} of {n}', {
      i: formatNumber(features.indexOf(found.feature) + 1),
      n: formatNumber(features.length),
    }),
    kindWord(found.feature.kind),
    size,
  ]
    .filter(Boolean)
    .join(' · ');
});

// Run a workflow here: the workflows that fit this place, as a menu under
// the lead button. A drawn shape's place is its mark, an imported
// feature's its outline.
const scope = computed(() => (drawn.value || !area.value ? null : importedScopeOf(area.value.feature)));
const fitting = computed(() => {
  void workflows.value;
  void scopeOptions.value;
  if (!area.value) return [];
  return drawn.value ? store.workflowsForMark(area.value.mark.id) : store.workflowsForScope(scope.value);
});
const menuOpen = ref(false);
watch(() => props.areaId, () => (menuOpen.value = false));
function runWorkflow(def) {
  menuOpen.value = false;
  if (drawn.value) {
    store.openSetup(def.workflowId, { markId: area.value.mark.id });
    return;
  }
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

// Hide: a drawn shape on its own; an imported feature with its whole file.
const hidden = computed(() =>
  drawn.value ? Boolean(area.value.mark.hidden) : area.value ? !area.value.file.visible : false,
);
const hideTitle = computed(() => {
  const found = area.value;
  if (!found) return '';
  if (drawn.value) return found.mark.labels?.toggle ?? '';
  const name = found.fileName;
  return hidden.value ? t('Show {name}', { name }) : t('Hide {name}', { name });
});
function toggleHidden() {
  const found = area.value;
  if (!found) return;
  if (drawn.value) display.act('toggleDrawMark', found.mark.id);
  else display.act('toggleGeoImport', found.file.id);
}

// A drawn shape's name row: its colour, then Rename, Hide and Remove as small
// icons. Rename turns the name into a field: Enter or leaving it keeps the
// new name, Esc keeps the old one; focus goes back to Rename.
const markRow = (id) => (draw.value?.marks ?? []).find((entry) => entry.id === id);
const naming = drawMarkNaming(display, markRow);
const renaming = ref(false);
const renameField = ref(null);
const renameButton = ref(null);
async function startRename() {
  renaming.value = true;
  await nextTick();
  renameField.value?.focus();
  renameField.value?.select();
}
async function finishRename(input, keep) {
  if (!renaming.value) return;
  renaming.value = false;
  if (keep && input && area.value?.mark) naming.commit(area.value.mark, input);
  await nextTick();
  renameButton.value?.$el?.focus();
}
function onRenameKey(event) {
  // Enter that picks an IME conversion is not the end of the name.
  if (event.isComposing) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    finishRename(event.currentTarget, true);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    finishRename(null, false);
  }
}
function recolor(color) {
  const mark = area.value?.mark;
  if (mark && color !== mark.color) display.act('recolorDrawMark', mark.id, color);
}

// Copy as GeoJSON. Only a drawn shape across ±180° has nothing to copy.
const geojson = computed(() => areaGeoJson(area.value));
const copyNote = computed(() =>
  !geojson.value && drawn.value && area.value.mark.crossesDateLine
    ? t('This shape crosses the date line')
    : '',
);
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

// A drawn shape's card on Inspect: its figures and what is near it.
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
    <div class="area-page__title-row" data-area-title-row>
      <ColorBubble v-if="drawn" :id="`area-page-colors-${area.mark.id}`" class="area-page__swatch" data-control="swatch" align="start" :label="area.mark.labels?.swatch" :colors-label="area.mark.labels?.colors" :model-value="area.mark.color" @update:model-value="recolor" />
      <input v-if="drawn && renaming" ref="renameField" type="text" class="area-page__rename" data-area-rename data-owns-escape maxlength="120" autocomplete="off" spellcheck="false" :value="area.mark.name" :placeholder="area.mark.placeholder" :aria-label="area.mark.labels?.name || t('Name')" @keydown="onRenameKey" @focusout="finishRename($event.currentTarget, true)" />
      <h3 v-else class="area-page__title" data-area-title>{{ title }}</h3>
      <template v-if="drawn">
        <UiButton ref="renameButton" variant="action" class="area-page__icon-button" data-area-action="rename" :label="t('Rename')" @click="startRename"><UiIcon name="edit" :size="null" /></UiButton>
        <UiButton variant="action" class="area-page__icon-button" data-area-action="hide" :label="hidden ? t('Show') : t('Hide')" :title="hideTitle" @click="toggleHidden"><UiIcon :name="hidden ? 'visibility' : 'visibility_off'" :size="null" /></UiButton>
        <UiButton variant="action" tone="danger" class="area-page__icon-button" data-area-action="remove" :label="t('Remove')" :title="area.mark.labels?.remove" @click="display.act('removeDrawMark', area.mark.id)"><UiIcon name="delete" :size="null" /></UiButton>
      </template>
    </div>
    <p class="area-page__subtitle" data-area-subtitle><span v-if="color && !drawn" class="area-page__color" data-area-color :style="{ background: color }" aria-hidden="true"></span>{{ subtitle }}</p>
    <div class="area-page__lead">
      <UiButton v-if="fitting.length" class="entity-card__action entity-card__action--primary area-page__run-menu" data-area-run-menu :aria-expanded="String(menuOpen)" :aria-controls="`area-workflows-${areaId}`" @click="menuOpen = !menuOpen">
        <UiIcon name="play_arrow" :size="null" />{{ t('Run a workflow here') }}<UiIcon class="area-page__caret" name="arrow_drop_down" :size="null" />
      </UiButton>
      <div v-if="menuOpen && fitting.length" :id="`area-workflows-${areaId}`" class="area-page__menu" role="group" :aria-label="t('Workflows')">
        <UiButton v-for="def in fitting" :key="def.workflowId" class="entity-card__action area-page__menu-item" :data-area-workflow="def.workflowId" :title="def.summary ? translateKnown(def.summary) : translateKnown(def.title)" @click="runWorkflow(def)">
          <UiIcon :name="def.icon ?? 'play_circle'" :size="null" />{{ translateKnown(def.title) }}
        </UiButton>
      </div>
      <div class="entity-card__action-row area-page__actions" data-area-actions>
        <UiButton class="entity-card__action" data-area-action="zoom" @click="zoom"><UiIcon name="my_location" :size="null" />{{ t('Zoom') }}</UiButton>
        <UiButton v-if="!drawn" class="entity-card__action" data-area-action="hide" :title="hideTitle" @click="toggleHidden"><UiIcon :name="hidden ? 'visibility' : 'visibility_off'" :size="null" />{{ hidden ? t('Show') : t('Hide') }}</UiButton>
        <UiButton class="entity-card__action" data-area-action="copy" :title="t('Copy as GeoJSON')" :disabled="!geojson" @click="copy"><UiIcon name="content_copy" :size="null" />{{ t('Copy') }}</UiButton>
      </div>
      <p v-if="copied" class="area-page__note" data-area-copied role="status">{{ t('Copied') }}</p>
      <p v-else-if="copyNote" class="area-page__note" data-area-copy-note>{{ copyNote }}</p>
    </div>
    <template v-if="drawn">
      <DrawnShapeControls v-if="area.mark.actions?.length" :mark-id="area.mark.id" :hide-toggle="false" :name-row="false" :remove-button="false" />
      <UiButton class="entity-card__action area-page__inside" data-area-action="inside" @click="inside"><UiIcon name="travel_explore" :size="null" />{{ t("What's inside") }}</UiButton>
    </template>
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
