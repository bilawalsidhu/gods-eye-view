<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch, watchEffect } from 'vue';
import { placeStreetLevelViewer, registerStreetLevelViewerHome, returnStreetLevelViewerHome } from '../streetLevelViewerPlacement.js';
import StreetLevelPhotoViewer from './panels/StreetLevelPhotoViewer.vue';
import { isContextRailModeCovered } from '../mobileSheets.js';
import { STREET_LEVEL_LAYER } from '../streetLevelEvents.js';
import StreetLevelViewer from './panels/StreetLevelViewer.vue';
import StreetLevelConsentNotice from './panels/StreetLevelConsentNotice.vue';
import { storeToRefs } from 'pinia';
import { formatNumber, t } from '../../i18n/index.js';
import { waitForSignal } from '../../sources/requestDeadline.js';
import RailPanel from '../rail/RailPanel.vue';
import { vClassToggle } from '../rail/classToggle.js';
import { useBhoteKoshiPanelStore } from '../stores/bhoteKoshiPanel.js';
import { usePanelChromeStore } from '../stores/panelChrome.js';
import { missionCardKey, sayWords, useEntityCardStore } from '../stores/entityCard.js';
import { useSceneStore } from '../stores/scenes.js';
import { usePinnedStore } from '../stores/pinned.js';
import { useCctvStore } from '../stores/cctv.js';
import { useContextStore } from '../stores/context.js';
import { useDisplayStore } from '../stores/display.js';
import { useCockpitStore } from '../stores/cockpit.js';
import { useRadioStore } from '../stores/radio.js';
import { useRunsStore } from '../stores/runs.js';
import { useAreasStore } from '../stores/areas.js';
import { useDrawnShapeCards } from '../drawnShapeCards.js';
import BhoteKoshiPanel from './panels/BhoteKoshiPanel.vue';
import EntityCard from './panels/EntityCard.vue';
import ViewContext from './panels/ViewContext.vue';
import MissionDetail from './panels/MissionDetail.vue';
import PinnedGrid from './panels/PinnedGrid.vue';
import RunsPanel from './panels/RunsPanel.vue';
import AreasPanel from './panels/AreasPanel.vue';
import PinUndoNotice from './panels/PinUndoNotice.vue';
import RadioStations from './panels/RadioStations.vue';
import RadioMiniPlayer from './panels/RadioMiniPlayer.vue';
import LocalReceiverPlayer from './panels/LocalReceiverPlayer.vue';
import DockedView from './panels/DockedView.vue';
import CctvTools from './panels/CctvTools.vue';
import { placeCctvTools, registerCctvToolsHome, returnCctvToolsHome } from '../cctvToolsPlacement.js';
import { CAMERA_SETTINGS_EVENT, CONTEXT_MISSIONS_EVENT, CONTEXT_SHOW_VIEW_EVENT, CONTEXT_NEARBY_EVENT, escapeOwningDialogOpen } from '../contextEvents.js';
import { missionCardControl } from '../cardFocus.js';
import { useStreetLevelStore } from '../stores/streetLevel.js';
import { useDockedStore } from '../stores/docked.js';
import { stickyTeleportTarget, useRadioLayer } from '../radioContext.js';
import { runImageryHost } from '../imageryHost.js';
import { cockpitLauncherFocusTarget } from '../cockpitLauncherFocus.js';
import { useSpaceMissionsStore } from '../stores/spaceMissions.js';
import {
  CONTEXT_LISTS,
  contextListChoice,
  contextListPresence,
  leaveContextLists,
  listForLayer,
  listsOn,
  showContextList,
  shownContextList,
  shownList,
} from '../contextLists.js';
import RadioFold from './panels/RadioFold.vue';
import SdrCard from './panels/SdrCard.vue';
import CameraList from './panels/CameraList.vue';
import LivePanel from './panels/LivePanel.vue';
import StationPanel from './panels/StationPanel.vue';
import UiButton from '../kit/UiButton.vue';
import UiIcon from '../kit/UiIcon.vue';
import UiSearchField from '../kit/UiSearchField.vue';
import { closeContextSearch, contextNeedle, contextSearchOpen, contextSearchText } from '../contextSearch.js';
import { clearContextDockTop, placeContextDockTop } from '../contextDockTop.js';

