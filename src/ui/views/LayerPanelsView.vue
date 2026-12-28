<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useLayerFinderStore } from '../stores/layerFinder.js';
import { storeToRefs } from 'pinia';
import { t } from '../../i18n/index.js';
import UiButton from '../kit/UiButton.vue';
import RailPanel from '../rail/RailPanel.vue';
import { useSceneSharingStore } from '../stores/sceneSharing.js';
import { useSceneStore } from '../stores/scenes.js';
import { STORY_TAG_LIMIT, STORY_TAGS } from '../../scenes/storyTags.js';
import { vClassToggle } from '../rail/classToggle.js';
import { followRootClass } from '../rail/rootClass.js';
import SceneDialog from './panels/SceneDialog.vue';
import SceneOptions from './SceneOptions.vue';
import SceneShotList from './SceneShotList.vue';
import DrawControls from './panels/DrawControls.vue';
import GeoImport from './panels/GeoImport.vue';
import WorkflowsSection from './panels/WorkflowsSection.vue';
import UiSelect from '../kit/UiSelect.js';
import LayerSectionIndex from './panels/LayerSectionIndex.vue';
import LayerFinder from './panels/LayerFinder.vue';
import SmartLayersSwitch from './panels/SmartLayersSwitch.vue';
import DataLibraryBrowse from './panels/DataLibraryBrowse.vue';

const finder = useLayerFinderStore();
const toggleList = ref(null);
let detachFinderControls;
onMounted(() => {
  detachFinderControls = finder.attachControls(toggleList.value);
});
onBeforeUnmount(() => detachFinderControls?.());

// Scene sharing (src/scenes/sharing.js) offers its authoring bar and presents
// its dialog through this store; without this view, neither is drawn.
const { toolbar, dialog } = storeToRefs(useSceneSharingStore());
// SceneControls presents the Scene panel's buttons, status and progress and
// answers the buttons through the store.
const scenes = useSceneStore();
const { panel: scene, currentScene } = storeToRefs(scenes);
const off = (name) => scene.value?.disabled[name] ?? false;
// The current scene's Stories tags; a chip not yet on is off at the limit.
const tagOn = (tag) => currentScene.value?.storyTags?.includes(tag) ?? false;
const tagOff = (tag) =>
  off('tags') ||
  (!tagOn(tag) &&
    (currentScene.value?.storyTags?.length ?? 0) >= STORY_TAG_LIMIT);
// The hidden file input is the IMPORT button's chooser, open only while an
// owner presents the panel. It is cleared once the import settles, so the same
// file can be chosen again, unless the owner went away meanwhile.
function chooseImport(input) {
  if (scenes.attached) input.click();
}
async function importChosen(event) {
  const input = event.currentTarget;
  const file = input.files?.[0];
  if (!file || !scenes.attached) return;
  await scenes.act('importFile', file);
  if (scenes.attached) input.value = '';
}
// The Cockpit's pitch ladder gives way while a panel in the stack is open
// (cockpit.css), through a class on the page root (src/ui/rail/rootClass.js).
// Panels move in and out of the stack at run time, so its children are
// followed as they come and go.
const stack = ref(null);
let stopOpenClass = null;
onMounted(() => {
  const el = stack.value;
  stopOpenClass = followRootClass(
    el.ownerDocument,
    'left-panel-open',
    () =>
      el.isConnected &&
      [...el.children].some((child) =>
        child.matches('.panel-collapsible:not(.collapsed)'),
      ),
    (observer) => {
      observer.observe(el, { childList: true });
      for (const child of el.children)
        observer.observe(child, { attributes: true, attributeFilter: ['class'] });
    },
  );
});
onBeforeUnmount(() => stopOpenClass?.());
</script>

