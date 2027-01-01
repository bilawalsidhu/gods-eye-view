<script setup>
// Context ▸ Areas: every place the person drew or brought in. A header with
// search, New area (+, draws the shape picked in Draw settings and opens it),
// Import (upload) and New group (the person's own groups, named as made; a
// row's ⋮ moves it into one);
// Draw's settings while Draw is on; how many there are, the sort and Remove
// (tickboxes to remove one, several or all, as in Runs); then
// the person's groups, one per imported file (its ⋮: Zoom to all, Choose
// lines for this file, Remove file) and one for the drawn shapes
// (or, with "Group: kind" in the sort menu, Areas / Lines / Points), each folded or
// open (a group over 20 opens folded), ten rows to a page. A row opens the
// area's page (areas.openId). The model is areaList.js.
import { computed, nextTick, reactive, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useContextConfirmation } from '../../openDialogs.js';
import { formatNumber, isolate, t, tn } from '../../../i18n/index.js';
import { DRAW_COLOR_CSS } from '../../../annotations/drawMarks.js';
import { areaById, areaGroups, areaSizeText, featureName, fileFieldNames, importedScopeOf, pictureAreaId } from '../../areaList.js';
import UiToggle from '../../kit/UiToggle.vue';
import UiButton from '../../kit/UiButton.vue';
import UiCheckbox from '../../kit/UiCheckbox.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiSearchField from '../../kit/UiSearchField.vue';
import UiSelect from '../../kit/UiSelect.js';
import { importAccept } from '../../importAccept.js';
import { useAreasStore } from '../../stores/areas.js';
import { useDisplayStore } from '../../stores/display.js';
import { useRunsStore } from '../../stores/runs.js';
import AreaPage from './AreaPage.vue';
import DrawSettings from './DrawSettings.vue';
import FileLinesPicker from './FileLinesPicker.vue';

/** Rows on a page of a group. */
const PAGE_SIZE = 10;

const display = useDisplayStore();
const { draw, geoImport } = storeToRefs(display);
const areas = useAreasStore();
const { query, sort, openId, picking, folders, members, picturePage } = storeToRefs(areas);
const runsStore = useRunsStore();
const { runs } = storeToRefs(runsStore);

