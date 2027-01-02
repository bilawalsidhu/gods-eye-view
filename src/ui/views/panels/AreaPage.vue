<script setup>
// One area's page in Context ▸ Areas: back to the list, its name and what
// it is (a drawn shape, or which feature of which file), Run a workflow here
// (a menu of the workflows that run on it) with Zoom and Copy as GeoJSON as
// icons at the end of its row (under the name's Hide and Remove), then
// What's inside now (AreaInside, for an outline), and the runs made
// on it. An imported feature with fields of its own shows the ones chosen
// for its file under its name, with Choose lines for this file, and all of
// them folded under Details from the file. A drawn shape's name row carries its colour and Open on Inspect,
// Rename, Hide and Remove as small icons; an application's own actions on it
// follow (DrawnShapeControls). An imported feature has Hide in the row, and hides
// with its file.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { formatNumber, isolate, msg, t, translateKnown } from '../../../i18n/index.js';
import { runName, runStatusText, runText } from '../../../workflows/runText.js';
import { DRAW_COLOR_CSS } from '../../../annotations/drawMarks.js';
import { areaById, areaGeoJson, areaRuns, areaSizeText, featureLines, featureName, fieldValueText, fileFieldNames, importedScopeOf } from '../../areaList.js';
import UiToggle from '../../kit/UiToggle.vue';
import UiButton from '../../kit/UiButton.vue';
import UiChip from '../../kit/UiChip.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiSegmented from '../../kit/UiSegmented.vue';
import { REACH_AIRCRAFT, REACH_NOTE, reachAircraftText, reachPlace } from '../../reachText.js';
import { useAreasStore } from '../../stores/areas.js';
import { useDisplayStore } from '../../stores/display.js';
import { useRunsStore } from '../../stores/runs.js';
import { useEntityCardStore } from '../../stores/entityCard.js';
import { usePinnedStore } from '../../stores/pinned.js';
import { drawnPlaceIdentity } from '../../placeCard.js';
import DrawnShapeControls from './DrawnShapeControls.vue';
import AreaInside from './AreaInside.vue';
import ColorBubble from './ColorBubble.vue';
import FileLinesPicker from './FileLinesPicker.vue';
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
// A flight-time area: its time and aircraft, and a switch when the aircraft
// was assumed (one the person named or selected is not questioned).
const reach = computed(() => (drawn.value ? (area.value.mark.reach ?? null) : null));
const reachOptions = computed(() =>
  REACH_AIRCRAFT.map((by) => ({ value: by, label: reachAircraftText(by), attrs: { 'data-area-reach-by': by } })),
);
const title = computed(() =>
  // Its time and aircraft are rows below: the place alone, until it is renamed.
  reach.value?.place && area.value.mark.title === reach.value.title ? reach.value.place : drawn.value ? area.value.mark.title : area.value ? featureName(area.value.feature) : '',
);
// The name as the heading shows it: in right-to-left text the place at the
// start of a flight-time area's whole name keeps its own order.
const heading = computed(() => {
  const place = reach.value ? reachPlace(title.value, reach.value) : '';
  return isolate(place ? isolate(place) + title.value.slice(place.length) : title.value);
});
// What a shape is, in the words an imported feature's kind uses: a drawn
// area is a polygon, as a file's is.
const KIND_WORDS = {
  area: msg('polygon'),
  line: msg('line'),
  point: msg('point'),
  polygon: msg('polygon'),
};
const kindWord = (kind) => t(KIND_WORDS[kind] ?? KIND_WORDS.polygon);
// A drawn area says how it was drawn: a box is a rectangle, a stroke freehand.
const DRAWN_AS_WORDS = { rect: msg('rectangle'), free: msg('freehand') };
const drawnKindWord = (mark) =>
  DRAWN_AS_WORDS[mark.drawnAs] ? t(DRAWN_AS_WORDS[mark.drawnAs]) : kindWord(mark.kind);
const color = computed(() => {
  const found = area.value;
  if (!found) return null;
  return drawn.value ? (DRAW_COLOR_CSS[found.mark.color] ?? null) : (found.file.color ?? null);
});
const subtitle = computed(() => {
  const found = area.value;
  if (!found) return '';
  const size = areaSizeText(found);
  if (reach.value) return t('{distance} around', { distance: reach.value.radius });
  if (drawn.value) return [t('Drawn'), drawnKindWord(found.mark), size].filter(Boolean).map(isolate).join(' · ');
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
    .map(isolate)
    .join(' · ');
});