// While the Bhote Koshi event is on, its panel is the rail's only content.
const { visiblePanel: bhotePanel } = storeToRefs(useBhoteKoshiPanelStore());
// The Scene runtime chip SceneControls presents while a scene plays.
const { panel: scenePanel } = storeToRefs(useSceneStore());
const sceneRuntime = computed(() => scenePanel.value?.runtime ?? '');
// Context shows what is picked, led by its hero; with nothing picked, it
// summarises the layers that are on around the view.
const entityCards = useEntityCardStore();
const { card: entityCard } = storeToRefs(entityCards);
const cameraListHost = ref(null);
// Recent Imagery's readout shows in Inspect's section while it is mounted.
const cameraListMatches = ref(false);
const cameraListScope = ref(null);
const radioListMatches = ref(false);
const radioStations = ref(null);
const cockpitRadioStations = ref(null);
const cameraListHome = ref(null);
const inlineCameraId = computed(() =>
  entityCard.value?.layerId === 'cctv' && !entityCards.fromPin && !entityCards.layerOff('cctv')
    ? entityCard.value.identity?.id ?? null
    : null,
);
const context = useContextStore();
const { phoneShell } = storeToRefs(useDisplayStore());
onMounted(() => {
  const body = globalThis.document?.body;
  if (body && globalThis.MutationObserver) {
    // Keep rail visibility current and undock when phone layout or Cockpit starts.
    bodyWatch = new MutationObserver(() => {
      railCovered.value = isContextRailModeCovered();
      if (docked.value && (body.classList.contains('mobile-shell') || body.classList.contains('cockpit-mode'))) setDocked(false);
    });
    bodyWatch.observe(body, { attributeFilter: ['class'] });
    railCovered.value = isContextRailModeCovered();
  }
  globalThis.document?.addEventListener('visibilitychange', updatePageVisibility);
  updatePageVisibility();
});
onBeforeUnmount(() => {
  bodyWatch?.disconnect();
  globalThis.document?.removeEventListener('visibilitychange', updatePageVisibility);
});
const missions = useSpaceMissionsStore();
// Keep the selected follow alive while Inspect shows Missions. A later pick
// or the end of the follow removes the temporary route back to that card.
const missionFollowGeneration = ref(null);
const missionsOverFollow = computed(() =>
  missions.enabled &&
  missionFollowGeneration.value === entityCards.selectionGeneration(),
);
// A request for Inspect's weather or imagery shows Inspect over the open
// card, with Back to it, until another pick.
const overviewGeneration = ref(null);
const overviewMissionId = ref(null);
const overviewOverCard = computed(() =>
  overviewGeneration.value !== null &&
  overviewGeneration.value === entityCards.selectionGeneration(),
);
const cardSetAside = computed(() => missionsOverFollow.value || overviewOverCard.value);
// A picked mission stands alone, as a picked flight does.
const missionShown = computed(() => Boolean(missions.enabled && missions.mission));
const missionSetAside = computed(() =>
  overviewMissionId.value !== null && missionShown.value && String(missions.mission.id) === overviewMissionId.value,
);
const missionVisible = computed(() => missionShown.value && !missionSetAside.value);
// An overview over a camera card shows the view's lists.
const shownCameraId = computed(() => cardSetAside.value || missionSetAside.value ? null : inlineCameraId.value);
// A mission's pin opens its place card, which carries the mission: the
// mission's own card opens over it once the layer is on and its index has
// the mission, once per opening, so a mission closed after that stays closed.
const pendingMissionPin = ref(null);
function openPinnedMission() {
  const id = pendingMissionPin.value;
  if (!id || !missions.enabled) return false;
  if (String(missions.mission?.id ?? '') === id) {
    // Its pin brings the mission forward from an overview over it.
    overviewMissionId.value = null;
    pendingMissionPin.value = null;
    return true;
  }
  if (!missions.selectMissionById(id, { keepView: true })) return false;
  pendingMissionPin.value = null;
  return true;
}
watch(
  () => (pendingMissionPin.value && missions.enabled
    ? missions.missionEntry(pendingMissionPin.value)?.index ?? null
    : null),
  (index) => {
    if (index !== null) openPinnedMission();
  },
);
watch(() => missions.mission?.id ?? null, (id) => {
  if (id !== null && pendingMissionPin.value && String(id) !== pendingMissionPin.value) pendingMissionPin.value = null;
});
// With a card open, turning Space Missions on keeps the view on its item
// instead of flying out to the whole globe.
watch(() => missions.layer, (layer, previous) => {
  if (previous && previous !== layer) previous.holdEntryFlight?.(null);
  layer?.holdEntryFlight?.(() => Boolean(entityCard.value));
}, { immediate: true });
onBeforeUnmount(() => missions.layer?.holdEntryFlight?.(null));
// Picking another item (a row, a marker) leaves the mission for its card;
// a mission's pin brings its own mission, in place of any other.
watch(() => entityCards.selectionGeneration(), () => {
  if (entityCards.missionKeptOver()) {
    pendingMissionPin.value = null;
    return;
  }
  pendingMissionPin.value = entityCard.value?.place?.missionId ?? null;
  if (openPinnedMission()) return;
  const layerId = entityCard.value?.layerId;
  if (missions.mission && layerId && layerId !== 'rocket-launches') missions.layer?.deselectMission?.();
});
// Focus goes with the mission card: to its Back or close when a list row
// opened it, and back to that row when the card closes.
let missionRow = null;
// The pick the mission card opened over: another pick takes focus itself.
let missionGeneration = null;
function focusMissionCard() {
  return nextTick(() =>
    missionCardControl(contextScroller.value)?.focus({ preventScroll: true }),
  );
}
// The list row a focused element is, as the close finds it again.
function listRowOf(element) {
  const row = element?.closest?.('#global-context-panel :is([data-list-key], [data-row-key])');
  if (!row) return null;
  return row.dataset.listKey !== undefined ? { field: 'listKey', key: row.dataset.listKey } : { field: 'rowKey', key: row.dataset.rowKey };
}
watch(
  () => missionShown.value && missions.mission?.id,
  (id, previous) => {
    const doc = globalThis.document;
    if (id && !previous) {
      const active = doc?.activeElement;
      const row = listRowOf(active);
      missionRow = row;
      missionGeneration = entityCards.selectionGeneration();
      if (!row && !active?.closest?.('#global-context-panel #entity-card')) return;
      void focusMissionCard();
    } else if (id && previous && id !== previous) {
      // A hop from Nearby or Back moves focus inside the replacement card; a
      // row of the list shown over the first mission becomes the row the
      // new one's close returns to.
      const active = doc?.activeElement;
      const inCard = active?.closest?.('#space-mission-panel');
      const row = !inCard && listRowOf(active);
      if (row) {
        missionRow = row;
        missionGeneration = entityCards.selectionGeneration();
      } else if (!inCard) return;
      void focusMissionCard();
    } else if (!id && previous) {
      const row = missionRow;
      missionRow = null;
      if (missionGeneration !== entityCards.selectionGeneration()) return;
      // This runs before the card leaves the page, so focus is still in it.
      const focused = doc?.activeElement;
      if (!focused?.closest?.('#space-mission-panel')) return;
      // Opened over a pick (no row): focus goes to that card's close.
      if (row === null) {
        void nextTick(() =>
          (contextScroller.value?.querySelector('.entity-card__close') ?? contextScroller.value)?.focus({ preventScroll: true }),
        );
        return;
      }
      // The list mounts and finds its page over a few frames.
      const selector = row.field === 'listKey' ? '[data-list-key]' : '[data-row-key]';
      const findRow = () => [...doc.querySelectorAll(`#global-context-panel ${selector}`)].find((button) => button.dataset[row.field] === row.key);
      void (async () => {
        await nextTick();
        if (missions.mission) return;
        // Keep focus on a control the user chose before the card left.
        const active = doc.activeElement;
        if (active && active !== doc.body && active.isConnected) return;
        // Focus lands at once on the row, the list or the panel. A row that
        // moved off the page (rescheduled) leaves focus on the list.
        const fallback = row.field === 'listKey' ? '#global-context-panel .nearby-missions li button' : '#entity-card .entity-card__close';
        const placed = findRow() ?? doc.querySelector(fallback) ?? contextScroller.value;
        placed?.focus({ preventScroll: true });
        // Brought into view: the card left the panel scrolled to its top.
        placed?.scrollIntoView?.({ block: 'nearest' });
        if (findRow()) return;
        for (let frame = 0; frame < 10 && !findRow(); frame += 1) await new Promise((done) => setTimeout(done, 16));
        // It moves on to the row once the list finds its page, unless the
        // person moved it meanwhile.
        if (missions.mission || doc.activeElement !== placed) return;
        const better = findRow() ?? doc.querySelector(fallback);
        if (better && better !== placed) {
          better.focus({ preventScroll: true });
          better.scrollIntoView?.({ block: 'nearest' });
        }
      })();
    }
  },
);
const viewContextShown = computed(() => !missionVisible.value && (!entityCard.value || Boolean(inlineCameraId.value) || cardSetAside.value || missionSetAside.value));
watch(missionsOverFollow, (showing) => {
  if (!showing) missionFollowGeneration.value = null;
});
watch(missionSetAside, (showing) => {
  if (!showing) overviewMissionId.value = null;
});
// An explicit mission replay can take the camera. Keep its controls on
// screen once there is no longer a followed card to return to.
watch(() => entityCards.isFollowing(), (following) => {
  if (!following && missionsOverFollow.value) entityCards.clear();
});
// A nonempty grid adds the Pinned tab.
const pinned = usePinnedStore();
// A drawn shape's card: from Draw's details button or a shape just finished.
onBeforeUnmount(useDrawnShapeCards({ display: useDisplayStore(), cards: entityCards, pinned, areas: useAreasStore() }));
const { pins, tab: pinnedTab } = storeToRefs(pinned);
// News adds the Lists tab while on. Its list stays mounted on other tabs.
// Space Missions has its roster in Inspect.
const lists = computed(() => listsOn(contextListPresence));
const listShown = shownContextList;
// A camera card adds a Camera settings tab while the Cameras layer is on.
const cameraSettingsAvailable = computed(() =>
  entityCard.value?.layerId === 'cctv' && Boolean(entityCard.value.identity?.id) && !entityCards.layerOff('cctv'),
);
const cctvState = useCctvStore();
// The enlarged view belongs to the camera card set aside by the overview.
const heldCameraId = computed(() =>
  shownCameraId.value === null && inlineCameraId.value && cctvState.previewPopups.includes(inlineCameraId.value)
    ? inlineCameraId.value : null,
);
const { settingsCameraId } = storeToRefs(cctvState);
const cameraSettingsShown = computed(() => cameraSettingsAvailable.value &&
  Boolean(settingsCameraId.value) && settingsCameraId.value === entityCard.value.identity.id &&
  settingsCameraId.value === cctvState.view?.activeCameraId);
// Analysis runs (src/workflows/): their tab shows while the session has
// runs, a workflow's Setup is open or the host has a note for them (one
// saying no saved run came back has no run to show it with), and is the
// active one from a run started, a Setup opened or a press on it until
// something else is shown.
const runsStore = useRunsStore();
const { runs: workflowRuns, shown: runsWanted, revealRevision: runsRevealRevision, setupWorkflowId, hostNote: runsHostNote } = storeToRefs(runsStore);
const runsTabAvailable = computed(() => workflowRuns.value.length > 0 || Boolean(setupWorkflowId.value) || Boolean(runsHostNote.value));
const runsShown = computed(() => runsWanted.value && runsTabAvailable.value);
const runsTabLabel = computed(() => (workflowRuns.value.length ? t('Runs · {n}', { n: formatNumber(workflowRuns.value.length) }) : t('Runs')));
// Areas: drawn shapes and imported files' features. The tab shows while
// there is one, or an imported file (one with only a ground overlay is
// hidden and removed there), or while Draw is on (a new shape has a home);
// with none, it stays out of the way of people who never draw or import.
const areasStore = useAreasStore();
const { shown: areasWanted, revealRevision: areasRevealRevision, attention: areasAttention } = storeToRefs(areasStore);
const { draw: drawShown, geoImport: geoImportShown } = storeToRefs(useDisplayStore());
const areaCount = computed(() =>
  (drawShown.value?.marks?.length ?? 0) +
  (geoImportShown.value?.files ?? []).reduce((n, file) => n + (file.count ?? 0), 0),
);
const areasTabAvailable = computed(
  () => areaCount.value > 0 || (geoImportShown.value?.files?.length ?? 0) > 0 || drawShown.value?.active === true,
);
const areasShown = computed(() => areasWanted.value && areasTabAvailable.value);
const areasTabLabel = computed(() => (areaCount.value ? t('Areas · {n}', { n: formatNumber(areaCount.value) }) : t('Areas')));
// An application's "something new here" (areas.setAttention): a dot on the
// tab, and said in its name for a screen reader.
const areasTabName = computed(() => (areasAttention.value ? t('{name}, with something new', { name: areasTabLabel.value }) : undefined));
const tab = computed(() =>
  runsShown.value ? 'runs' : areasShown.value ? 'areas' : listShown.value ? 'lists' : cameraSettingsShown.value ? 'camera' : pins.value.length ? pinnedTab.value : 'inspect',
);
const showInspect = computed(() => tab.value === 'inspect');
const searchAvailable = computed(() => showInspect.value || tab.value === 'camera');
const searchShown = computed(() => searchAvailable.value && contextSearchOpen.value);
watch(tab, (next) => context.setInspectorTab(next), { immediate: true, flush: 'sync' });
onBeforeUnmount(() => context.setInspectorTab('inspect'));
const tabIds = computed(() => [
  'inspect',
  ...(cameraSettingsAvailable.value ? ['camera'] : []),
  ...(lists.value.length ? ['lists'] : []),
  ...(areasTabAvailable.value ? ['areas'] : []),
  ...(runsTabAvailable.value ? ['runs'] : []),
  ...(pins.value.length ? ['pinned'] : []),
]);
// One rule for every list tab: its name and how many it holds, or, with
// nothing to count, why (as a tile says why it holds none).
const listLabel = (list) =>
  list.count !== null
    ? t('{name} · {count}', { name: t(list.label), count: formatNumber(list.count) })
    : list.reason
      ? t('{name} · {reason}', { name: t(list.label), reason: list.reason })
      : t(list.label);