const model = computed(() =>
  areaGroups({
    marks: draw.value?.marks ?? [],
    files: geoImport.value?.files ?? [],
    runs: runs.value,
    query: query.value,
    sort: sort.value,
    folders: folders.value,
    members: members.value,
  }),
);
// An open area that is removed (its shape, or its file) gives the list back,
// and an area that is gone leaves its group.
watch(
  () => [draw.value?.marks, geoImport.value?.files],
  () => {
    const ids = new Set((draw.value?.marks ?? []).map((mark) => `drawn:${mark.id}`));
    for (const file of geoImport.value?.files ?? []) {
      if (file.picture) ids.add(pictureAreaId(file.id));
      for (const feature of file.features ?? []) ids.add(feature.id);
    }
    areas.reconcile(ids);
  },
  { immediate: true },
);
const drawing = computed(() => draw.value?.active === true);
const empty = computed(() => model.value.total === 0 && model.value.pictureCount === 0);
const takesPictures = computed(() => geoImport.value?.takesPictures === true);
// The picture whose page is open, drawn by the application that places it.
const openPicture = computed(() =>
  (geoImport.value?.files ?? []).find((file) => file.picture && pictureAreaId(file.id) === openId.value) ?? null,
);
const picturesText = computed(() =>
  tn(model.value.pictureCount, '{count} picture', '{count} pictures', { count: formatNumber(model.value.pictureCount) }),
);
const summary = computed(() => {
  // With groups of one's own: how many groups and areas, as the groups mix both.
  if (sort.value !== 'kind' && model.value.folderCount)
    return [
      tn(model.value.folderCount, '{count} group', '{count} groups', { count: formatNumber(model.value.folderCount) }),
      tn(model.value.total, '{count} area', '{count} areas', { count: formatNumber(model.value.total) }),
      ...(model.value.pictureCount ? [picturesText.value] : []),
    ].join(' · ');
  const parts = [];
  if (model.value.drawnCount)
    parts.push(tn(model.value.drawnCount, '{n} drawn', '{n} drawn', { n: formatNumber(model.value.drawnCount) }));
  if (model.value.fileCount)
    parts.push(
      tn(model.value.fileCount, '{count} file ({features})', '{count} files ({features})', {
        count: formatNumber(model.value.fileCount),
        features: formatNumber(model.value.featureCount),
      }),
    );
  if (model.value.pictureCount) parts.push(picturesText.value);
  return parts.join(' · ');
});
const sortOptions = computed(() => [
  { value: 'used', label: t('Last used') },
  { value: 'name', label: t('Name') },
  { value: 'size', label: t('Size') },
  { value: 'kind', label: t('Group: kind') },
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
  if (group.type === 'file')
    return (geoImport.value?.files ?? []).find((file) => file.id === group.id)?.visible !== false;
  return group.members.some((member) => !member.hidden);
}
/**
 * Hide every shape in the group, or show them all when none shows. A file
 * shows or hides whole, so an imported feature takes its file with it.
 */
function toggleGroupVisible(group) {
  if (group.type === 'file') return display.act('toggleGeoImport', group.id);
  const hide = groupVisible(group);
  const files = new Set();
  for (const member of group.members) {
    if (member.hidden === hide) continue;
    if (member.source === 'drawn') display.act('toggleDrawMark', member.markId);
    else if (!files.has(member.importId)) {
      files.add(member.importId);
      display.act('toggleGeoImport', member.importId);
    }
  }
}

// New group: made at once with a first name the person can type over
// (Enter or leaving the field keeps it; Escape keeps the first name).
const naming = ref(null);
const nameDraft = ref('');
async function newGroup() {
  const name = t('Group {n}', { n: formatNumber(folders.value.length + 1) });
  const id = areas.createFolder(name);
  // Grouped by kind, the new group would not show: back to the groups.
  if (sort.value === 'kind') sort.value = 'used';
  nameDraft.value = name;
  naming.value = id;
  await nextTick();
  const input = document.querySelector('[data-area-group-name]');
  input?.focus();
  input?.select?.();
}
async function renameGroup(group) {
  menuFor.value = null;
  nameDraft.value = group.title;
  naming.value = group.folderId;
  await nextTick();
  const input = document.querySelector('[data-area-group-name]');
  input?.focus();
  input?.select?.();
}
// The field keeps its keys: Escape must not fold the Context panel, and an
// Enter that ends a composition (Japanese, Chinese) does not close it.
function nameKey(event) {
  if (event.isComposing) return;
  if (event.key !== 'Enter' && event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  finishNaming(event.key === 'Enter');
}
function finishNaming(keep) {
  const id = naming.value;
  if (!id) return;
  naming.value = null;
  if (keep) areas.renameFolder(id, nameDraft.value);
}

// A row's ⋮: move the area into one of the person's groups, out of the one
// it is in, or into a new group.
const rowMenuFor = ref(null);
function toggleRowMenu(row) {
  rowMenuFor.value = rowMenuFor.value === row.id ? null : row.id;
}
function moveRow(row, folderId) {
  rowMenuFor.value = null;
  areas.moveToFolder(row.id, folderId);
}
// A flight-time area's place is isolated, so that in right-to-left text the
// time and the aircraft after a Latin place still read right to left.
const rowName = ({ name, place }) => (place ? isolate(place) + name.slice(place.length) : name);
const folderName = (id) => folders.value.find((folder) => folder.id === id)?.name ?? '';
async function moveRowToNew(row) {
  rowMenuFor.value = null;
  await newGroup();
  areas.moveToFolder(row.id, naming.value);
}

const menuFor = ref(null);
function toggleMenu(group) {
  menuFor.value = menuFor.value === group.id ? null : group.id;
}
function fromMenu(action, group) {
  menuFor.value = null;
  display.act(action, group.id);
}
function removeGroup(group) {
  menuFor.value = null;
  areas.removeFolder(group.folderId);
}
// A file's ⋮ Choose lines for this file: its fields as ticks under its head,
// up to three to show under every one of its areas' names. Offered only
// when its areas have fields of their own.
const linesFor = ref(null);
const fieldNamesOf = (group) => fileFieldNames(fileOf(group.id));
function chooseLines(group) {
  menuFor.value = null;
  linesFor.value = group.id;
}

// Remove, as in Runs: a tickbox on every drawn shape and on every file (a
// file's features go with it), Select all or Deselect all, then the trash
// removes the ticked ones; it asks once: Draw has no undo. What is
// ticked and then goes elsewhere leaves the count.
const selecting = ref(false);
const tickedShapes = ref(new Set());
const tickedFiles = ref(new Set());
const confirming = ref(false);
const { confirmTrigger, cancelButton, cancelConfirm } = useContextConfirmation(() => {
  confirming.value = false;
});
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
  rowMenuFor.value = null;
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
  if (row.source === 'drawn') setTick('shape', row.id, !tickedShapes.value.has(row.id));
  else setTick('file', row.importId, !tickedFiles.value.has(row.importId));
}
// A picture's click: its tick in Remove mode, else its page.
function pictureClick(picture) {
  if (selecting.value) setTick('file', picture.id, !tickedFiles.value.has(picture.id));
  else areas.openArea(picture.areaId);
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
  if (!pick) return;
  // The Setup that asked is still open: show it as it was, Buffer and all.
  const same = runsStore.setupWorkflowId === pick.workflowId && (runsStore.editingRunId ?? null) === (pick.editRunId ?? null);
  if (same) runsStore.reveal(null);
  else runsStore.openSetup(pick.workflowId, editOf(pick));
}
// What Select all reaches: while searching, only the shapes that match (a
// file goes whole, so none); shapes are found in whichever group holds them.
const eligible = computed(() => {
  const shapes = new Set();
  for (const group of model.value.groups)
    for (const row of group.rows) if (row.source === 'drawn') shapes.add(row.id);
  const files = new Set(query.value.trim() ? [] : (geoImport.value?.files ?? []).map((file) => file.id));
  return { shapes, files };
});
// Select all reads Deselect all once every one it reaches is ticked; each
// ticks or unticks just those, whatever else is ticked.
const allTicked = computed(() => {
  const { shapes, files } = eligible.value;
  return (
    shapes.size + files.size > 0 &&
    [...shapes].every((id) => tickedShapes.value.has(id)) &&
    [...files].every((id) => tickedFiles.value.has(id))
  );
});
function toggleAll() {
  const on = !allTicked.value;
  const { shapes, files } = eligible.value;
  const apply = (ticked, ids) => {
    const next = new Set(ticked.value);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    ticked.value = next;
  };
  apply(tickedShapes, shapes);
  apply(tickedFiles, files);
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
// A ticked file goes whole: the question names it and how many it holds.
const fileOf = (id) => (geoImport.value?.files ?? []).find((file) => file.id === id);
const fileName = (id) => fileOf(id)?.name ?? '';
const selectedFileLines = computed(() =>
  selectedFiles.value.map((id) => {
    const file = fileOf(id);
    const count = file?.count ?? file?.features?.length ?? 0;
    if (file?.picture) return { id, text: file.name };
    return {
      id,
      text: tn(count, 'All of {name}: {count} feature', 'All of {name}: {count} features', { name: file?.name ?? '', count: formatNumber(count) }),
    };
  }),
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
    <div v-if="openPicture && picturePage" class="area-page" :data-picture-page="openPicture.id">
      <UiButton class="area-page__back" data-area-back @click="areas.closeArea()"><UiIcon name="chevron_left" :size="null" />{{ t('All areas') }}</UiButton>
      <component :is="picturePage" :key="openPicture.id" :file="openPicture" @toggle="display.act('toggleGeoImport', openPicture.id)" @fly="display.act('flyToGeoImport', openPicture.id)" @remove="display.act('removeGeoImport', openPicture.id)" />
    </div>
    <AreaPage v-else-if="openId" :key="openId" :area-id="openId" />
    <div v-else class="areas-panel__list">
      <div class="areas-panel__head">
        <UiSearchField v-model="query" class="areas-panel__search" :label="t('Search areas')" :placeholder="t('Search areas')" autocomplete="off" spellcheck="false" :clear-label="t('Clear search')" />
        <UiButton variant="action" class="areas-panel__icon-button" data-areas-action="new" :label="t('New area')" :disabled="!draw" @click="newArea"><UiIcon name="add" :size="null" /></UiButton>
        <UiButton variant="action" class="areas-panel__icon-button" data-areas-action="import" :label="t('Import a file')" :disabled="!geoImport" @click="openPicker"><UiIcon name="upload" :size="null" /></UiButton>
        <UiButton variant="action" class="areas-panel__icon-button" data-areas-action="group" :label="t('New group')" @click="newGroup"><UiIcon name="category" :size="null" /></UiButton>
        <input ref="picker" type="file" data-areas-picker :accept="importAccept(takesPictures)" multiple hidden :aria-label="takesPictures ? t('Choose map files or pictures') : t('Choose GeoJSON, KML, KMZ, GPX or Shapefile files')" @change="pick">
      </div>
      <DrawSettings v-if="drawing" />
      <p v-if="empty" class="areas-panel__empty" data-areas-empty>{{ t('Draw an area or import a file') }}</p>
      <!-- A file with nothing to list (a ground overlay only) still shows. -->
      <template v-if="!empty || model.fileCount">
        <div v-if="picking" class="areas-panel__summary areas-panel__picking" data-areas-picking>
          <span class="areas-panel__selected">{{ t('Pick an area for {workflow}', { workflow: picking.label }) }}</span>
          <UiButton variant="action" data-areas-pick-cancel @click="cancelPick">{{ t('Cancel') }}</UiButton>
        </div>
        <div v-else-if="selecting" class="areas-panel__summary areas-panel__selecting" data-areas-selecting>
          <span class="areas-panel__selected">{{ selectedText }}</span>
          <template v-if="!confirming">
            <UiButton variant="action" data-areas-select-all @click="toggleAll">{{ allTicked ? t('Deselect all') : t('Select all') }}</UiButton>
            <UiButton variant="action" tone="danger" class="areas-panel__icon-button" ref="confirmTrigger" data-areas-remove :label="t('Remove')" :disabled="selectedCount === 0" @click="confirming = true"><UiIcon name="delete" :size="null" /></UiButton>
            <UiButton variant="action" data-areas-done @click="stopSelecting">{{ t('Cancel') }}</UiButton>
          </template>
        </div>
        <div v-else class="areas-panel__summary">
          <span data-areas-summary>{{ summary }}</span>
          <UiSelect size="small" :model-value="sort" class="areas-panel__sort" :aria-label="t('Sort areas')" :options="sortOptions" @update:model-value="(value) => (sort = value)" />
          <UiButton variant="action" class="areas-panel__icon-button" data-areas-action="remove" :label="t('Remove')" @click="startSelecting"><UiIcon name="delete" :size="null" /></UiButton>
        </div>
        <div v-if="selecting && confirming" class="areas-panel__confirm" role="alertdialog" data-owns-escape @keydown.esc.stop.prevent="cancelConfirm" :aria-label="t('Remove')">
          <span class="areas-group__ask" data-areas-ask>{{ tn(selectedCount, 'Remove {count} selected?', 'Remove {count} selected?', { count: formatNumber(selectedCount) }) }}</span>
          <span v-for="line in selectedFileLines" :key="line.id" class="areas-group__ask" data-areas-ask-file>{{ line.text }}</span>
          <UiButton variant="action" tone="danger" data-areas-confirm-remove @click="deleteSelected">{{ t('Remove') }}</UiButton>
          <UiButton variant="action" ref="cancelButton" data-areas-keep @click="cancelConfirm">{{ t('Cancel') }}</UiButton>
        </div>
        <!-- A picture is no place for a Setup to pick. -->
        <ul v-if="model.pictures.length && !picking" class="areas-group__rows view-context__block-rows" data-area-pictures>
          <li v-for="picture in model.pictures" :key="picture.id" class="areas-rows__item" :class="{ 'areas-row--hidden': picture.hidden }">
            <UiCheckbox v-if="selecting" class="areas-tick" :model-value="tickedFiles.has(picture.id)" :input-attrs="{ 'data-area-tick-file': picture.id, 'aria-label': t('Select {name}', { name: picture.name }) }" @update:model-value="(on) => setTick('file', picture.id, on)" />
            <UiButton class="areas-row" :data-area-picture="picture.id" @click="pictureClick(picture)">
              <img v-if="picture.thumbnail" class="areas-row__thumbnail" :src="picture.thumbnail" alt="">
              <span class="areas-row__text">
                <span class="nearby-lists__name areas-row__name" :title="picture.name">{{ picture.name }}</span>
                <span v-if="picture.note" class="areas-row__latest">{{ picture.note }}</span>
              </span>
              <span v-if="picture.warning" class="areas-row__warning" role="img" :aria-label="picture.warning" :title="picture.warning"><UiIcon name="warning" :size="null" /></span>
            </UiButton>
            <template v-if="!selecting">
              <UiToggle v-if="picture.hasPlace" data-area-visibility :pressed="!picture.hidden" :label="t('Show {name}', { name: picture.name })" @click="display.act('toggleGeoImport', picture.id)" />
              <UiButton class="areas-group__action areas-row__more" data-area-more :aria-expanded="String(menuFor === picture.id)" :label="t('More for {name}', { name: picture.name })" @click="toggleMenu(picture)"><UiIcon name="more_vert" :size="null" /></UiButton>
            </template>
            <div v-if="menuFor === picture.id" class="areas-group__menu areas-row__menu">
              <UiButton v-if="picture.hasPlace" variant="action" data-area-menu="zoom" @click="fromMenu('flyToGeoImport', picture)"><UiIcon name="my_location" :size="null" />{{ t('Fly to') }}</UiButton>
              <UiButton variant="action" data-area-menu="remove" @click="fromMenu('removeGeoImport', picture)"><UiIcon name="close" :size="null" />{{ t('Remove') }}</UiButton>
            </div>
          </li>
        </ul>
        <section v-for="group in model.groups" :key="group.id" class="areas-group" :data-area-group="group.id" :class="{ 'areas-group--hidden': !groupVisible(group) }">
          <div class="areas-group__head">
            <UiCheckbox v-if="selecting && group.type === 'file'" class="areas-tick" :model-value="tickedFiles.has(group.id)" :input-attrs="{ 'data-area-tick-file': group.id, 'aria-label': t('Select {name}', { name: group.title }) }" @update:model-value="(on) => setTick('file', group.id, on)" />
            <input v-if="naming && group.folderId === naming" v-model="nameDraft" class="areas-group__name" data-area-group-name data-owns-escape :aria-label="t('Group name')" maxlength="80" @keydown="nameKey" @blur="finishNaming(true)">
            <UiButton v-else class="areas-group__fold" data-area-fold :aria-controls="isOpen(group) && group.rows.length ? `area-rows-${encodeURIComponent(group.id)}` : undefined" :aria-expanded="String(isOpen(group))" :label="isOpen(group) ? t('Fold {name}', { name: group.title }) : t('Open {name}', { name: group.title })" @click="areas.toggleGroup(group.id, group.foldedByDefault)">
              <UiIcon name="chevron_right" :size="null" />
              <UiIcon class="areas-group__mark" :name="group.icon" :size="null" />
              <span class="areas-group__title" :title="group.title">{{ group.title }}</span>
              <span v-if="group.note" class="areas-group__note" data-area-group-note>{{ group.note }}</span>
              <span class="areas-group__count">{{ countText(group) }}</span>
            </UiButton>
            <UiToggle data-area-visibility :pressed="groupVisible(group)" :label="t('Show {name}', { name: group.title })" @click="toggleGroupVisible(group)" />
            <UiButton v-if="group.type === 'file' || group.type === 'folder'" class="areas-group__action" data-area-more :aria-expanded="String(menuFor === group.id)" :aria-controls="linesFor === group.id ? `area-lines-${group.id}` : undefined" :label="t('More for {name}', { name: group.title })" @click="toggleMenu(group)"><UiIcon name="more_vert" :size="null" /></UiButton>
          </div>
          <p v-if="group.converted" class="areas-group__converted" data-area-group-converted>{{ group.converted }}</p>
          <div v-if="menuFor === group.id && group.type === 'folder'" class="areas-group__menu">
            <UiButton variant="action" data-area-menu="rename" @click="renameGroup(group)"><UiIcon name="edit" :size="null" />{{ t('Rename') }}</UiButton>
            <UiButton variant="action" data-area-menu="remove-group" @click="removeGroup(group)"><UiIcon name="delete" :size="null" />{{ t('Remove group') }}</UiButton>
          </div>
          <div v-else-if="menuFor === group.id" class="areas-group__menu">
            <UiButton variant="action" data-area-menu="zoom" @click="fromMenu('flyToGeoImport', group)"><UiIcon name="my_location" :size="null" />{{ t('Zoom to all') }}</UiButton>
            <UiButton v-if="fieldNamesOf(group).length" variant="action" data-area-menu="lines" :aria-controls="`area-lines-${group.id}`" @click="chooseLines(group)"><UiIcon name="edit" :size="null" />{{ t('Choose lines for this file') }}</UiButton>
            <UiButton variant="action" data-area-menu="remove" @click="fromMenu('removeGeoImport', group)"><UiIcon name="delete" :size="null" />{{ t('Remove file') }}</UiButton>
          </div>
          <FileLinesPicker v-if="linesFor === group.id && group.type === 'file'" :id="`area-lines-${group.id}`" :names="fieldNamesOf(group)" :model-value="fileOf(group.id)?.lines ?? []" :label="t('Choose lines for this file')" @update:model-value="(names) => display.act('setGeoImportLines', group.id, names)" @close="linesFor = null" />
          <template v-if="isOpen(group)">
            <ul v-if="group.rows.length" :id="`area-rows-${encodeURIComponent(group.id)}`" class="areas-group__rows view-context__block-rows">
              <li v-for="row in pageRows(group)" :key="row.id" class="areas-rows__item" :class="{ 'areas-row--hidden': row.hidden }">
                <UiCheckbox v-if="selecting && row.source === 'drawn'" class="areas-tick" :model-value="tickedShapes.has(row.id)" :input-attrs="{ 'data-area-tick': row.id, 'aria-label': t('Select {name}', { name: row.name }) }" @update:model-value="(on) => setTick('shape', row.id, on)" />
                <!-- Away from its file's group, a feature shows its file's tick: the file goes whole. -->
                <UiCheckbox v-else-if="selecting && group.type !== 'file'" class="areas-tick" :model-value="tickedFiles.has(row.importId)" :input-attrs="{ 'data-area-tick-row-file': row.importId, 'aria-label': t('Select {name}', { name: fileName(row.importId) }) }" @update:model-value="(on) => setTick('file', row.importId, on)" />
                <UiButton class="areas-row" :data-area-id="row.id" @click="rowClick(group, row)">
                  <span class="areas-row__swatch" :style="{ background: swatch(row.color) }" aria-hidden="true"></span>
                  <UiIcon class="areas-row__kind" :name="row.icon" :size="null" />
                  <span class="areas-row__text">
                    <span class="nearby-lists__name areas-row__name" :title="row.name">{{ rowName(row) }}</span>
                    <span v-if="row.latestText" class="areas-row__latest">{{ row.latestText }}</span>
                  </span>
                  <span v-if="row.sizeText" class="nearby-lists__meta areas-row__size">{{ row.sizeText }}</span>
                  <span v-if="row.runCount" class="areas-row__runs" :title="tn(row.runCount, '{count} run', '{count} runs', { count: formatNumber(row.runCount) })"><UiIcon name="play_circle" :size="null" />{{ formatNumber(row.runCount) }}</span>
                </UiButton>
                <UiButton v-if="!selecting && !picking" class="areas-group__action areas-row__more" :data-area-row-more="row.id" :aria-expanded="String(rowMenuFor === row.id)" :label="t('More for {name}', { name: row.name })" @click="toggleRowMenu(row)"><UiIcon name="more_vert" :size="null" /></UiButton>
                <div v-if="rowMenuFor === row.id" class="areas-group__menu areas-row__menu">
                  <UiButton v-for="folder in folders.filter((entry) => entry.id !== row.folderId)" :key="folder.id" variant="action" :data-area-move-to="folder.id" @click="moveRow(row, folder.id)"><UiIcon name="category" :size="null" />{{ t('Move to {name}', { name: folder.name }) }}</UiButton>
                  <UiButton v-if="row.folderId" variant="action" data-area-move-out @click="moveRow(row, null)"><UiIcon name="close" :size="null" />{{ t('Take out of {name}', { name: folderName(row.folderId) }) }}</UiButton>
                  <UiButton variant="action" data-area-move-new @click="moveRowToNew(row)"><UiIcon name="add" :size="null" />{{ t('New group') }}</UiButton>
                </div>
              </li>
            </ul>
            <p v-else-if="group.type !== 'file' || group.count > 0" class="areas-group__none">{{ group.type === 'folder' && group.count === 0 ? t('Move areas here from a row’s menu') : t('No matches') }}</p>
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