<template>
  <div id="left-panel-stack" ref="stack" class="ui-scroll">
  <!-- Data Layer Toggle Panel -->
  <RailPanel id="data-panel" start-collapsed class="active" :title="t('DATA LAYERS')">
    <template #actions><LayerFinder part="buttons" /></template>
    <SmartLayersSwitch />
    <LayerFinder part="bar" />
    <div id="data-toggles" ref="toggleList" class="data-toggle-list ui-scroll"></div>
    <LayerSectionIndex />
    <!-- Data Library: Browse and its dialog (src/ui/libraryBrowser.js). -->
    <DataLibraryBrowse />
  </RailPanel>

  <!-- TOOLS (id kept from its old name, Utilities), in sections like Data
       Layers, by what a tool looks at (WORKFLOW_SECTIONS): Map tools (Import,
       Draw and Directions; where no Directions workflow is installed,
       LayerPanel renders its layer row in the list below), Satellites &
       imagery, then the sections only workflows fill, each shown once it has
       a row. Workflows holds those that name no section. -->
  <RailPanel id="utilities-panel" start-collapsed :title="t('TOOLS')" title-tag="h2" :hint="t('Your own files and drawings, imagery and workflows')" scroll>
    <section class="tools-section" data-section="map" :aria-label="t('Map tools')">
      <h3 class="data-layer-group-heading tools-heading" data-group="map">{{ t('Map tools') }}</h3>
      <div class="utilities-tools"><GeoImport /><DrawControls /></div>
      <WorkflowsSection section="map" />
      <div id="utilities-toggles" class="data-toggle-list utilities-list"></div>
    </section>
    <section class="tools-section" data-section="imagery" :aria-label="t('Satellites & imagery')">
      <h3 class="data-layer-group-heading tools-heading" data-group="imagery">{{ t('Satellites & imagery') }}</h3>
      <WorkflowsSection section="imagery" />
      <div id="tools-imagery-toggles" class="data-toggle-list utilities-list"></div>
    </section>
    <WorkflowsSection section="movement" :heading="t('Ships & aircraft')" />
    <WorkflowsSection section="heat" :heading="t('Fire & heat')" />
    <WorkflowsSection section="places" :heading="t('Places & news')" />
    <WorkflowsSection section="cameras" :heading="t('Cameras')" />
    <WorkflowsSection />
  </RailPanel>


  <!-- Scene Director Panel -->
  <RailPanel id="scene-panel" start-collapsed v-class-toggle="{ running: scene?.running, 'has-shots': scene?.hasShots }" :title="t('AUTHORING')" :hint="t('Create and edit scenes')" scroll>
      <p class="scene-step-heading">{{ t('SCENE') }}</p>
      <div class="scene-controls">
        <UiSelect class="gev-field" id="scene-select" :aria-label="t('Scene')" :disabled="off('select')" @update:model-value="scenes.act('selectScene', $event)"><SceneOptions /></UiSelect>
        <UiButton size="regular" id="scene-new-btn" type="button" :disabled="off('new')" @click="scenes.act('create')" class="gev-action-button scene-btn" :title="t('Start a new, empty scene')">{{ t('NEW SCENE') }}</UiButton>
        <UiButton size="regular" tone="danger" id="scene-delete-btn" type="button" :disabled="off('delete')" @click="scenes.act('deleteScene')" class="gev-action-button gev-action-button--danger scene-btn scene-btn-danger" :title="t('Delete this scene and all of its shots')">{{ t('DELETE') }}</UiButton>
      </div>
      <p class="scene-step-heading">{{ t('SHOTS') }}</p>
      <div class="scene-controls">
        <UiButton size="regular" variant="primary" id="scene-capture-btn" type="button" :disabled="off('capture')" @click="scenes.act('capture')" class="gev-action-button scene-btn scene-btn-primary" :title="t('Add the current view, style and layers as the next shot')">{{ t('+ CAPTURE SHOT') }}</UiButton>
        <UiButton size="regular" id="scene-update-shot-btn" type="button" :disabled="off('update')" @click="scenes.act('update')" class="gev-action-button scene-btn" :title="t('Replace the selected shot with the current view')">{{ t('UPDATE SHOT') }}</UiButton>
      </div>
      <SceneShotList />
      <p class="scene-shot-hint">{{ t('Click a shot to go to it, double-click to rename.') }}</p>
      <p class="scene-step-heading">{{ t('PREVIEW') }}</p>
      <div class="scene-controls">
        <UiButton size="regular" variant="primary" id="scene-start-btn" type="button" class="gev-action-button scene-btn scene-btn-primary" :title="t('Play from this scene through the rest of the project')" :disabled="off('start')" @click="scenes.act('start')">{{ scene?.playLabel ?? t('PLAY', { context: 'scene' }) }}</UiButton>
        <UiButton size="regular" tone="danger" id="scene-stop-btn" type="button" :disabled="off('stop')" @click="scenes.act('stop')" class="gev-action-button gev-action-button--danger scene-btn scene-btn-danger" :title="t('Stop playback (Esc)')">{{ t('STOP') }}</UiButton>
        <UiButton size="regular" id="scene-next-btn" type="button" :disabled="off('next')" @click="scenes.act('next')" class="gev-action-button scene-btn" :title="t('Play the shot after the selected one, moving on to the next scene when needed')">{{ t('NEXT') }}</UiButton>
      </div>
      <p class="scene-step-heading">{{ t('SAVE & SHARE') }}</p>
      <div class="scene-controls scene-tag-chips" role="group" :aria-label="t('Stories tags')">
        <UiButton v-for="tag in STORY_TAGS" :key="tag" type="button" variant="chip" size="compact" class="scene-tag-chip" :pressed="tagOn(tag)" pressed-class="active" :disabled="tagOff(tag)" @click="scenes.act('tag', tag)">{{ t(tag) }}</UiButton>
      </div>
      <div class="scene-controls scene-story-controls">
        <img v-if="currentScene?.storyThumb" id="scene-thumb-preview" class="scene-thumb-preview" :src="currentScene.storyThumb" :alt="t('Story thumbnail')" width="64" height="36" />
        <span v-else class="scene-thumb-preview scene-thumb-empty" aria-hidden="true"></span>
        <UiButton size="regular" id="scene-thumb-btn" type="button" :disabled="off('thumb')" @click="scenes.act('thumb')" class="gev-action-button scene-btn" :title="t('Use the current view as the Stories card image')">{{ t('THUMBNAIL') }}</UiButton>
        <UiButton size="regular" id="scene-stories-btn" type="button" :disabled="off('stories')" @click="scenes.act('stories')" class="gev-action-button scene-btn" :title="scene?.inStories ? t('Take this scene off the Stories page') : t('Show this scene on the Stories page')">{{ scene?.inStories ? t('REMOVE FROM STORIES') : t('SAVE TO STORIES') }}</UiButton>
      </div>
      <div class="scene-controls scene-file-controls">
        <UiButton size="regular" id="scene-export-btn" type="button" :disabled="off('export')" @click="scenes.act('export')" class="gev-action-button scene-btn" :title="t('Download every scene as a JSON file you can import later')">{{ t('EXPORT') }}</UiButton>
        <UiButton size="regular" id="scene-import-btn" type="button" :disabled="off('import')" @click="chooseImport($refs.sceneFile)" class="gev-action-button scene-btn" :title="t('Load scenes from an exported JSON file')">{{ t('IMPORT') }}</UiButton>
        <UiButton size="regular" id="scene-download-btn" type="button" :disabled="off('download')" @click="scenes.act('download')" class="gev-action-button scene-btn" :title="t('Download the timing log of the last play')">{{ t('RUN LOG') }}</UiButton>
        <input ref="sceneFile" type="file" id="scene-import-file" :accept="scene?.importAccept ?? 'application/json,.json'" hidden @change="importChosen" />
      </div>
      <div v-if="toolbar" data-director-authoring class="scene-controls">
        <UiButton size="regular" type="button" class="gev-action-button scene-btn" :disabled="off('details')" :title="t('Edit anchors, data packs and shot details')" @click="toolbar.edit()">{{ t('EDIT DETAILS') }}</UiButton>
        <UiButton size="regular" type="button" class="gev-action-button scene-btn" :disabled="off('share')" :title="t('Download this scene as JSON or an asset bundle')" @click="toolbar.share()">{{ t('SHARE SCENE') }}</UiButton>
      </div>
      <div class="scene-progress">
        <div id="scene-progress-fill" :style="scene ? { width: `${scene.progress}%` } : undefined">{{ scene?.progress ?? 0 }}%</div>
      </div>
      <div id="scene-status" role="status" aria-live="polite">{{ scene?.status ?? t('Ready') }}</div>
  </RailPanel>

  </div>
  <Teleport to="body">
    <SceneDialog v-if="dialog" :key="dialog.id" :view="dialog" />
  </Teleport>
</template>