const listTabLabel = computed(() => (lists.value.length > 1 ? t('Lists') : lists.value[0] ? listLabel(lists.value[0]) : ''));
function selectTab(id) {
  if (id === 'runs') return showRuns();
  runsStore.leave();
  if (id === 'areas') return showAreas();
  areasStore.leave();
  if (id === 'camera') return showCameraSettings();
  settingsCameraId.value = null;
  if (id === 'lists') showContextList(shownList(lists.value, contextListChoice.value));
  else pinned.show(id);
}
// The tools act on the active camera, so showing them for a camera card that
// is not the active camera's makes it active first.
async function showCameraSettings() {
  if (!cameraSettingsAvailable.value) return;
  const card = entityCard.value;
  if (cctvState.view?.activeCameraId !== card.identity.id) {
    entityCards.open(card.identity, { fromPin: entityCards.fromPin });
    await nextTick();
    if (!cameraSettingsAvailable.value || entityCard.value.key !== card.key || cctvState.view?.activeCameraId !== card.identity.id) return;
  }
  pinned.show('inspect');
  leaveContextLists();
  runsStore.leave();
  areasStore.leave();
  settingsCameraId.value = card.identity.id;
}
function showRuns() {
  settingsCameraId.value = null;
  leaveContextLists();
  areasStore.leave();
  runsStore.show();
}
function showAreas() {
  settingsCameraId.value = null;
  leaveContextLists();
  runsStore.leave();
  areasStore.show();
}
function revealCameraSettings() {
  if (!cameraSettingsAvailable.value) return;
  // On phones the Context sheet opens the panel as part of its normal reveal.
  chrome.act('reveal', 'global-context-panel');
  openContext();
  return showCameraSettings();
}
watch(cameraSettingsShown, (shown) => { if (!shown) settingsCameraId.value = null; });
onBeforeUnmount(() => { settingsCameraId.value = null; });
// Anything that shows Inspect or Pinned (a new pick, a station, a pin's
// tile) leaves the list tab.
onBeforeUnmount(
  pinned.$onAction(({ name }) => {
    if (name !== 'show') return;
    leaveContextLists();
    runsStore.leave();
    areasStore.leave();
    settingsCameraId.value = null;
  }),
);
// A list shown (a layer turned on, voice) leaves Camera settings too.
watch(listShown, (shown, previous) => {
  if (shown) {
    settingsCameraId.value = null;
    runsStore.leave();
    areasStore.leave();
  }
  else if (previous && !lists.value.length) pinned.show('inspect');
});
// A list layer a person turned on directly shows its list; one a link or a
// restore turned on does not take Context over.
const DIRECT_ON_MS = 15_000;
watch(
  () => entityCards.lastDirectOn,
  (direct, _, onCleanup) => {
    const list = listForLayer(direct?.layerId);
    if (!list) return;
    const open = () => {
      if (Date.now() - direct.at < DIRECT_ON_MS) showContextList(list);
    };
    if (contextListPresence[list]) open();
    else onCleanup(watch(() => Boolean(contextListPresence[list]), open, { once: true }));
  },
);
// Any list going while focus is on its sub-tab or in its list hands focus to
// the list that shows then: its sub-tab, or the Lists tab when it is the
// only one left. The Lists tab going is handled with the other tabs below.
watch(
  () => lists.value.map((list) => list.id),
  (ids, before) => {
    const doc = globalThis.document;
    const focused = doc?.activeElement;
    const gone = before.filter((id) => !ids.includes(id));
    const stripGone = ids.length === 1 && before.length > 1 && focused?.closest?.('.context-list-tabs');
    if (!ids.length || !(stripGone || gone.some((id) => focused?.closest?.(`#context-list-tab-${id}, #context-list-${id}`)))) return;
    void nextTick(() =>
      (doc.getElementById(`context-list-tab-${listShown.value}`) ?? doc.getElementById('context-tab-lists'))?.focus({ preventScroll: true }),
    );
  },
);
// A tab that goes while it has focus (Lists, when its last list
// layer goes off; Camera settings, when Cameras go off) hands focus to the
// tab that shows then, else Inspect, else Context's body.
watch(tabIds, (ids, before) => {
  const doc = globalThis.document;
  const gone = before.filter((id) => !ids.includes(id));
  const focused = doc?.activeElement;
  const stripGone = before.length > 1 && ids.length === 1 && focused?.closest('.context-pin-tabs--main');
  const focusLeaving = gone.some((id) => {
    if (focused?.closest(`#context-tab-${id}`)) return true;
    if (id === 'camera') return focused?.closest('#cctv-tools-slot');
    if (id === 'lists') return focused?.closest('#context-lists');
    if (id === 'runs') return focused?.closest('.workflow-runs');
    if (id === 'areas') return focused?.closest('.areas-panel');
    return false;
  });
  if (!stripGone && !focusLeaving) return;
  void nextTick(() =>
    (doc.getElementById(`context-tab-${tab.value}`) ?? doc.getElementById('context-tab-inspect') ?? contextScroller.value)?.focus({ preventScroll: true }),
  );
});
// Radio: with the layer on, its stations show in Context while nothing is
// picked; the station selected or heard is in the mini player as well,
// whatever Context shows. Tapping a pinned station plays it and leaves
// Radio as it is (pinnedStation.js).
const { module: radioModule, ui: radioUi } = useRadioLayer();
// Whether Context is showing the station list right now.
// On a phone Context is on screen only while its sheet is open; the phone
// shell publishes whether it is on and its open sheet.
const contextOnScreen = computed(() => !phoneShell.value?.enabled || phoneShell.value.sheet === 'context');
const radioListShown = computed(() =>
  Boolean(!cockpit.value?.active && contextOpen.value && showInspect.value && viewContextShown.value && !shownCameraId.value && radioUi.value?.enabled && contextOnScreen.value),
);
function showNearby(event) {
  if (event?.detail?.explicit) {
    showView({ detail: { inspect: true, overview: true } });
    event.detail.shown = contextViewShown.value && viewContextPresent.value && !shownCameraId.value;
    return;
  }
  entityCards.clear();
  // A mission standing alone goes with the pick, so the lists show.
  if (missionShown.value) missions.layer?.deselectMission?.();
  pinned.show('inspect');
}
// A globe station pick reveals its list only while Cockpit does not own the camera.
function showStations() {
  if (!cockpit.value?.active) showNearby();
}
// Radio turned on only brings Inspect forward: a picked (or followed) item
// stays, and its stations show once it is let go.
const showInspectTab = () => pinned.show('inspect');
function showMissions(event) {
  if (!missions.enabled) return;
  if (event?.detail?.explicit) {
    showNearby(event);
    return;
  }
  if (event?.detail?.keepFollow === false) overviewMissionId.value = null;
  const focusWasOnCard = globalThis.document?.activeElement?.closest('#entity-card');
  // A globe pick has already released the camera; the card's follow report can lag.
  missionFollowGeneration.value = event?.detail?.keepFollow !== false && entityCards.isFollowing()
    ? entityCards.selectionGeneration()
    : null;
  // The open card stays, as it does when any other layer turns on; its
  // nearby lists carry the missions.
  pinned.show('inspect');
  if (missionsOverFollow.value && focusWasOnCard)
    void nextTick(() => contextScroller.value?.querySelector('[data-missions-back]')?.focus());
}
watch(() => missions.enabled, (enabled) => {
  if (enabled || !globalThis.document?.activeElement?.closest('.nearby-missions, [data-missions-back]')) return;
  void nextTick(() => {
    const scroller = contextScroller.value;
    const target = scroller?.querySelector('.entity-card__close') ?? scroller?.querySelector('#context-tab-inspect') ?? scroller;
    target?.focus({ preventScroll: true });
  });
});
const missionBack = computed(() => {
  const to = entityCards.backTo;
  return to && missions.mission && to.key === missionCardKey(missions.mission.id) ? to : null;
});
function missionDetailBack() {
  if (missionBack.value) entityCards.back();
  else returnToFollowedCard();
}
function returnToMission() {
  overviewMissionId.value = null;
  void focusMissionCard();
}
function returnToFollowedCard() {
  overviewMissionId.value = null;
  missionFollowGeneration.value = null;
  overviewGeneration.value = null;
  // A mission picked over the follow goes with the list: once the followed
  // card is back, its replay and isolation would have no controls. The
  // layer keeps the follow (selection.js releases the camera only when
  // nothing is followed).
  // The close watcher restores a focused mission's originating row.
  const restoreRow = missionRow && globalThis.document?.activeElement?.closest?.('#space-mission-panel');
  if (missions.mission) missions.layer?.deselectMission?.();
  if (!restoreRow) void nextTick(() => contextScroller.value?.querySelector('.entity-card__close')?.focus({ preventScroll: true }));
}
onMounted(() => {
  globalThis.document?.addEventListener('gev:radio-selected', showStations);
  globalThis.document?.addEventListener('gev:radio-show-stations', showInspectTab);
  globalThis.document?.addEventListener(CONTEXT_NEARBY_EVENT, showNearby);
  globalThis.document?.addEventListener(CONTEXT_MISSIONS_EVENT, showMissions);
  globalThis.document?.addEventListener(CAMERA_SETTINGS_EVENT, revealCameraSettings);
});
onBeforeUnmount(() => {
  globalThis.document?.removeEventListener('gev:radio-selected', showStations);
  globalThis.document?.removeEventListener('gev:radio-show-stations', showInspectTab);
  globalThis.document?.removeEventListener(CONTEXT_NEARBY_EVENT, showNearby);
  globalThis.document?.removeEventListener(CONTEXT_MISSIONS_EVENT, showMissions);
  globalThis.document?.removeEventListener(CAMERA_SETTINGS_EVENT, revealCameraSettings);
});
// Arrow keys move between the tabs, as on any tab list: the next or the
// previous one, without wrapping; Home and End go to the first and the last.
function stepTab(event, ids, current) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return null;
  event.preventDefault();
  // The first tab comes first in reading order: left in left-to-right, right in RTL.
  const rtl = globalThis.getComputedStyle?.(event.currentTarget)?.direction === 'rtl';
  if (event.key === 'Home') return ids[0];
  if (event.key === 'End') return ids.at(-1);
  const step = event.key === (rtl ? 'ArrowRight' : 'ArrowLeft') ? -1 : 1;
  const at = Math.max(0, ids.indexOf(current));
  return ids[Math.min(ids.length - 1, Math.max(0, at + step))];
}
// The scrolling part of the tab row: its end fades while tabs are out of
// view there, and the selected tab is scrolled into view.
const tabStrip = ref(null);
const tabsClipped = ref(false);
function measureTabStrip() {
  const strip = tabStrip.value;
  // Right to left, scrollLeft runs from 0 down to negative values.
  tabsClipped.value = Boolean(strip && Math.abs(strip.scrollLeft) + strip.clientWidth < strip.scrollWidth - 1);
}
function onTabKey(event) {
  const next = stepTab(event, tabIds.value, tab.value);
  if (!next) return;
  selectTab(next);
  void nextTick(() => globalThis.document?.getElementById(`context-tab-${next}`)?.focus());
}
function onListKey(event) {
  const next = stepTab(event, lists.value.map((list) => list.id), listShown.value);
  if (!next) return;
  showContextList(next);
  void nextTick(() => globalThis.document?.getElementById(`context-list-tab-${next}`)?.focus());
}

