<script setup>
// Context ▸ Areas: every place the person drew or brought in. A header with
// search, New area (+, draws a rectangle and opens it) and Import (upload);
// Draw's settings while Draw is on; how many there are and the sort; then
// one group for the drawn shapes and one per imported file, each folded or
// open (a group over 20 opens folded), ten rows to a page. A row opens the
// area's page (areas.openId). The model is areaList.js.
import { computed, reactive, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { formatNumber, t, tn } from '../../../i18n/index.js';
import { DRAW_COLOR_CSS } from '../../../annotations/drawMarks.js';
import { GEO_FILE_ACCEPT } from '../../../data/geoFileImport.js';
import { areaGroups } from '../../areaList.js';
import UiButton from '../../kit/UiButton.vue';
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
const { query, sort, openId } = storeToRefs(areas);
const { runs } = storeToRefs(useRunsStore());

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

// Remove all, from the Drawn group's menu, asks once: Draw has no undo.
const confirming = ref(false);
function askRemoveAll() {
  menuFor.value = null;
  confirming.value = true;
}
function removeAll() {
  confirming.value = false;
  for (const mark of draw.value?.marks ?? []) display.act('removeDrawMark', mark.id);
}
// The question is about the shapes it was asked about: a new or removed one asks again.
watch(() => draw.value?.marks?.length ?? 0, () => (confirming.value = false));

async function newArea() {
  let markId = null;
  try {
    markId = await display.act('drawOnce', { shape: 'rect', openCard: false });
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
        <UiButton class="areas-panel__icon-button" data-areas-action="new" :label="t('New area')" :disabled="!draw" @click="newArea"><UiIcon name="add" :size="null" /></UiButton>
        <UiButton class="areas-panel__icon-button" data-areas-action="import" :label="t('Import a file')" :disabled="!geoImport" @click="openPicker"><UiIcon name="upload" :size="null" /></UiButton>
        <input ref="picker" type="file" data-areas-picker :accept="GEO_FILE_ACCEPT" multiple hidden :aria-label="t('Choose GeoJSON, KML, KMZ or GPX files')" @change="pick">
      </div>
      <DrawSettings v-if="drawing" />
      <p v-if="empty" class="areas-panel__empty" data-areas-empty>{{ t('Draw an area or import a file') }}</p>
      <template v-else>
        <div class="areas-panel__summary">
          <span data-areas-summary>{{ summary }}</span>
          <UiSelect :model-value="sort" class="areas-panel__sort" :aria-label="t('Sort areas')" :options="sortOptions" @update:model-value="(value) => (sort = value)" />
        </div>
        <section v-for="group in model.groups" :key="group.id" class="areas-group" :data-area-group="group.id" :class="{ 'areas-group--hidden': !groupVisible(group) }">
          <div class="areas-group__head">
            <UiButton class="areas-group__fold" data-area-fold :aria-expanded="String(isOpen(group))" :label="isOpen(group) ? t('Fold {name}', { name: group.title }) : t('Open {name}', { name: group.title })" @click="areas.toggleGroup(group.id, group.foldedByDefault)">
              <UiIcon :name="isOpen(group) ? 'expand_more' : 'chevron_right'" :size="null" />
              <span v-if="group.color" class="areas-group__swatch" :style="{ background: swatch(group.color) }" aria-hidden="true"></span>
              <UiIcon v-else class="areas-group__mark" name="draw" :size="null" />
              <span class="areas-group__title" :title="group.title">{{ group.title }}</span>
              <span class="areas-group__count">{{ countText(group) }}</span>
            </UiButton>
            <UiButton class="areas-group__action" data-area-visibility :pressed="groupVisible(group)" :label="groupVisible(group) ? t('Hide {name}', { name: group.title }) : t('Show {name}', { name: group.title })" @click="toggleGroupVisible(group)"><UiIcon :name="groupVisible(group) ? 'visibility' : 'visibility_off'" :size="null" /></UiButton>
            <UiButton class="areas-group__action" data-area-more :aria-expanded="String(menuFor === group.id)" :label="t('More for {name}', { name: group.title })" @click="toggleMenu(group)"><UiIcon name="more_vert" :size="null" /></UiButton>
          </div>
          <div v-if="menuFor === group.id && group.id === 'drawn'" class="areas-group__menu">
            <UiButton variant="action" size="compact" data-area-menu="remove-all" @click="askRemoveAll"><UiIcon name="delete" :size="null" />{{ t('Remove all') }}</UiButton>
          </div>
          <div v-else-if="menuFor === group.id" class="areas-group__menu">
            <UiButton variant="action" size="compact" data-area-menu="zoom" @click="fromMenu('flyToGeoImport', group)"><UiIcon name="my_location" :size="null" />{{ t('Zoom to all') }}</UiButton>
            <UiButton variant="action" size="compact" data-area-menu="remove" @click="fromMenu('removeGeoImport', group)"><UiIcon name="close" :size="null" />{{ t('Remove file') }}</UiButton>
          </div>
          <div v-if="group.id === 'drawn' && confirming" class="areas-group__menu areas-group__confirm" role="alertdialog" :aria-label="t('Remove all')">
            <span class="areas-group__ask" data-drawn-ask>{{ t('Remove all drawn shapes?') }}</span>
            <UiButton variant="action" size="compact" tone="danger" data-drawn-remove-all @click="removeAll">{{ t('Remove all') }}</UiButton>
            <UiButton variant="action" size="compact" data-drawn-cancel @click="confirming = false">{{ t('Cancel') }}</UiButton>
          </div>
          <template v-if="isOpen(group)">
            <ul v-if="group.rows.length" class="areas-group__rows view-context__block-rows">
              <li v-for="row in pageRows(group)" :key="row.id" :class="{ 'areas-row--hidden': row.hidden }">
                <UiButton class="areas-row" :data-area-id="row.id" @click="areas.openArea(row.id)">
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
