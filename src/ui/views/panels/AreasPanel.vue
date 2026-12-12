<script setup>
// Context ▸ Areas: every place the person drew or brought in. A header with
// search, New area (+, draws the shape picked in Draw settings and opens it) and Import (upload);
// Draw's settings while Draw is on; how many there are, the sort and Remove
// (tickboxes to remove one, several or all, as in Runs); then
// one group for the drawn shapes and one per imported file, each folded or
// open (a group over 20 opens folded), ten rows to a page. A row opens the
// area's page (areas.openId). The model is areaList.js.
import { computed, reactive, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { formatNumber, t, tn } from '../../../i18n/index.js';
import { DRAW_COLOR_CSS } from '../../../annotations/drawMarks.js';
import { areaById, areaGroups, areaSizeText, featureName, importedScopeOf } from '../../areaList.js';
import UiButton from '../../kit/UiButton.vue';
import UiCheckbox from '../../kit/UiCheckbox.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiSearchField from '../../kit/UiSearchField.vue';
import UiSelect from '../../kit/UiSelect.js';
import { useAreasStore } from '../../stores/areas.js';
import { useDisplayStore } from '../../stores/display.js';
import { useRunsStore } from '../../stores/runs.js';
import AreaPage from './AreaPage.vue';
import DrawSettings from './DrawSettings.vue';

/** Rows on a page of a group. */
const PAGE_SIZE = 10;

const display = useDisplayStore();
const { draw, geoImport } = storeToRefs(display);
const areas = useAreasStore();
const { query, sort, openId, picking } = storeToRefs(areas);
const runsStore = useRunsStore();
const { runs } = storeToRefs(runsStore);

const model = computed(() =>
  areaGroups({
    marks: draw.value?.marks ?? [],
    files: geoImport.value?.files ?? [],
    runs: runs.value,
    query: query.value,
    sort: sort.value,
  }),
);
// An open area that is removed (its shape, or its file) gives the list back.
watch(
  () => [draw.value?.marks, geoImport.value?.files],
  () => {
    if (!openId.value) return;
    const ids = new Set((draw.value?.marks ?? []).map((mark) => `drawn:${mark.id}`));
    for (const file of geoImport.value?.files ?? []) for (const feature of file.features ?? []) ids.add(feature.id);
    areas.reconcile(ids);
  },
  { immediate: true },
);
const drawing = computed(() => draw.value?.active === true);
const empty = computed(() => model.value.total === 0);
const summary = computed(() => {
  const parts = [];
  if (model.value.drawnCount)
    parts.push(t('{n} drawn', { n: formatNumber(model.value.drawnCount) }));
  if (model.value.fileCount)
    parts.push(
      tn(model.value.fileCount, '{count} file ({features})', '{count} files ({features})', {
        count: formatNumber(model.value.fileCount),
        features: formatNumber(model.value.featureCount),
      }),
    );
  return parts.join(' · ');
});
const sortOptions = computed(() => [
  { value: 'used', label: t('Last used') },
  { value: 'name', label: t('Name') },
  { value: 'size', label: t('Size') },
]);

// Each group's page; a new search or sort starts every group at its first.
const pages = reactive({});
watch([query, sort], () => {
  for (const id of Object.keys(pages)) delete pages[id];
});
function pageOf(group) {
  const last = Math.max(0, Math.ceil(group.rows.length / PAGE_SIZE) - 1);
  return Math.min(pages[group.id] ?? 0, last);
}
function pageRows(group) {
  const first = pageOf(group) * PAGE_SIZE;
  return group.rows.slice(first, first + PAGE_SIZE);
}
const paged = (group) => group.rows.length > PAGE_SIZE;
const isLastPage = (group) => (pageOf(group) + 1) * PAGE_SIZE >= group.rows.length;
function rangeText(group) {
  const first = pageOf(group) * PAGE_SIZE;
  return t('{from}–{to} of {total}', {
    from: formatNumber(first + 1),
    to: formatNumber(first + pageRows(group).length),
    total: formatNumber(group.rows.length),
  });
}
function turn(group, step) {
  const next = pageOf(group) + step;
  if (next >= 0 && next * PAGE_SIZE < group.rows.length) pages[group.id] = next;
}

// While searching, every group with a match shows open.
const isOpen = (group) =>
  Boolean((query.value.trim() && group.matched > 0) || !areas.isFolded(group.id, group.foldedByDefault));
const countText = (group) =>
  query.value.trim() && group.matched !== group.count
    ? t('{matched} of {count}', { matched: formatNumber(group.matched), count: formatNumber(group.count) })
    : formatNumber(group.count);
const swatch = (color) => DRAW_COLOR_CSS[color] ?? color ?? undefined;

/** Whether anything in the group shows on the map. */
function groupVisible(group) {
  if (group.id === 'drawn') return (draw.value?.marks ?? []).some((mark) => !mark.hidden);
  return (geoImport.value?.files ?? []).find((file) => file.id === group.id)?.visible !== false;
}
/** Hide every shape in the group, or show them all when none shows. */
function toggleGroupVisible(group) {
  if (group.id !== 'drawn') return display.act('toggleGeoImport', group.id);
  const hide = groupVisible(group);
  for (const mark of draw.value?.marks ?? [])
    if (Boolean(mark.hidden) !== hide) display.act('toggleDrawMark', mark.id);
}

const menuFor = ref(null);
function toggleMenu(group) {
  menuFor.value = menuFor.value === group.id ? null : group.id;
}
function fromMenu(action, group) {
  menuFor.value = null;
  display.act(action, group.id);
}

// Remove, as in Runs: a tickbox on every drawn shape and on every file (a
// file's features go with it), Select all or Deselect all, then the trash
// removes the ticked ones; it asks once: Draw has no undo. What is
// ticked and then goes elsewhere leaves the count.
const selecting = ref(false);
const tickedShapes = ref(new Set());
const tickedFiles = ref(new Set());
const confirming = ref(false);
const selectedShapes = computed(() => {
  const live = new Set((draw.value?.marks ?? []).map((mark) => `drawn:${mark.id}`));
  return [...tickedShapes.value].filter((id) => live.has(id));
});
const selectedFiles = computed(() => {
  const live = new Set((geoImport.value?.files ?? []).map((file) => file.id));
  return [...tickedFiles.value].filter((id) => live.has(id));
});
const selectedCount = computed(() => selectedShapes.value.length + selectedFiles.value.length);
// The question is about what it was asked about: a change asks again.
watch(selectedCount, () => (confirming.value = false));
function startSelecting() {
  menuFor.value = null;
  stopSelecting();
  selecting.value = true;
}
function stopSelecting() {
  selecting.value = false;
  confirming.value = false;
  tickedShapes.value = new Set();
  tickedFiles.value = new Set();
}
function setTick(kind, id, on) {
  const set = kind === 'file' ? tickedFiles : tickedShapes;
  const next = new Set(set.value);
  if (on) next.add(id);
  else next.delete(id);
  set.value = next;
}
// A row's click: in Remove mode it ticks the row (a feature, its file), as
// a Runs row does; otherwise it opens the area's page.
function rowClick(group, row) {
  if (picking.value) return pickArea(row.id);
  if (!selecting.value) return areas.openArea(row.id);
  if (group.id === 'drawn') setTick('shape', row.id, !tickedShapes.value.has(row.id));
  else setTick('file', group.id, !tickedFiles.value.has(group.id));
}
// Setup's "Select area…": the row picked becomes that Setup's place (a
// drawn shape by its mark, an imported feature by its outline), and Setup
// comes back; Cancel brings it back as it was.
const editOf = (pick) => (pick.editRunId ? { editRunId: pick.editRunId } : {});
function pickArea(id) {
  const pick = picking.value;
  areas.endPick();
  const found = areaById(id, { marks: draw.value?.marks ?? [], files: geoImport.value?.files ?? [] });
  if (!found) return;
  const place =
    found.source === 'drawn'
      ? { markId: found.mark.id }
      : { place: { scope: importedScopeOf(found.feature), label: featureName(found.feature), detail: areaSizeText(found) ?? '' } };
  runsStore.openSetup(pick.workflowId, { ...place, ...editOf(pick) });
}
function cancelPick() {
  const pick = picking.value;
  areas.endPick();
  if (pick) runsStore.openSetup(pick.workflowId, editOf(pick));
}
// While searching, only the shapes that match; a file goes whole, so never.
function selectAll() {
  const searching = Boolean(query.value.trim());
  const shapes = new Set();
  const files = new Set();
  for (const group of model.value.groups) {
    if (group.id === 'drawn') for (const row of group.rows) shapes.add(row.id);
    else if (!searching) files.add(group.id);
  }
  tickedShapes.value = shapes;
  tickedFiles.value = files;
}
// Select all reads Deselect all once everything it would tick is ticked.
const allTicked = computed(() => {
  const searching = Boolean(query.value.trim());
  let total = 0;
  for (const group of model.value.groups) {
    if (group.id === 'drawn') total += group.rows.length;
    else if (!searching) total += 1;
  }
  return total > 0 && selectedCount.value >= total;
});
function toggleAll() {
  if (allTicked.value) {
    tickedShapes.value = new Set();
    tickedFiles.value = new Set();
  } else selectAll();
}
function deleteSelected() {
  const shapes = selectedShapes.value;
  const files = selectedFiles.value;
  stopSelecting();
  for (const id of shapes) display.act('removeDrawMark', id.slice('drawn:'.length));
  for (const id of files) display.act('removeGeoImport', id);
}
const selectedText = computed(() =>
  tn(selectedCount.value, '{count} selected', '{count} selected', { count: formatNumber(selectedCount.value) }),
)

async function newArea() {
  let markId = null;
  try {
    markId = await display.act('drawOnce', { openCard: false });
  } catch {
    markId = null;
  }
  if (typeof markId === 'string' && markId) areas.openArea(`drawn:${markId}`);
}

const picker = ref(null);
function openPicker() {
  picker.value?.click();
}
function pick() {
  const files = [...(picker.value?.files || [])];
  // Clear the selection so choosing the same file again fires `change`.
  if (picker.value) picker.value.value = '';
  if (files.length) display.act('importGeoFiles', files);
}
</script>

<template>
  <section class="areas-panel" :aria-label="t('Areas')">
    <AreaPage v-if="openId" :key="openId" :area-id="openId" />
    <div v-else class="areas-panel__list">
      <div class="areas-panel__head">
        <UiSearchField v-model="query" class="areas-panel__search" :label="t('Search areas')" :placeholder="t('Search areas')" autocomplete="off" spellcheck="false" :clear-label="t('Clear search')" />
        <UiButton variant="action" class="areas-panel__icon-button" data-areas-action="new" :label="t('New area')" :disabled="!draw" @click="newArea"><UiIcon name="add" :size="null" /></UiButton>
        <UiButton variant="action" class="areas-panel__icon-button" data-areas-action="import" :label="t('Import a file')" :disabled="!geoImport" @click="openPicker"><UiIcon name="upload" :size="null" /></UiButton>
        <input ref="picker" type="file" data-areas-picker accept=".geojson,.json,.kml,.kmz,.gpx" multiple hidden :aria-label="t('Choose GeoJSON, KML, KMZ or GPX files')" @change="pick">
      </div>
      <DrawSettings v-if="drawing" />
      <p v-if="empty" class="areas-panel__empty" data-areas-empty>{{ t('Draw an area or import a file') }}</p>
      <template v-else>
        <div v-if="picking" class="areas-panel__summary areas-panel__picking" data-areas-picking>
          <span class="areas-panel__selected">{{ t('Pick an area for {workflow}', { workflow: picking.label }) }}</span>
          <UiButton variant="action" data-areas-pick-cancel @click="cancelPick">{{ t('Cancel') }}</UiButton>
        </div>
        <div v-else-if="selecting" class="areas-panel__summary areas-panel__selecting" data-areas-selecting>
          <span class="areas-panel__selected">{{ selectedText }}</span>
          <template v-if="!confirming">
            <UiButton variant="action" data-areas-select-all @click="toggleAll">{{ allTicked ? t('Deselect all') : t('Select all') }}</UiButton>
            <UiButton variant="action" tone="danger" class="areas-panel__icon-button" data-areas-remove :label="t('Remove')" :disabled="selectedCount === 0" @click="confirming = true"><UiIcon name="delete" :size="null" /></UiButton>
            <UiButton variant="action" data-areas-done @click="stopSelecting">{{ t('Cancel') }}</UiButton>
          </template>
        </div>
        <div v-else class="areas-panel__summary">
          <span data-areas-summary>{{ summary }}</span>
          <UiSelect :model-value="sort" class="areas-panel__sort" :aria-label="t('Sort areas')" :options="sortOptions" @update:model-value="(value) => (sort = value)" />
          <UiButton variant="action" class="areas-panel__icon-button" data-areas-action="remove" :label="t('Remove')" @click="startSelecting"><UiIcon name="delete" :size="null" /></UiButton>
        </div>
        <div v-if="selecting && confirming" class="areas-panel__confirm" role="alertdialog" :aria-label="t('Remove')">
          <span class="areas-group__ask" data-areas-ask>{{ tn(selectedCount, 'Remove {count} selected?', 'Remove {count} selected?', { count: formatNumber(selectedCount) }) }}</span>
          <UiButton variant="action" tone="danger" data-areas-confirm-remove @click="deleteSelected">{{ t('Remove') }}</UiButton>
          <UiButton variant="action" data-areas-keep @click="confirming = false">{{ t('Cancel') }}</UiButton>
        </div>
        <section v-for="group in model.groups" :key="group.id" class="areas-group" :data-area-group="group.id" :class="{ 'areas-group--hidden': !groupVisible(group) }">
          <div class="areas-group__head">
            <UiCheckbox v-if="selecting && group.id !== 'drawn'" class="areas-tick" :model-value="tickedFiles.has(group.id)" :input-attrs="{ 'data-area-tick-file': group.id, 'aria-label': t('Select {name}', { name: group.title }) }" @update:model-value="(on) => setTick('file', group.id, on)" />
            <UiButton class="areas-group__fold" data-area-fold :aria-expanded="String(isOpen(group))" :label="isOpen(group) ? t('Fold {name}', { name: group.title }) : t('Open {name}', { name: group.title })" @click="areas.toggleGroup(group.id, group.foldedByDefault)">
              <UiIcon name="chevron_right" :size="null" />
              <span v-if="group.color" class="areas-group__swatch" :style="{ background: swatch(group.color) }" aria-hidden="true"></span>
              <UiIcon v-else class="areas-group__mark" name="draw" :size="null" />
              <span class="areas-group__title" :title="group.title">{{ group.title }}</span>
              <span class="areas-group__count">{{ countText(group) }}</span>
            </UiButton>
            <UiButton class="areas-group__action" data-area-visibility :pressed="groupVisible(group)" :label="groupVisible(group) ? t('Hide {name}', { name: group.title }) : t('Show {name}', { name: group.title })" @click="toggleGroupVisible(group)"><UiIcon :name="groupVisible(group) ? 'visibility' : 'visibility_off'" :size="null" /></UiButton>
            <UiButton v-if="group.id !== 'drawn'" class="areas-group__action" data-area-more :aria-expanded="String(menuFor === group.id)" :label="t('More for {name}', { name: group.title })" @click="toggleMenu(group)"><UiIcon name="more_vert" :size="null" /></UiButton>
          </div>
          <div v-if="menuFor === group.id" class="areas-group__menu">
            <UiButton variant="action" data-area-menu="zoom" @click="fromMenu('flyToGeoImport', group)"><UiIcon name="my_location" :size="null" />{{ t('Zoom to all') }}</UiButton>
            <UiButton variant="action" data-area-menu="remove" @click="fromMenu('removeGeoImport', group)"><UiIcon name="close" :size="null" />{{ t('Remove file') }}</UiButton>
          </div>
          <template v-if="isOpen(group)">
            <ul v-if="group.rows.length" class="areas-group__rows view-context__block-rows">
              <li v-for="row in pageRows(group)" :key="row.id" class="areas-rows__item" :class="{ 'areas-row--hidden': row.hidden }">
                <UiCheckbox v-if="selecting && group.id === 'drawn'" class="areas-tick" :model-value="tickedShapes.has(row.id)" :input-attrs="{ 'data-area-tick': row.id, 'aria-label': t('Select {name}', { name: row.name }) }" @update:model-value="(on) => setTick('shape', row.id, on)" />
                <UiButton class="areas-row" :data-area-id="row.id" @click="rowClick(group, row)">
                  <span class="areas-row__swatch" :style="{ background: swatch(row.color) }" aria-hidden="true"></span>
                  <UiIcon class="areas-row__kind" :name="row.icon" :size="null" />
                  <span class="areas-row__text">
                    <span class="nearby-lists__name areas-row__name" :title="row.name">{{ row.name }}</span>
                    <span v-if="row.latestText" class="areas-row__latest">{{ row.latestText }}</span>
                  </span>
                  <span v-if="row.sizeText" class="nearby-lists__meta areas-row__size">{{ row.sizeText }}</span>
                  <span v-if="row.runCount" class="areas-row__runs" :title="tn(row.runCount, '{count} run', '{count} runs', { count: formatNumber(row.runCount) })"><UiIcon name="play_circle" :size="null" />{{ formatNumber(row.runCount) }}</span>
                </UiButton>
              </li>
            </ul>
            <p v-else class="areas-group__none">{{ t('No matches') }}</p>
            <nav v-if="paged(group)" class="context-list-card__pager context-list-card__pager--paged" :aria-label="t('Pages')">
              <UiButton class="context-list-card__page-button" data-list-previous :label="t('Previous')" :aria-disabled="String(pageOf(group) === 0)" @click="turn(group, -1)"><UiIcon name="chevron_left" :size="null" /></UiButton>
              <span class="context-list-card__range" data-list-range>{{ rangeText(group) }}</span>
              <UiButton class="context-list-card__page-button" data-list-next :label="t('Next')" :aria-disabled="String(isLastPage(group))" @click="turn(group, 1)"><UiIcon name="chevron_right" :size="null" /></UiButton>
            </nav>
          </template>
        </section>
      </template>
    </div>
  </section>
</template>