// Desktop Esc clears the Inspect pick, then closes search, then reaches the
// panel's collapse handler. Each press handles one step.
const contextScroller = ref(null);
// On a phone the search field's own Esc closes the search: the field stops
// the key, so the sheet never sees it.
function onSearchEscape() {
  if (!globalThis.document?.body?.classList.contains('mobile-shell')) return;
  closeContextSearch();
  contextScroller.value?.focus({ preventScroll: true });
}
function onEscape(event) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
  if (!event.target?.closest?.('#global-context-panel')) return;
  // Folded, Context shows no pick and no search: Esc leaves them.
  if (!contextOpen.value) return;
  // Capture runs before the tuner or a control with its own Escape handler.
  if (event.target.closest('.radio-tuner, [data-owns-escape]')) return;
  // A full-screen street-level photo shrinks first (StreetLevelControls).
  if (streetLevel.expanded) return;
  // An open dialog keeps its Esc. A camera's enlarged view (CctvPreview)
  // takes it at the document, before this handler, and stops it; one still
  // open here is left alone all the same.
  if (escapeOwningDialogOpen(globalThis.document)) return;
  // On a phone, Esc (back) closes the sheet first, as every sheet does.
  if (globalThis.document?.body?.classList.contains('mobile-shell')) return;
  // Focus inside the card or the search goes with them; it moves to the
  // panel first, so the next Esc still reaches Context.
  if (showInspect.value && missionSetAside.value) {
    event.preventDefault();
    returnToMission();
    return;
  }
  // A mission opened from another mission's Nearby goes Back to that
  // mission first (it closes when that one cannot open).
  if (showInspect.value && missionVisible.value && missionBack.value) {
    event.preventDefault();
    entityCards.escapeMission();
    return;
  }
  if (showInspect.value && cardSetAside.value) {
    event.preventDefault();
    returnToFollowedCard();
    return;
  }
  // A mission card standing alone closes back to the list or pick under it.
  if (showInspect.value && missionVisible.value) {
    event.preventDefault();
    missions.layer?.deselectMission?.();
    return;
  }
  const leaving = event.target.closest('#entity-card, .context-search');
  if (entityCard.value && showInspect.value) entityCards.clear();
  else if (searchShown.value) closeContextSearch();
  else return;
  event.preventDefault();
  if (leaving || !event.target.isConnected) contextScroller.value?.focus({ preventScroll: true });
}

const panelScroller = () => {
  const el = contextScroller.value;
  return el?.closest('body.mobile-shell #right-context-rail') ?? el?.closest('.global-context-panel-inner') ?? null;
};
// Where the view was with nothing picked: clearing the pick returns there.
let viewScrollTop = null;

// A new pick starts at the top of the panel, not wherever the last one was
// scrolled to, and shows on Inspect.
watch(
  [() => entityCard.value?.key, () => entityCards.selectionGeneration()],
  async ([key, generation], [previous, previousGeneration]) => {
    if (!key || generation === previousGeneration) return;
    pinned.show('inspect');
    // Back hands its saved scroll back instead.
    if (key === previous || entityCards.restoreView?.key === key) return;
    await nextTick();
    const card = globalThis.document?.getElementById('entity-card');
    const sheet = card?.closest('body.mobile-shell #right-context-rail');
    const scroller = sheet ?? card?.closest('.global-context-panel-inner');
    // At once: a smooth scroll is cut short when the new card's height
    // changes as it fills in, leaving the panel where the last one was.
    scroller?.scrollTo({ top: 0, behavior: 'instant' });
  },
);

// Search in the header: a field that narrows what Context is showing, the
// selected item's details and every list of what is nearby or in view.
const searchInput = ref(null);
watch(searchAvailable, (available) => {
  const doc = globalThis.document;
  const focused = doc?.activeElement;
  if (available || !focused?.closest('#global-context-panel :is(.context-search, .context-search-toggle)')) return;
  void nextTick(() => {
    if (searchAvailable.value || (doc.activeElement !== focused && doc.activeElement !== doc.body)) return;
    (doc.getElementById(`context-tab-${tab.value}`) ?? contextScroller.value)?.focus({ preventScroll: true });
  });
});
function toggleSearch() {
  if (contextSearchOpen.value) return closeContextSearch();
  contextSearchOpen.value = true;
  void nextTick(() => searchInput.value?.focus());
}
const searchHint = computed(() =>
  missionVisible.value && showInspect.value ? t('Search {name} and nearby', { name: missions.mission.title }) :
  entityCard.value && !missionSetAside.value && !cardSetAside.value && (!inlineCameraId.value || showInspect.value) ? t('Search {name} and nearby', { name: sayWords(entityCard.value.titleWords, entityCard.value.title) }) : t('Search what is in view'),
);

// Expanded, Context becomes a full-height column over the right edge of the
// screen, with the globe left as it is underneath. It shrinks back when the
// panel closes.
const docked = ref(false);
const dockedViews = useDockedStore();
const chrome = usePanelChromeStore();
const { panels: chromePanels } = storeToRefs(chrome);
let bodyWatch = null;
function setDocked(next) {
  docked.value = next;
  // The column covers the corner: the docked view hides and pauses meanwhile.
  dockedViews.setStowed(next);
  const body = globalThis.document?.body;
  body?.classList.toggle('context-docked', next);
}
const railCovered = ref(isContextRailModeCovered());
const pageVisible = ref(globalThis.document?.visibilityState !== 'hidden');
function openContextPanel() {
  if (chromePanels.value['global-context-panel']?.collapsed) chrome.act('toggle', 'global-context-panel');
  chrome.act('reveal', 'global-context-panel');
}
/** A camera list's place from an event: a name and a spot on the globe, or null. */
function camerasNearPlace(near) {
  const name = typeof near?.name === 'string' ? near.name.trim().slice(0, 200) : '';
  const lat = near?.lat;
  const lon = near?.lon;
  if (!name || !Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180) return null;
  return { name, lat, lon };
}
const weatherNavigation = ref(0);
function supersedeWeatherReveal() {
  weatherNavigation.value++;
}
function showView(event) {
  if (event?.detail?.camerasNear) {
    const near = camerasNearPlace(event.detail.camerasNear);
    if (!near) return;
    cameraListScope.value = near;
    showView({ detail: { inspect: true, overview: true } });
    openContextPanel();
    return;
  }
  if (event?.detail?.list === 'news') {
    showContextList('news');
    openContextPanel();
  } else if (event?.detail?.inspect === true) {
    // A tool whose settings live here (Draw) opens the panel too.
    if (event.detail.reveal === true) openContextPanel();
    if (event.detail.overview === true) {
      // Record the switch to the unfiltered overview before a weather retry
      // gives the user time to navigate elsewhere.
      if (event.detail.section === 'weather')
        event.detail.navigated = !viewContextPresent.value || Boolean(shownCameraId.value) || contextSearchOpen.value;
      const doc = globalThis.document;
      const focused = doc?.activeElement;
      const inPanel = focused?.closest?.('#global-context-panel');
      const searchFocused = focused?.closest?.('#global-context-panel .context-search');
      if (missionShown.value) overviewMissionId.value = String(missions.mission.id);
      else if (entityCard.value) overviewGeneration.value = entityCards.selectionGeneration();
      closeContextSearch();
      if (inPanel) void nextTick(() => {
        const active = doc.activeElement;
        if (active && active !== doc.body && active.isConnected) return;
        const target = searchFocused
          ? doc.querySelector('#global-context-panel .context-search-toggle')
          : contextScroller.value?.querySelector('#context-tab-view > [data-missions-back]');
        (target ?? contextScroller.value)?.focus({ preventScroll: true });
      });
    }
    // An explicit request for the card brings it back from the overview.
    if (event.detail.card === true) {
      cameraListScope.value = null;
      overviewMissionId.value = null;
      overviewGeneration.value = null;
      missionFollowGeneration.value = null;
    }
    selectTab('inspect');
    supersedeWeatherReveal();
    if (event.detail.overview === true) event.detail.shown = viewContextPresent.value;
    if (event.detail.overview === true && event.detail.section) {
      const navigation = weatherNavigation.value;
      event.detail.sectionShown = nextTick().then(() => revealSection(event.detail, navigation));
    }
  }
}
// Scroll a named overview section into view once Inspect renders it.
// For Weather, wait for an async centre sample or due/active retry, stopping
// if navigation, search, panel visibility, or the caller's signal supersedes it.
async function revealSection({ section, isCurrent, signal }, navigation) {
  const weather = section === 'weather';
  const canRevealWeather = () =>
    weatherNavigation.value === navigation &&
    inspectorShown.value &&
    !contextSearchOpen.value &&
    !contextNeedle.value &&
    !signal?.aborted &&
    isCurrent?.() !== false;
  if (weather && !canRevealWeather()) return false;
  const findSection = () => contextScroller.value?.querySelector(
    `${weather ? '#context-tab-view > .view-context ' : ''}[data-context-section="${section}"]`,
  );
  let target = findSection();
  if (!target && weather) {
    // Layer rows can also mount Weather while the point retry waits.
    const retry = entityCards.refreshViewWeather();
    let stop;
    const rendered = new Promise((resolve) => {
      stop = watch(
        () => [weatherNavigation.value, inspectorShown.value, entityCards.inspectorRows, entityCards.viewWeather],
        () => { if (!canRevealWeather() || findSection()) resolve(); },
        { flush: 'post' },
      );
    });
    try {
      // Stop waiting on cancellation while Inspect keeps its shared retry.
      await waitForSignal(Promise.race([rendered, retry]), signal);
    } catch (error) {
      if (signal?.aborted) return false;
      throw error;
    } finally {
      stop();
    }
    await nextTick();
    target = findSection();
  }
  if (!target || (weather && !canRevealWeather())) return false;
  target.scrollIntoView?.({ block: 'nearest' });
  return true;
}
watch(() => entityCards.view?.manualInputCount, () => { cameraListScope.value = null; });
// A navigation (fly-to, voice, Omnibar) or Cameras turning off ends the scope.
watch(() => entityCards.viewCommandRevision, () => { cameraListScope.value = null; });
watch(() => entityCards.layerOff('cctv'), (off) => { if (off) cameraListScope.value = null; });
watch(() => entityCard.value?.key, () => {
  if (entityCard.value && entityCard.value.layerId !== 'cctv') cameraListScope.value = null;
});
onMounted(() => globalThis.addEventListener?.(CONTEXT_SHOW_VIEW_EVENT, showView));
onBeforeUnmount(() => globalThis.removeEventListener?.(CONTEXT_SHOW_VIEW_EVENT, showView));
function updatePageVisibility() {
  pageVisible.value = globalThis.document?.visibilityState !== 'hidden';
}
// A reply can arrive before the observer or visibility event updates Vue.
const readInspectorVisibility = () =>
  !isContextRailModeCovered() && !bhotePanel.value && globalThis.document?.visibilityState !== 'hidden';