// An imported feature's own fields from its file: the lines chosen for the
// file under its name, and all of them under Details from the file, closed
// at first, the first dozen and then Show all. A file that kept only some of
// an area's fields says how many of how many.
const FIELDS_SHOWN = 12;
const imported = computed(() => (area.value && !drawn.value ? area.value : null));
const fields = computed(() => imported.value?.feature.fields ?? []);
const fieldsHead = computed(() => {
  const kept = fields.value.length;
  const count = imported.value?.feature.fieldCount ?? kept;
  return count > kept
    ? t('Details from the file · first {kept} of {count}', { kept: formatNumber(kept), count: formatNumber(count) })
    : t('Details from the file · {count}', { count: formatNumber(kept) });
});
const fieldsOpen = ref(false);
const allFields = ref(false);
const shownFields = computed(() =>
  (allFields.value ? fields.value : fields.value.slice(0, FIELDS_SHOWN)).map(([name, value]) => ({
    name,
    text: fieldValueText(name, value),
  })),
);
const lines = computed(() => (imported.value ? featureLines(imported.value.file, imported.value.feature) : []));
const fieldNames = computed(() => (imported.value ? fileFieldNames(imported.value.file) : []));
const choosingLines = ref(false);
function chooseLines(names) {
  if (imported.value) display.act('setGeoImportLines', imported.value.file.id, names);
}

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
  return t('Show {name}', { name: drawn.value ? title.value : found.fileName });
});
function toggleHidden() {
  const found = area.value;
  if (!found) return;
  if (drawn.value) display.act('toggleDrawMark', found.mark.id);
  else display.act('toggleGeoImport', found.file.id);
}

// A drawn shape's card on Inspect (its figures, box and Nearby), opened from
// the name row.
const cards = useEntityCardStore();
const pinned = usePinnedStore();
function openOnInspect() {
  const identity = drawn.value ? drawnPlaceIdentity(area.value.mark) : null;
  if (identity && cards.select(identity, { explicit: true }) !== false) pinned.show('inspect');
}