// Only an open panel reads what is picked and in view; closed, it does no work.
const contextOpen = computed(() => chromePanels.value['global-context-panel']?.collapsed === false);
watch(contextOpen, (open) => { if (!open) cameraListScope.value = null; });
const { presence: cockpit } = storeToRefs(useCockpitStore());
const { utility: cockpitUtility } = storeToRefs(useRadioStore());
const cockpitRadioOpen = computed(() => Boolean(cockpit.value?.active && cockpitUtility.value?.radio));
const miniPlayerOff = computed(() => !cockpitRadioOpen.value && !docked.value);
const miniPlayerTo = stickyTeleportTarget(
  () => (cockpitRadioOpen.value ? '#cockpit-radio-mini' : '#context-mini-foot'),
  () => miniPlayerOff.value,
);
const inspectorMount = ref(null);
const viewContextPresent = computed(() => showInspect.value && viewContextShown.value);
const unselectedView = computed(() => viewContextPresent.value && !entityCard.value && !missionSetAside.value);
const overviewShown = computed(() => cardSetAside.value || missionSetAside.value);
watch([unselectedView, overviewShown], async ([present], [was, wasOverview]) => {
  if (was && !present && showInspect.value) {
    viewScrollTop = panelScroller()?.scrollTop ?? null;
  } else if (present && !was && viewScrollTop !== null) {
    const top = viewScrollTop;
    viewScrollTop = null;
    // An overview over the pick that is not at its top stays where it is. A
    // camera's card does not: the panel's height changes as the card goes.
    if (wasOverview && panelScroller()?.scrollTop > 0) return;
    await nextTick();
    panelScroller()?.scrollTo({ top, behavior: 'instant' });
  }
});
const contextSurfaceShown = computed(() =>
  contextOpen.value &&
  pageVisible.value &&
  !railCovered.value &&
  !bhotePanel.value &&
  contextOnScreen.value &&
  !cockpit.value?.active,
);
const contextViewShown = computed(() => contextSurfaceShown.value && showInspect.value);
provide('contextVisible', computed(() => contextOpen.value && contextOnScreen.value));
provide('contextViewShown', contextViewShown);
provide('supersedeWeatherReveal', supersedeWeatherReveal);
provide('missionSetAside', missionSetAside);
provide('returnToSetAsideMission', returnToMission);
watchEffect(() => entityCards.coverRadiusRing(railCovered.value));
const inspectorShown = computed(() =>
  inspectorMount.value !== null && viewContextPresent.value && contextViewShown.value,
);
// A pending Weather reveal may only scroll the overview it opened.
watch(
  [
    contextOpen,
    tab,
    cardSetAside,
    missionSetAside,
    cameraListScope,
    shownCameraId,
    () => entityCards.selectionGeneration(),
    () => missions.mission?.id,
    contextSearchOpen,
    contextNeedle,
  ],
  supersedeWeatherReveal,
  { flush: 'sync' },
);
const inspectorTab = ref(null);
let keyboardOrigin = null;
// Keep keyboard focus with the selected card, then return it to the originating row.
async function focusKeyboardSelection(rowKey) {
  const generation = entityCards.selectionGeneration();
  await nextTick();
  const cardKey = entityCard.value?.key;
  const close = inspectorTab.value?.querySelector('.entity-card__close');
  if (!cardKey || entityCards.selectionGeneration() !== generation || !close) return;
  keyboardOrigin = { rowKey, cardKey, generation };
  close.focus();
}
watch(() => entityCard.value?.key, async (key, previous) => {
  const origin = keyboardOrigin;
  if (!origin || key === origin.cardKey) return;
  if (key && origin.generation === entityCards.selectionGeneration()) {
    origin.cardKey = key;
    return;
  }
  keyboardOrigin = null;
  if (key || previous !== origin.cardKey || !inspectorTab.value?.contains(document.activeElement)) return;
  await nextTick();
  if (!inspectorShown.value || entityCard.value) return;
  const inspector = inspectorTab.value?.querySelector('.view-context');
  const row = [...(inspector?.querySelectorAll('[data-row-key]') || [])]
    .find((candidate) => candidate.dataset.rowKey === origin.rowKey);
  (row || inspector)?.focus();
});
watch(
  [inspectorShown, inspectorMount],
  ([shown, mountId]) => entityCards.setViewContextShown(shown, mountId, readInspectorVisibility),
  { immediate: true, flush: 'sync' },
);
// A later mount starts as the button says: not expanded.
onBeforeUnmount(() => setDocked(false));
onBeforeUnmount(() => entityCards.setViewContextShown(false, null));
const panelSurface = computed(() =>
  !contextViewShown.value ? 'hidden' :
  missionVisible.value ? 'mission' :
  entityCard.value && !cardSetAside.value && !missionSetAside.value ? 'item' : 'view');
watch(panelSurface, (surface) => { entityCards.panelSurface = surface; }, { immediate: true, flush: 'sync' });
onBeforeUnmount(() => { entityCards.panelSurface = null; });
const panelChrome = usePanelChromeStore();
// The folded name goes as the panel opens: opened from the keyboard, focus
// moves to the expanded header's fold button.
function openContext(event) {
  if (contextOpen.value) return;
  panelChrome.act('toggle', 'global-context-panel');
  if (event?.detail !== 0 || !contextOpen.value) return;
  void nextTick(() => globalThis.document?.querySelector('#global-context-panel .panel-collapse-btn')?.focus({ preventScroll: true }));
}
// A run started anywhere (TOOLS, the omnibar, voice) brings Context forward
// on its detail; on phones the Context sheet opens.
watch(runsRevealRevision, () => {
  panelChrome.act('reveal', 'global-context-panel');
  openContext();
  showRuns();
});
watch(areasRevealRevision, () => {
  panelChrome.act('reveal', 'global-context-panel');
  openContext();
  showAreas();
});
// Keyboard Close returns to Context when visible, or to the phone tab bar.
function onMiniPlayerClosed(event) {
  if (event?.detail !== 0) return;
  void nextTick(() => {
    const doc = globalThis.document;
    if (cockpitRadioOpen.value) {
      cockpitLauncherFocusTarget(doc, 'radio')?.focus({ preventScroll: true });
      return;
    }
    if (!contextOnScreen.value) {
      const tabs = doc?.getElementById('mobile-tab-bar');
      (tabs?.querySelector('button[aria-expanded="true"]') ?? tabs?.querySelector('button'))?.focus({ preventScroll: true });
      return;
    }
    (contextOpen.value ? contextScroller.value : doc?.querySelector('#global-context-panel .context-title-open'))?.focus({ preventScroll: true });
  });
}
watch(
  () => chromePanels.value['global-context-panel']?.collapsed,
  (collapsed) => {
    if (collapsed && docked.value) setDocked(false);
  },
);
const radioFoldHome = ref(null);

// The camera tools move into the Camera settings slot when it mounts and
// back home before it unmounts (its vnode hooks in the template). A post
// watcher cannot do it: any render() of another root inside the same flush
// (the Québec overlay's repaint) runs post watchers before this panel has
// rendered.
const cctvToolsHome = ref(null);
onMounted(() => registerCctvToolsHome(cctvToolsHome.value));
const cctvToolsSlotShown = computed(() => contextOpen.value && contextOnScreen.value && tab.value === 'camera' && !contextNeedle.value);
watch(() => cctvToolsSlotShown.value && contextSurfaceShown.value, (shown) => {
  cctvState.settingsVisible = shown;
}, { immediate: true });
onBeforeUnmount(() => { cctvState.settingsVisible = false; });
watch(cctvToolsSlotShown, (shown) => {
  if (shown) return;
  const doc = globalThis.document;
  const restore = contextOnScreen.value && tab.value !== 'camera' && doc?.activeElement?.closest('#cctv-tools-slot');
  if (restore) void nextTick(() =>
    (doc.getElementById(`context-tab-${tab.value}`) ?? contextScroller.value)?.focus({ preventScroll: true }),
  );
}, { flush: 'pre' });
onBeforeUnmount(() => {
  returnCctvToolsHome();
  registerCctvToolsHome(null);
});

const streetLevel = useStreetLevelStore();
// Card maps use non-Google imagery. Keep other previews and pin controls
// available while a Google panorama can be seen alongside them.
const contextMapsAllowed = computed(() => {
  const street = streetLevel.view;
  const viewer = street?.viewer;
  const owner = dockedViews.view;
  const dockVisible = owner?.kind === 'street' && !dockedViews.stowed;
  const lifted = streetLevel.expanded || streetLevel.embedOverlay;
  if (!dockVisible && !lifted) return true;
  if (street?.dockPhotoLoading && dockVisible &&
    (viewer?.openingPaidPhoto || owner.identity.id.startsWith('google:'))) return false;
  const photo = viewer?.photo;
  return !(viewer?.open && photo?.id?.startsWith('google:') &&
    (lifted || (!street.dockPhotoUnavailable && owner.identity.id === photo.id)));
});
provide('contextMapsAllowed', contextMapsAllowed);
watch(
  [() => entityCard.value?.key, tab, contextOpen, () => streetLevel.expanded, () => streetLevel.view?.viewer?.openingPaidPhoto],
  placeStreetLevelViewer,
  { flush: 'post' },
);
// Picking a different item (not another photo's card) closes the photo,
// whether it shows on a card, waits in its home with no card, or is still
// loading, so a late load cannot open after the pick. It runs inside the
// pick, before anything else reacts to it.
const pickClosesPhoto = (card) => card != null && card.layerId !== STREET_LEVEL_LAYER;
watch(
  [() => entityCard.value?.key, () => Boolean(streetLevel.expanded || streetLevel.embedOverlay)],
  ([key, lifted], [previousKey]) => {
    if (!pickClosesPhoto(entityCard.value)) return;
    if (dockedViews.view?.kind === 'street') return;
    const photo = streetLevel.view?.viewer.photo;
    if (photo && pinned.isPinned(`street-level:${photo.id}`)) {
      const street = entityCards.layerModule(STREET_LEVEL_LAYER)?.getUIState?.()?.street;
      if (!street?.loading && !street?.opening) {
        // Keep the accepted photo available, but pause its offscreen sequence.
        if (!lifted) streetLevel.act('stopPlayback');
        return;
      }
    }
    if (key !== previousKey) streetLevel.act('withdrawPhoto');
  },
  { flush: 'sync' },
);
// The photo card's × closes the photo. Another photo's card, a click on open
// ground or map Escape cancels only a photo still loading for that card; a
// photo already showing goes back to its offscreen home and stays open.
watch(entityCard, (next, previous) => {
  if (previous?.layerId !== STREET_LEVEL_LAYER || next?.key === previous.key || pickClosesPhoto(next)) return;
  const dismissed = entityCards.wasDismissed(previous.key);
  if (dockedViews.isDocked(previous.key)) {
    if (dismissed) dockedViews.close();
    return;
  }
  streetLevel.act('closePhoto', previous.identity?.id, { pendingOnly: !dismissed });
  // Escape or open ground leaves the photo open in its offscreen home: its
  // sequence stops there. A photo still visible (EXPAND, the embed overlay)
  // or a street dock (the one viewer is the dock's) plays on; × already closed it.
  if (!next && !dismissed && !streetLevel.expanded && !streetLevel.embedOverlay &&
      dockedViews.view?.kind !== 'street') streetLevel.act('stopPlayback');
});
// The same when its card goes out of sight with it still selected: Context
// folded, another tab, a phone sheet closed, a mission or Inspect's overview over it.
watch(() => contextOpen.value && contextOnScreen.value && showInspect.value && !missionShown.value && !cardSetAside.value, (shown) => {
  if (shown || entityCard.value?.layerId !== STREET_LEVEL_LAYER) return;
  if (!streetLevel.expanded && !streetLevel.embedOverlay && dockedViews.view?.kind !== 'street')
    streetLevel.act('stopPlayback');
});
// The docked view and the radio mini player are part of the right column:
// at its foot under an open Context, with the panel's edges and width; the
// column's layout keeps room for them (data-corner-reserve,
// rightPanelRail.js), so Context gives up that height and the whole column
// stays clear of the corner buttons and the HUD readouts. Folded, they sit
// under Context's tab, across the column.
const contextCorner = ref(null);
let cornerObserver = null;
/** The longest the dock and the mini player wait unseen for room. */
const SETTLING_MAX_MS = 600;
let settlingTimer = 0;
let liftFrame = 0;
function setCornerReserve(stack, pixels = 0) {
  if (!stack) return;
  if (!pixels) {
    if (stack.dataset.cornerReserve !== undefined) delete stack.dataset.cornerReserve;
  } else if (stack.dataset.cornerReserve !== String(pixels)) {
    stack.dataset.cornerReserve = String(pixels);
  }
}
function clearColumn(corner, stack) {
  corner.classList.remove('context-corner--column', 'context-corner--mini-first', 'context-corner--settling');
  for (const prop of ['inset-inline-end', 'width', 'top', 'bottom']) corner.style.removeProperty(prop);
  setCornerReserve(stack);
}
function placeInColumn(corner, stack, across) {
  const gap = parseFloat(globalThis.getComputedStyle?.(stack)?.rowGap) || 8;
  const rtl = globalThis.getComputedStyle?.(corner)?.direction === 'rtl';
  const end = rtl ? across.left : globalThis.innerWidth - across.right;
  corner.classList.add('context-corner--column');
  corner.style.setProperty('inset-inline-end', `${Math.round(end)}px`);
  corner.style.setProperty('width', `${Math.round(across.width)}px`);
  return gap;
}
// With Context closed and no docked view, the radio mini player stands in
// the clear space above the bottom-right HUD readout: the column's width
// and right edge, one gap above the readout, so it covers neither the
// readout nor the corner buttons below it. False when there is no readout
// to stand on.
function aboveHudReadout(corner, stack) {
  const hud = globalThis.document.querySelector('#intel-hud .hud-bottom-right')?.getBoundingClientRect();
  const across = stack.getBoundingClientRect();
  if (!hud?.height || !across.width) return false;
  const gap = placeInColumn(corner, stack, across);
  corner.style.setProperty('top', 'auto');
  corner.style.setProperty('bottom', `${Math.round(globalThis.innerHeight - hud.top + gap)}px`);
  setCornerReserve(stack);
  return true;
}
// With Context closed and a docked view, the dock keeps its own place (the
// corner's usual spot) and the mini player fits around it, the same width,
// one gap away: under the dock while that leaves it clear of the HUD
// readout, otherwise above the dock.
function besideDock(corner, dock, mini) {
  const style = globalThis.getComputedStyle?.(corner);
  const gap = parseFloat(style?.rowGap) || 6;
  const dockBottom = globalThis.innerHeight - (parseFloat(style?.bottom) || 0);
  const dockTop = dockBottom - dock.offsetHeight;
  const hud = globalThis.document.querySelector('#intel-hud .hud-bottom-right')?.getBoundingClientRect();
  const limit = hud?.height ? hud.top - gap : globalThis.innerHeight;
  if (dockBottom + gap + mini.offsetHeight <= limit) {
    corner.style.setProperty('top', `${Math.round(dockTop)}px`);
    corner.style.setProperty('bottom', 'auto');
  } else corner.classList.add('context-corner--mini-first');
}
function alignCorner() {
  const doc = globalThis.document;
  const corner = contextCorner.value;
  if (!corner || !doc) return;
  const panel = doc.getElementById('global-context-panel');
  const stack = doc.getElementById('right-context-rail');
  // A phone: a smaller tile just above the voice bar and the tab bar
  // (entity-card.css reads --phone-dock-bottom), clear of the rail and the
  // timeline.
  if (doc.body.classList.contains('mobile-shell')) {
    clearColumn(corner, stack);
    const bar = doc.getElementById('command-dock')?.getBoundingClientRect();
    if (bar?.height) corner.style.setProperty('--phone-dock-bottom', `${Math.round(globalThis.innerHeight - bar.top + 8)}px`);
    else corner.style.removeProperty('--phone-dock-bottom');
    return;
  }
  const panelBox = panel?.getBoundingClientRect();
  const open = Boolean(panelBox?.height) && !panel.classList.contains('collapsed');
  const mini = corner.querySelector('.radio-mini');
  const dock = corner.querySelector('.docked-view');
  if (stack && !open && mini) {
    if (!dock && aboveHudReadout(corner, stack)) return;
    if (dock) {
      clearColumn(corner, stack);
      return besideDock(corner, dock, mini);
    }
  }
  if (!stack || !panelBox?.height) return clearColumn(corner, stack);
  corner.classList.remove('context-corner--mini-first');
  const across = open ? panelBox : stack.getBoundingClientRect();
  const gap = placeInColumn(corner, stack, across);
  // The dock and mini player sit at the column's foot. The open panel
  // reserves their measured height in one layout pass.
  const foot = parseFloat(stack.dataset.columnBottom);
  if (open && !docked.value && Number.isFinite(foot)) {
    corner.style.setProperty('top', 'auto');
    corner.style.setProperty('bottom', `${Math.round(globalThis.innerHeight - foot)}px`);
  } else {
    corner.style.setProperty('top', `${Math.round(panelBox.bottom + gap)}px`);
    corner.style.setProperty('bottom', 'auto');
  }
  const reserve = open && corner.offsetHeight ? Math.round(corner.offsetHeight + gap) : 0;
  // Until the column has given up their room, the panel still runs down
  // over them: they wait unseen for that one layout instead of showing over
  // the panel's last rows (the column's style change measures again).
  // A panel that cannot shrink that far (a very short window) shows them
  // anyway after a moment, so they never stay hidden.
  const over = open && corner.offsetHeight && panelBox.bottom > corner.getBoundingClientRect().top;
  if (!over) {
    clearTimeout(settlingTimer);
    settlingTimer = 0;
    corner.classList.remove('context-corner--settling');
  } else if (!settlingTimer) {
    corner.classList.add('context-corner--settling');
    settlingTimer = setTimeout(() => contextCorner.value?.classList.remove('context-corner--settling'), SETTLING_MAX_MS);
  }
  setCornerReserve(stack, reserve);
}
function liftHudCorner() {
  liftFrame = 0;
  placeContextDockTop();
  alignCorner();
}
// After the layout settles; a timer, not a frame, so a background tab
// measures too.
// Measured once more after the column's top has eased into place, so the
// dock follows a move that settles after the first look.
const SETTLE_MS = 400;
let settleTimer = 0;
const queueLift = () => {
  liftFrame ||= setTimeout(liftHudCorner, 0);
  clearTimeout(settleTimer);
  settleTimer = setTimeout(liftHudCorner, SETTLE_MS);
};
// Docking, undocking and the mini player coming or going re-measure at once.
watch([() => dockedViews.view?.key, () => radioUi.value?.selected?.id, () => radioUi.value?.audioState, radioListShown, contextOpen, docked], () => nextTick(queueLift));
// A HUD style or a layout change (cockpit, a timeline, a narrower window)
// moves the readouts without resizing anything: the body's and the HUD's
// attributes are watched too.
let layoutObserver = null;
onMounted(() => {
  queueLift();
  globalThis.addEventListener?.('resize', queueLift);
  if (typeof ResizeObserver === 'function' && contextCorner.value) {
    cornerObserver = new ResizeObserver(queueLift);
    cornerObserver.observe(contextCorner.value);
    const panel = globalThis.document?.getElementById('global-context-panel');
    if (panel) cornerObserver.observe(panel);
    const voiceBar = globalThis.document?.getElementById('command-dock');
    if (voiceBar) cornerObserver.observe(voiceBar);
  }
  if (typeof MutationObserver === 'function' && globalThis.document?.body) {
    layoutObserver = new MutationObserver(queueLift);
    layoutObserver.observe(globalThis.document.body, { attributes: true, attributeFilter: ['class'] });
    // The World Timeline lifts the voice bar without resizing it, and marks <html>.
    layoutObserver.observe(globalThis.document.documentElement, { attributes: true, attributeFilter: ['class', 'dir', 'style'] });
    // The column moves Context without resizing it (its top rises or
    // settles): its own style changes say so, and the dock follows.
    const column = globalThis.document.getElementById('right-context-rail');
    if (column) {
      layoutObserver.observe(column, { attributes: true, attributeFilter: ['style', 'class'] });
      // Its top eases into place: measure again once it has arrived.
      column.addEventListener('transitionend', queueLift);
    }
  }
  // The HUD mounts after Context in the page's view order.
  void nextTick(() => {
    const hud = globalThis.document?.getElementById('intel-hud');
    if (!hud) return;
    layoutObserver?.observe(hud, { attributes: true });
    for (const corner of hud.querySelectorAll('.hud-bottom-left, .hud-bottom-right')) cornerObserver?.observe(corner);
  });
});
onBeforeUnmount(() => {
  cornerObserver?.disconnect();
  layoutObserver?.disconnect();
  cornerObserver = layoutObserver = null;
  globalThis.document?.getElementById('right-context-rail')?.removeEventListener('transitionend', queueLift);
  globalThis.removeEventListener?.('resize', queueLift);
  clearTimeout(liftFrame);
  clearTimeout(settleTimer);
  clearTimeout(settlingTimer);
  if (contextCorner.value) clearColumn(contextCorner.value, globalThis.document?.getElementById('right-context-rail'));
  clearContextDockTop();
});