// A drawn shape's name row: its colour, then Open on Inspect, Rename, Hide and
// Remove as small icons. Rename turns the name into a field: Enter or leaving
// it keeps the new name, Esc keeps the old one; after Enter or Esc focus goes
// back to Rename. What is typed is kept while the page draws again.
const markRow = (id) => (draw.value?.marks ?? []).find((entry) => entry.id === id);
const naming = drawMarkNaming(display, markRow);
const renaming = ref(false);
const draftName = ref('');
const renameField = ref(null);
const renameButton = ref(null);
async function startRename() {
  draftName.value = area.value?.mark?.name ?? '';
  renaming.value = true;
  await nextTick();
  renameField.value?.focus();
  renameField.value?.select();
}
async function finishRename(input, keep, refocus) {
  if (!renaming.value) return;
  renaming.value = false;
  if (keep && input && area.value?.mark) naming.commit(area.value.mark, input);
  if (!refocus) return;
  await nextTick();
  renameButton.value?.$el?.focus();
}
function onRenameKey(event) {
  // Enter that picks an IME conversion is not the end of the name.
  if (event.isComposing) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    finishRename(event.currentTarget, true, true);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    finishRename(null, false, true);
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

// What's inside now counts inside an outline; a line or a point has none.
const outline = computed(() => {
  const geometry = geojson.value?.geometry;
  return geometry?.type === 'Polygon' || geometry?.type === 'MultiPolygon' ? geometry : null;
});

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

// An application's own section for this area (areas.setPageSection), drawn
// after Run a workflow here. It is called again, on a fresh element, only
// when what it gets changes (the area, its title or its outline); its signal
// aborts when that happens or the page goes.
const { pageSection } = storeToRefs(areas);
const sectionHost = ref(null);
let sectionController = null;
function stopSection() {
  sectionController?.abort();
  sectionController = null;
}
watch(
  [
    sectionHost,
    pageSection,
    () => props.areaId,
    () => area.value?.source,
    title,
    () => JSON.stringify(geojson.value?.geometry ?? null),
  ],
  ([host, section]) => {
    stopSection();
    if (!host || !section || !area.value) return;
    // Nothing a previous call left (a shadow root, attributes, listeners)
    // reaches the next one.
    const element = document.createElement('div');
    host.replaceChildren(element);
    sectionController = new AbortController();
    try {
      section({
        element,
        area: {
          id: props.areaId,
          source: area.value.source,
          title: title.value,
          geometry: geojson.value?.geometry ?? null,
        },
        signal: sectionController.signal,
      });
    } catch (error) {
      console.warn('[areas] page section failed', error);
    }
  },
  { flush: 'post' },
);
onBeforeUnmount(stopSection);

const here = computed(() => areaRuns(props.areaId, runs.value));
// A run's card shows its workflow's icon.
const runIcon = (run) =>
  workflows.value?.find?.((def) => def.workflowId === run.workflowId)?.icon ?? 'play_circle';
function openRun(run) {
  store.openRun(run.runId);
  store.show();
}
</script>

<template>
  <div v-if="area" class="area-page" :data-area-page="areaId">
    <UiButton class="area-page__back" data-area-back @click="areas.closeArea()"><UiIcon name="chevron_left" :size="null" />{{ t('All areas') }}</UiButton>
    <div class="area-page__title-row" data-area-title-row>
      <ColorBubble v-if="drawn" :id="`area-page-colors-${area.mark.id}`" class="area-page__swatch" data-control="swatch" align="start" :label="area.mark.labels?.swatch" :colors-label="area.mark.labels?.colors" :model-value="area.mark.color" @update:model-value="recolor" />
      <input v-if="drawn && renaming" ref="renameField" type="text" class="area-page__rename" data-area-rename data-owns-escape maxlength="120" autocomplete="off" spellcheck="false" v-model="draftName" :placeholder="area.mark.placeholder" :aria-label="area.mark.labels?.name || t('Name')" @keydown="onRenameKey" @focusout="finishRename($event.currentTarget, true, false)" />
      <h3 v-else class="area-page__title" data-area-title>{{ heading }}</h3>
      <template v-if="drawn">
        <UiButton variant="action" class="area-page__icon-button" data-area-action="inspect" :label="t('Open on Inspect')" @click="openOnInspect"><UiIcon name="info" :size="null" /></UiButton>
        <UiButton ref="renameButton" variant="action" class="area-page__icon-button" data-area-action="rename" :label="t('Rename')" @click="startRename"><UiIcon name="edit" :size="null" /></UiButton>
        <UiToggle data-area-action="hide" :pressed="!hidden" :label="hideTitle" :title="hideTitle" @click="toggleHidden" />
        <UiButton variant="action" tone="danger" class="area-page__icon-button" data-area-action="remove" :label="t('Remove')" :title="area.mark.labels?.remove" @click="display.act('removeDrawMark', area.mark.id)"><UiIcon name="delete" :size="null" /></UiButton>
      </template>
    </div>
    <p class="area-page__subtitle" data-area-subtitle><span v-if="color && !drawn" class="area-page__color" data-area-color :style="{ background: color }" aria-hidden="true"></span>{{ subtitle }}</p>
    <div v-if="fieldNames.length" class="area-page__lines" data-area-lines>
      <p v-for="line in lines" :key="line.name" class="area-page__subtitle area-page__line" data-area-line><span class="drawn-shape-workflows__head area-page__field-name" data-area-line-name>{{ line.name }}</span> {{ line.text }}</p>
      <div class="area-page__lines-choose">
        <UiButton class="area-inside__more" data-area-lines-choose :aria-expanded="String(choosingLines)" :aria-controls="`area-lines-${areaId}`" @click="choosingLines = !choosingLines"><UiIcon name="edit" :size="14" />{{ t('Choose lines for this file') }}</UiButton>
        <FileLinesPicker v-if="choosingLines" :id="`area-lines-${areaId}`" :names="fieldNames" :model-value="imported.file.lines ?? []" :label="t('Choose lines for this file')" @update:model-value="chooseLines" @close="choosingLines = false" />
      </div>
    </div>
    <div v-if="reach" class="area-page__reach" data-area-reach>
      <dl class="mission-card__rows area-page__field-rows">
        <div class="mission-card__row"><dt class="area-page__field-name">{{ t('Flight time') }}</dt><dd data-area-reach-time>{{ reach.time }}</dd></div>
        <div class="mission-card__row"><dt class="area-page__field-name">{{ t('Aircraft', { context: 'one aircraft' }) }}</dt><dd data-area-reach-aircraft>{{ reach.aircraft }} · {{ reach.speed }}{{ reach.guessed ? ` · ${t('assumed')}` : '' }}</dd></div>
      </dl>
      <UiSegmented v-if="reach.assumed" class="area-inside__fields" data-area-reach-switch :model-value="reach.by" :options="reachOptions" :label="t('Aircraft', { context: 'one aircraft' })" @update:model-value="display.act('setDrawMarkReach', area.mark.id, $event)" />
      <p class="area-page__note" data-area-reach-note>{{ t(REACH_NOTE) }}</p>
    </div>
    <div class="area-page__lead">
      <div class="area-page__run-row" data-area-run-row>
      <UiButton v-if="fitting.length" variant="primary" class="entity-card__action area-page__run-menu" data-area-run-menu :aria-expanded="String(menuOpen)" :aria-controls="`area-workflows-${areaId}`" @click="menuOpen = !menuOpen">
        <UiIcon name="play_arrow" :size="null" />{{ t('Run a workflow here') }}<UiIcon class="area-page__caret" name="arrow_drop_down" :size="null" />
      </UiButton>
        <UiButton variant="action" class="area-page__icon-button" data-area-action="zoom" :label="t('Fly to')" @click="zoom"><UiIcon name="my_location" :size="null" /></UiButton>
        <UiToggle v-if="!drawn" data-area-action="hide" :pressed="!hidden" :label="hideTitle" :title="hideTitle" @click="toggleHidden" />
        <UiButton variant="action" class="area-page__icon-button" data-area-action="copy" :label="t('Copy as GeoJSON')" :disabled="!geojson" @click="copy"><UiIcon name="content_copy" :size="null" /></UiButton>
      </div>
      <div v-if="menuOpen && fitting.length" :id="`area-workflows-${areaId}`" class="area-page__menu" role="group" :aria-label="t('Workflows')">
        <UiButton v-for="def in fitting" :key="def.workflowId" class="entity-card__action area-page__menu-item" :data-area-workflow="def.workflowId" :title="def.summary ? translateKnown(def.summary) : translateKnown(def.title)" @click="runWorkflow(def)">
          <UiIcon :name="def.icon ?? 'play_circle'" :size="null" />{{ translateKnown(def.title) }}
        </UiButton>
      </div>
      <p v-if="copied" class="area-page__note" data-area-copied role="status">{{ t('Copied') }}</p>
      <p v-else-if="copyNote" class="area-page__note" data-area-copy-note>{{ copyNote }}</p>
    </div>
    <section v-if="fields.length" class="area-page__fields" data-area-fields :aria-label="t('Details from the file')">
      <UiButton class="area-page__fields-toggle" data-area-fields-toggle :aria-expanded="String(fieldsOpen)" @click="fieldsOpen = !fieldsOpen">
        <span class="drawn-shape-workflows__head">{{ fieldsHead }}</span>
        <UiIcon class="area-page__fields-chevron" name="chevron_right" directional :size="14" />
      </UiButton>
      <template v-if="fieldsOpen">
        <dl class="mission-card__rows area-page__field-rows">
          <div v-for="field in shownFields" :key="field.name" class="mission-card__row" data-area-field><dt class="area-page__field-name" :title="field.name">{{ field.name }}</dt><dd>{{ field.text }}</dd></div>
        </dl>
        <UiButton v-if="!allFields && fields.length > FIELDS_SHOWN" class="area-inside__more" data-area-fields-all @click="allFields = true">{{ t('Show all {count}', { count: formatNumber(fields.length) }) }}<UiIcon name="chevron_right" directional :size="12" /></UiButton>
      </template>
    </section>
    <div v-if="pageSection" ref="sectionHost" class="area-page__host-section" data-area-page-section></div>
    <DrawnShapeControls v-if="drawn && area.mark.actions?.length" :mark-id="area.mark.id" :hide-toggle="false" :name-row="false" :remove-button="false" />
    <AreaInside v-if="outline" :geometry="outline" :area="{ id: props.areaId, source: area?.source, title }" />
    <section v-if="here.length" class="area-page__runs" :aria-label="t('Runs here')">
      <h4 class="drawn-shape-workflows__head" data-area-runs-head>{{ t('Runs here · {n}', { n: formatNumber(here.length) }) }}</h4>
      <ul class="area-page__run-list">
        <li v-for="run in here" :key="run.runId">
          <UiButton class="area-page__run area-page__run-card" :data-area-run="run.runId" @click="openRun(run)">
            <UiIcon class="area-page__run-icon" :name="runIcon(run)" :size="null" />
            <span class="area-page__run-text">
              <span class="area-page__run-name">{{ runName(run) }}</span>
              <span class="area-page__run-result">{{ runText(runStatusText(run)) }}</span>
            </span>
            <UiChip v-if="run.liveOn" selected class="workflow-runs__live" data-area-run-live>{{ t('Live') }}</UiChip>
            <UiIcon class="area-page__run-arrow" name="chevron_right" :size="null" />
          </UiButton>
        </li>
      </ul>
    </section>
  </div>
</template>