// The selected tab is scrolled into view, and the row's fade measured again,
// whenever the tabs or the panel change.
watch([tab, () => tabIds.value.length, contextOpen], async () => {
  await nextTick();
  const selected = globalThis.document?.getElementById(`context-tab-${tab.value}`);
  if (selected && tabStrip.value?.contains(selected)) selected.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  measureTabStrip();
});

// A notice held under the pointer or focus is let go when Context closes.
watch(contextOpen, (open) => open || pinned.releaseNotice());
</script>

<template>
  <!-- Global Context is deliberately independent from the left layer accordion. -->
  <aside id="right-context-rail" class="ui-scroll" v-class-toggle="{ 'bhote-event-active': !!bhotePanel }" @keydown.capture="onEscape">
    <RailPanel id="global-context-panel" :title="t('CONTEXT')" :data-context-moving="contextOpen && showInspect && entityCards.viewMoving ? 'true' : undefined" scroll rail-scroller>
        <!-- Folded, the name opens the panel too, not only the collapse button. -->
        <template #title>
          <UiButton v-if="!contextOpen" class="ui-panel__title panel-title context-title-open" :label="t('Expand {name}', { name: t('CONTEXT') })" :native-title="false" @click="openContext">{{ t('CONTEXT') }}</UiButton>
          <span v-else class="ui-panel__title panel-title">{{ t('CONTEXT') }}</span>
        </template>
        <template #actions>
          <UiButton v-if="searchAvailable" variant="icon" class="context-dock-btn context-search-toggle" :pressed="searchShown" :aria-label="t('Search in Context')" :title="contextSearchOpen ? t('Close search') : t('Search in Context')" @click="toggleSearch">
            <UiIcon name="search" :size="16" />
          </UiButton>
          <UiButton variant="icon" class="context-dock-btn" :pressed="Boolean(docked)" :aria-label="t('Expand Context to a full-height column')" :title="docked ? t('Shrink') : t('Expand')" @click="setDocked(!docked)">
            <UiIcon :name="docked ? 'close_fullscreen' : 'open_in_full'" :size="16" />
          </UiButton>
        </template>
        <div ref="contextScroller" class="cyber-panel-body ui-scroll" data-rail-scroller tabindex="-1">
        <UiSearchField v-if="searchShown" ref="searchInput" v-model="contextSearchText" class="context-search" @escape="onSearchEscape" role="search" input-class="context-search__input" :label="searchHint" :placeholder="searchHint" autocomplete="off" spellcheck="false" :clear-label="t('Clear search')" clear-class="context-search__clear" />
        <div v-if="contextOpen" id="context-body" ref="inspectorTab" :class="{ 'context-searching': searchShown && contextSearchText.trim() }">
          <div v-if="tabIds.length > 1" class="context-pin-tabs context-pin-tabs--main" role="tablist" :aria-label="t('Context')" @keydown="onTabKey">
            <!-- Inspect holds the start of the row; the other tabs scroll
                 beside it on one line, the row's end fading while more are
                 out of view. -->
            <UiButton id="context-tab-inspect" variant="chip" role="tab" :aria-selected="String(tab === 'inspect')" :tabindex="tab === 'inspect' ? 0 : -1" aria-controls="context-tab-panel" @click="selectTab('inspect')">{{ t('Inspect') }}</UiButton>
            <div ref="tabStrip" class="context-pin-tabs__strip" :class="{ 'is-clipped': tabsClipped }" role="presentation" @scroll.passive="measureTabStrip">
            <UiButton v-if="cameraSettingsAvailable" id="context-tab-camera" variant="chip" role="tab" :aria-selected="String(tab === 'camera')" :tabindex="tab === 'camera' ? 0 : -1" aria-controls="context-tab-panel" @click="selectTab('camera')">{{ t('Camera settings') }}</UiButton>
            <UiButton v-if="lists.length" id="context-tab-lists" variant="chip" role="tab" :aria-selected="String(tab === 'lists')" :tabindex="tab === 'lists' ? 0 : -1" aria-controls="context-lists" @click="selectTab('lists')">{{ listTabLabel }}</UiButton>
            <UiButton v-if="areasTabAvailable" id="context-tab-areas" variant="chip" role="tab" :aria-selected="String(tab === 'areas')" :tabindex="tab === 'areas' ? 0 : -1" aria-controls="context-tab-panel" :label="areasTabName" :native-title="false" @click="selectTab('areas')">{{ areasTabLabel }}<span v-if="areasAttention" class="context-tab__dot" aria-hidden="true"></span></UiButton>
            <UiButton v-if="runsTabAvailable" id="context-tab-runs" variant="chip" role="tab" :aria-selected="String(tab === 'runs')" :tabindex="tab === 'runs' ? 0 : -1" aria-controls="context-tab-panel" @click="selectTab('runs')">{{ runsTabLabel }}</UiButton>
            <UiButton v-if="pins.length" id="context-tab-pinned" variant="chip" role="tab" :aria-selected="String(tab === 'pinned')" :tabindex="tab === 'pinned' ? 0 : -1" aria-controls="context-tab-panel" @click="selectTab('pinned')">
              {{ t('Pinned · {n}', { n: formatNumber(pins.length) }) }}
            </UiButton>
            </div>
          </div>
          <!-- Unpinning offers Undo here, above the tabs, so it stays when the
               last pin (and the Pinned tab) goes. -->
          <PinUndoNotice />
          <!-- Kept in the page, hidden, while a list shows: the other tabs
               control it. -->
          <div id="context-tab-panel" :hidden="tab === 'lists'" :role="tabIds.length > 1 ? 'tabpanel' : undefined" :aria-labelledby="tabIds.length > 1 ? `context-tab-${tab === 'lists' ? 'inspect' : tab}` : undefined">
            <template v-if="tab === 'lists'"></template>
            <div v-else-if="showInspect" id="context-tab-view">
              <!-- Keep the viewer attached until placement can move it to the accepted card. -->
              <div
                v-show="streetLevel.view?.viewer?.openingPaidPhoto"
                id="sl-viewer-loading-slot"
                class="sl-hero__slot"
                @vue:before-unmount="returnStreetLevelViewerHome('sl-viewer-loading-slot')"
              ></div>
              <UiButton v-if="missionSetAside" data-missions-back variant="action" size="compact" @click="returnToMission">
                <UiIcon name="chevron_left" :size="null" />{{ t('Back to {name}', { name: missions.mission.title }) }}
              </UiButton>
              <UiButton v-if="entityCard && cardSetAside && !missionShown" data-missions-back variant="action" size="compact" @click="returnToFollowedCard">
                <UiIcon name="chevron_left" :size="null" />{{ t('Back to {name}', { name: entityCard.title }) }}
              </UiButton>
              <MissionDetail v-if="missionVisible" standalone :back-name="missionBack ? missionBack.title : entityCard && entityCard.layerId !== 'rocket-launches' && entityCard.place?.missionId !== missions.mission?.id ? entityCard.title : ''" @back="missionDetailBack" />
              <EntityCard v-else-if="!inlineCameraId && !cardSetAside && !missionSetAside" />
              <ViewContext v-if="viewContextPresent" :inline-camera="Boolean(shownCameraId)" :inline-spatial-card="Boolean(shownCameraId && Number.isFinite(entityCard?.lat) && Number.isFinite(entityCard?.lon))" :list-search-matches="cameraListMatches || (radioListShown && radioListMatches)" @vue:mounted="inspectorMount = Symbol()" @vue:before-unmount="inspectorMount = null" @keyboard-selection="focusKeyboardSelection" @layer-card-opened="supersedeWeatherReveal">
                <!-- Radio shows only the source chosen on its row: the
                     internet stations, or the local receiver. -->
                <template #cameras><div ref="cameraListHost" class="view-context__cameras"></div></template>
                <template #lead><RadioStations v-if="!cockpit?.active" ref="radioStations" :module="radioModule" :ui="radioUi" @has-matches="radioListMatches = $event" /><LocalReceiverPlayer v-if="radioUi?.localReceiver" /></template>
              </ViewContext>
            </div>
            <!-- The camera's tools, moved in while this tab shows. -->
            <div v-else-if="tab === 'camera'" class="context-camera-settings">
              <div v-if="cctvToolsSlotShown" id="cctv-tools-slot" @vue:mounted="({ el }) => placeCctvTools(el)" @vue:before-unmount="returnCctvToolsHome"></div>
              <p v-else class="context-camera-settings__hint">{{ t('Clear the search to see the camera tools.') }}</p>
            </div>
            <RunsPanel v-else-if="tab === 'runs'" />
            <AreasPanel v-else-if="tab === 'areas'" />
            <PinnedGrid v-else :radio-on="Boolean(radioUi?.enabled)" />
          </div>
        </div>
        <!-- The lists stay in the page while Context is closed or on another
             tab: each readout renders into its own body. -->
        <div v-show="contextOpen && tab === 'lists'" id="context-lists" role="tabpanel" aria-labelledby="context-tab-lists">
          <div v-if="lists.length > 1" class="context-pin-tabs context-list-tabs" role="tablist" :aria-label="t('Lists')" @keydown="onListKey">
            <UiButton v-for="list in lists" :id="`context-list-tab-${list.id}`" :key="list.id" variant="chip" role="tab" :aria-selected="String(listShown === list.id)" :tabindex="listShown === list.id ? 0 : -1" :aria-controls="`context-list-${list.id}`" @click="showContextList(list.id)">{{ listLabel(list) }}</UiButton>
          </div>
          <div v-for="{ id } in CONTEXT_LISTS" :key="id" v-show="listShown === id" :id="`context-list-${id}`" class="context-list" :role="lists.length > 1 ? 'tabpanel' : undefined" :aria-labelledby="lists.length > 1 ? `context-list-tab-${id}` : undefined">
            <!-- Recent Imagery's body moves into its live run's panel in
                 Runs while that shows (the selector is only the page
                 markup's target). -->
            <Teleport v-if="id === 'recent-imagery'" :to="runImageryHost ?? `#context-list-${id}`" :disabled="!runImageryHost"><div id="recent-imagery-panel-body" class="context-list__body ui-scroll"></div></Teleport>
            <div v-else :id="`${id}-panel-body`" class="context-list__body ui-scroll" :data-news-hidden="id === 'news' && !(listShown === id && contextSurfaceShown) ? '' : null"></div>
          </div>
        </div>
        <!-- Keep these sections registered with PanelChrome while Inspect is hidden. -->
        <StationPanel :shown="showInspect" />
        <LivePanel :shown="showInspect" />
        </div>
        <!-- Expanded, the radio mini player stands here, at the column's
             foot, while what is above it scrolls. -->
        <div v-show="docked" id="context-mini-foot" class="context-mini-foot"></div>
    </RailPanel>
    <BhoteKoshiPanel />
  </aside>

  <div :ref="registerStreetLevelViewerHome" class="sl-viewer-home" aria-hidden="true" inert>
    <StreetLevelViewer />
    <StreetLevelPhotoViewer />
  </div>
  <StreetLevelConsentNotice />

  <!-- alignCorner places the dock and mini player around the panel and HUD. -->
  <div ref="contextCorner" class="context-corner">
    <DockedView />
    <Teleport :to="miniPlayerTo" :disabled="miniPlayerOff" defer>
      <RadioMiniPlayer :module="radioModule" :ui="radioUi" :list-stations="cockpitRadioOpen ? (radioUi?.enabled ? cockpitRadioStations?.stations : null) : radioListShown ? radioStations?.stations : null" :cockpit="Boolean(cockpit?.active)" @closed="onMiniPlayerClosed" />
    </Teleport>
  </div>
  <Teleport v-if="cockpitRadioOpen" to="#cockpit-radio-stations" defer>
    <RadioStations ref="cockpitRadioStations" :module="radioModule" :ui="radioUi" cockpit />
  </Teleport>
  <!-- Radio's own controls are always in the page (RadioControls reads their
       elements once); they move under the station list while it shows. -->
  <div ref="radioFoldHome" class="radio-fold-home" hidden>
    <Teleport :to="(cockpitRadioOpen && cockpitRadioStations?.foldSlot) || (radioListShown && radioStations?.foldSlot) || radioFoldHome || '.radio-fold-home'" :disabled="!radioFoldHome">
      <RadioFold />
    </Teleport>
  </div>
  <!-- The local receiver's card likewise (LocalSdrControls reads it once);
       Radio's Data Layers row borrows it while the local receiver is chosen
       (RowPanel.vue). -->
  <div class="sdr-card-home" hidden>
    <SdrCard />
  </div>
  <!-- The camera tools likewise (CctvControls reads their elements once);
       they move into the Camera settings tab while it shows. -->
  <div ref="cctvToolsHome" class="cctv-tools-home" hidden>
    <CctvTools />
  </div>
  <div id="scene-runtime" :class="{ active: !!sceneRuntime }">{{ sceneRuntime }}</div>
  <!-- Keep the camera walk connected and release the previous Inspector host. -->
  <div ref="cameraListHome" hidden>
    <Teleport :to="cameraListHost ?? cameraListHome" :disabled="!cameraListHome">
      <CameraList :shown="Boolean(cameraListHost && inspectorShown)" :selected="shownCameraId" :held="heldCameraId" :near="cameraListScope" @has-matches="cameraListMatches = $event" />
    </Teleport>
  </div>
</template>
