/**
 * @module scenes/director
 *
 * Deterministic cinematic scene playback engine for social-media clip capture.
 *
 * Manages a persistent project of scenes, each containing an ordered shot list.
 * Each shot stores camera position, visual style, post-processing state, HUD mode,
 * detection overlay, and data-layer toggles. During playback the director sequences
 * through shots with timed camera flights, hold pauses, and visual-state transitions,
 * while recording telemetry events for post-run metadata export.
 *
 * State is persisted to localStorage and can be exported/imported as JSON.
 */

import { isFollowing } from '../data/followed.js';
import { cancelCameraArrival } from '../data/cameraArrival.js';
import { resolveCameraPose, resolveCameraMove } from '../director/camera.js';
import { createCameraMotion } from './cameraMotion.js';
import { createStateChannel } from '../app/stateChannel.js';
import { SceneControls } from '../ui/scenes.js';
import { createToast } from '../ui/toast.js';
import { buildPlaybackQueue, playSceneQueue } from '../director/playback.js';
import { createScenePlaybackAdapter } from './playbackAdapter.js';
import { toRadians } from '../geo/vector.js';
import {
  cameraOf,
  canvasOf,
  findCamera,
  findCredits,
  findFrame,
} from '../render/rendererOf.js';
import {
  SCENE_APPEND_RECIPES,
  SCENE_RECIPES,
  displaySceneTitle,
  displayShotTitle,
  getSceneAppendRecipeById,
} from './recipes.js';
import { sceneLayerPlan } from './scenePolicy.js';
import { t, tn, msg, onLocaleChange } from '../i18n/index.js';
import { createSceneDataPacks } from './dataPacks/controller.js';
import { createSceneInteractions } from './interactions.js';
import { createSceneSharing } from './sharing.js';
import {
  createBundleAssets,
  BUNDLE_SOURCE,
  readSceneShare,
} from '../director/sharing/bundle.js';
import { createDefaultScenePacks } from './packs/defaults.js';
import {
  layerStatesForShot,
  visualStateForShot,
  effectiveShotHoldSec,
  shotRuntimeDurationSec,
} from './shotPresentation.js';
import {
  sceneTimingForShot,
  sceneSeekState,
  cameraAtProgress,
} from '../director/timeline.js';
import { createPlaybackClock } from '../director/clock.js';
import {
  normalizeLayerEntry,
  PROJECT_VERSION,
  DEFAULT_SHOT_DURATION_SEC,
  DEFAULT_HOLD_SEC,
  uid,
  deepClone,
  recipeToScene,
  createDefaultProject,
  normalizeShot,
  normalizeProject,
} from './project.js';
import {
  parseSceneDocument,
  stringifySceneDocument,
  SceneDocumentError,
} from '../director/document.js';
import { sceneSaveFailureReason } from './sceneSaveError.js';
import { STORY_TAG_LIMIT, STORY_TAGS } from './storyTags.js';
import { captureStoryThumb } from './storyThumb.js';

/** Scenes GEV ships (recipes and appended packs), as opposed to a person's own. */
const BUILT_IN_SCENE_IDS = new Set(
  [...SCENE_RECIPES, ...SCENE_APPEND_RECIPES].map(({ id }) => id),
);

/** @constant {string} localStorage key for the serialized project */
const STORAGE_KEY = 'godsEyeView.sceneProject.v2';
const STORAGE_CHECKPOINT_KEY = 'godsEyeView.sceneProject.checkpoint.v1';
/**
 * Orchestrates deterministic cinematic scene playback.
 *
 * The director owns a mutable project (persisted in localStorage) containing
 * scenes and shots. It drives camera flights via the renderer, applies
 * visual/style state through the styleManager, toggles data layers via the
 * dataManager, and records timestamped telemetry events during each run for
 * later export.
 */
export class SceneDirector {
  /**
   * @param {object} viewer - The scene's viewer (its renderer's host). Given
   *   a viewer with no renderer bound, the caller loads
   *   the package's `./render/cesium/unbound` export first.
   * @param {Object} styleManager - Controls visual state (bloom, sharpen, HUD, detection, style presets)
   * @param {Object} dataManager - Manages data layer enable/disable and per-layer params
   */
  constructor(
    viewer,
    styleManager,
    dataManager,
    {
      isMapStackAvailable = () => false,
      scenePacks = createDefaultScenePacks(),
      dataPacks = {},
      fileFormat = null,
    } = {},
  ) {
    this._destroyed = false;
    this._pendingWork = new Set();
    this.viewer = viewer;
    this.styleManager = styleManager;
    this.dataManager = dataManager;
    this._isMapStackAvailable = isMapStackAvailable;
    this._scenePacks = scenePacks;
    this._fileFormat = fileFormat;
    this._bundleAssets = createBundleAssets();
    this._dataPacks = createSceneDataPacks(viewer, {
      ...dataPacks,
      sources: {
        ...dataPacks.sources,
        [BUNDLE_SOURCE]: this._bundleAssets.source,
      },
    });
    this._sharing = createSceneSharing(this);
    this._interactionTransitions = 0;
    this._interactions = createSceneInteractions(viewer, {
      available: () =>
        !this._destroyed && !this._running && !isFollowing(this.viewer),
      execute: (action, signal) =>
        this._trackWork(this._executeInteraction(action, signal)),
    });
    this._cameraMotion = createCameraMotion({
      applyPose: (pose) => this._setCameraView(pose),
    });
    const yieldCamera = (event) => {
      // A settled feature click belongs to the action picker, not a new camera gesture.
      if (
        event?.type === 'pointerdown' &&
        this._interactions?.getState().active
      )
        return;
      if (this._usesAuthoredCamera && !this._claimingCamera)
        this.stopScene(msg('Camera ownership changed'));
    };
    this._cameraHandoffUnsubscribe =
      styleManager.subscribeCameraHandoff?.(yieldCamera);
    // A viewer of the caller's own, with no renderer bound, has its canvas.
    const canvas = canvasOf(viewer);
    for (const event of ['pointerdown', 'wheel'])
      canvas?.addEventListener(event, yieldCamera, { passive: true });
    this._removeCameraInput = () => {
      for (const event of ['pointerdown', 'wheel'])
        canvas?.removeEventListener(event, yieldCamera);
    };

    /** @type {boolean} True while a scene run is in progress */
    this._running = false;
    this._previewRun = false;
    /** @type {{ cancelled: boolean }|null} Cancellation token for the active run */
    this._runToken = null;
    /** @type {number} Monotonic LOAD counter — only the newest LOAD may land */
    this._loadGeneration = 0;
    /** @type {number} Monotonic camera-travel id for layer-owned motion. */
    this._sceneTravelGeneration = 0;
    /** @type {{id:number,scene:Object,shot:Object,durationSec:number}|null} */
    this._activeSceneTravel = null;
    /** @type {AbortController|null} Aborts the active run's layer transitions */
    this._runAbort = null;
    /** @type {AbortController|null} Aborts the in-flight LOAD's layer transitions */
    this._loadAbort = null;
    /** @type {AbortController|null} Aborts a same-shot seek's layer reconcile */
    this._seekAbort = null;
    this._clock = createPlaybackClock({
      isRunning: () => this._running,
      timingForShot: (scene, shot) => this._sceneTimingForShot(scene, shot),
      onProgress: (progress) => this._setProgress(progress),
    });
    this._runIdleResolvers = new Set();
    this._sceneSeekGeneration = 0;
    /** @type {Object|null} Telemetry accumulator for the current run */
    this._activeRun = null;
    /** @type {Object|null} Telemetry from the most recent completed run */
    this._lastRun = null;
    /** @type {string} JSON string of _lastRun for download */
    this._lastRunJson = '';

    this._project = this._loadProject();
    /** @type {Map<string, Object>} In-memory scenes excluded from persistence and project lists. */
    this._transientScenes = new Map();
    this._selectedSceneId = this._project.scenes[0]?.id || null;
    this._selectedShotId = this._project.scenes[0]?.shots[0]?.id || null;
    /** @type {string|null} Scene most recently loaded or started (project or transient). */
    this._activeSceneId = null;
    /** @type {string|null} Shot most recently loaded or started (project or transient). */
    this._activeShotId = null;
    /** Whether explicit panel selection should take precedence in runNextScene(). */
    this._nextFromSelection = false;
    /** Monotonic counter incremented on explicit panel selection. */
    this._selectionGeneration = 0;
    /** @type {string|null} Scene whose layer state most recently landed. */
    this._loadedSceneId = null;
    /** @type {Object|null} Snapshot of the loaded scene so release still works if a transient scene is cleared. */
    this._loadedScene = null;
    /** @type {Map<string, Object>} Scenes queued in the active run (survives transient-scene removal mid-run). */
    this._activeRunScenes = new Map();

    const readError = this._storageReadError;
    this._presentation = {
      status: '',
      progress: 0,
      runtime: '',
      playbackActive: false,
      keyboardEnabled: false,
    };
    this._setStatus(() =>
      readError
        ? t(
            'Saved project could not be read; storage preserved. Import a valid file to resume saving.',
          )
        : t('Ready'),
    );
    this._state = createStateChannel(() => ({
      ...this.getPlaybackStatus(),
      ...this._presentation,
      hasRun: !!this._lastRunJson,
    }));
    if (!this._storageReadError) {
      this._bootstrapLegacyShotPacks();
      // Upgrade only already-installed packs; unrelated Scenes are untouched.
      for (const scene of this._project.scenes) {
        for (const marker of [...(scene.appliedShotPacks || [])]) {
          const recipe = getSceneAppendRecipeById(marker.id);
          if (
            recipe?.expansionFromVersion &&
            marker.version > 0 &&
            marker.version <= recipe.expansionFromVersion
          ) {
            this.appendShotPack(scene.id, marker.id, {
              render: false,
              announce: false,
            });
          }
        }
      }
    }
    // Upgrades select the scene they change; startup still opens on the
    // first scene and shot.
    this._selectedSceneId = this._project.scenes[0]?.id || null;
    this._selectedShotId = this._project.scenes[0]?.shots[0]?.id || null;
    this._initUI();
    // A status the director wrote itself follows the language; one it was
    // handed (an error message) stays as it is.
    this._offLocale = onLocaleChange(() => {
      if (typeof this._statusText === 'function')
        this._updateStatus(this._statusText);
    });
    this._visibilityUnsubscribe =
      this.dataManager.subscribeVisibilityRequests?.((change) => {
        if (
          change.enabled !== false ||
          !['user', 'voice', 'tool'].includes(change.origin)
        )
          return;
        const scene =
          this._activeRunScenes.get(this._activeSceneId) ||
          (this._loadedSceneId === this._activeSceneId
            ? this._resolveLoadedScene()
            : null) ||
          this._findScene(this._activeSceneId) ||
          this._getSelectedScene();
        if (!scene?.releaseLayerIds?.includes(change.layerId)) return;
        this.stopScene(msg('Scene layer turned off'));
      });
  }

  _trackWork(promise) {
    this._pendingWork ||= new Set();
    this._pendingWork.add(promise);
    const release = () => this._pendingWork.delete(promise);
    promise.then(release, release);
    return promise;
  }

  /** Stop playback and pending loads before releasing their viewer. */
  destroy() {
    if (this._destroyPromise) return this._destroyPromise;
    this._destroyed = true;
    this._bumpSceneSeekGeneration();
    this._visibilityUnsubscribe?.();
    this._cameraHandoffUnsubscribe?.();
    this._removeCameraInput?.();
    this._cameraMotion?.destroy();
    this._sharing?.destroy();
    this._bundleAssets?.clear();
    this._interactions?.destroy();
    this._dataPacks?.destroy();
    this._controls?.destroy();
    this._offLocale?.();
    this._state.destroy();
    this._destroyPromise = Promise.resolve().then(async () => {
      this.stopScene(msg('Stopped'));
      this._loadAbort?.abort();
      this._loadGeneration++;
      // The viewer may be gone by now: then there is no flight to stop.
      findCamera(this.viewer)?.cancelFlight();
      this._storageToast?.cancel();
      await Promise.allSettled(this._pendingWork || []);
      this._clock.destroy();
      this._cancelActiveSceneTravel();
    });
    return this._destroyPromise;
  }

  /**
   * Load and normalize the project from localStorage.
   * Returns the default recipe-based project on missing or corrupt data.
   * @returns {Object} Normalized project
   */
  _loadProject() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return createDefaultProject();
      const project = normalizeProject(parseSceneDocument(raw));
      const installed = new Set(project.installedBuiltInSceneIds || []);
      let migrated = false;
      for (const recipe of SCENE_RECIPES) {
        if (
          typeof recipe.installAlongsideSceneId !== 'string' ||
          installed.has(recipe.id)
        ) {
          continue;
        }
        let anchorIndex = project.scenes.findIndex(
          (scene) => scene.id === recipe.installAlongsideSceneId,
        );
        if (anchorIndex < 0 && recipe.installAlongsideFallbackSceneId) {
          anchorIndex = project.scenes.findIndex(
            (scene) => scene.id === recipe.installAlongsideFallbackSceneId,
          );
        }
        if (anchorIndex < 0) continue;
        const alreadyPresent = project.scenes.some(
          (scene) => scene.id === recipe.id || scene.title === recipe.title,
        );
        if (!alreadyPresent) {
          project.scenes.splice(anchorIndex + 1, 0, recipeToScene(recipe));
        }
        installed.add(recipe.id);
        migrated = true;
      }
      if (migrated) {
        project.installedBuiltInSceneIds = [...installed];
        try {
          const payload = JSON.stringify(project);
          parseSceneDocument(payload);
          localStorage.setItem(STORAGE_KEY, payload);
        } catch (e) {
          // Keep the migrated in-memory project usable even if this origin
          // refuses persistence; the normal UI save path will surface errors.
          console.warn(
            '[Scenes] Could not persist built-in scene migration:',
            e,
          );
        }
      }
      return project;
    } catch (error) {
      // Never overwrite an unreadable or newer saved document with defaults.
      this._storageReadError = error;
      return createDefaultProject();
    }
  }

  /** Persist the current project state to localStorage with an updated timestamp. */
  _saveProject() {
    if (this._storageReadError) {
      this._toastStorageError(() =>
        t(
          'Scene not saved — existing saved project could not be read. Export edits or import a valid file.',
        ),
      );
      return false;
    }
    this._project.updatedAt = new Date().toISOString();
    try {
      const payload = JSON.stringify(this._project);
      parseSceneDocument(payload);
      localStorage.setItem(STORAGE_KEY, payload);
      return true;
    } catch (e) {
      // Private browsing / block-all-cookies / quota-exceeded throws here. The
      // in-memory project stays usable this session, but persistence failed —
      // tell the user instead of crashing the caller (M11).
      // A validation failure is logged with its technical path and check;
      // the toast says it in words (sceneSaveError.js).
      const invalid = e instanceof SceneDocumentError;
      console.warn(
        invalid
          ? '[Scenes] Could not persist project (invalid project data):'
          : '[Scenes] Could not persist project (storage unavailable):',
        e,
      );
      this._toastStorageError(
        invalid
          ? () =>
              t('Scene not saved — {reason}', {
                reason: sceneSaveFailureReason(e),
              })
          : undefined,
      );
      return false;
    }
  }

  /**
   * Surface a "scene not saved" notice via the global toast + scene status
   * line. `message` words it, so the status line follows the locale.
   */
  _toastStorageError(
    message = () => t('Scene not saved — browser storage unavailable'),
  ) {
    this._updateStatus(message);
    this._storageToast ??= createToast({ durationMs: 2600 });
    this._storageToast.show(message());
  }

  /** Immutable playback snapshots and completed editing actions. */
  subscribe(listener, options) {
    return this._state.subscribe(listener, options);
  }

  _publish(change) {
    this._state?.publish(change);
  }

  _shotOutcome(type, scene, shot, index = scene.shots.indexOf(shot)) {
    if (type === 'shot-loaded')
      this._setStatus(() =>
        t('Loaded: {scene} / {shot}', {
          scene: displaySceneTitle(scene),
          shot: displayShotTitle(shot.title, shot, scene),
        }),
      );
    this._publish({
      type,
      sceneId: scene.id,
      sceneTitle: scene.title,
      shot,
      index,
    });
  }

  /**
   * Present the Scene panel through SceneControls, which publishes it to the
   * store the panel views render; a page without them simply draws nothing.
   */
  _initUI() {
    this._sharing?.mount();
    this._controls = new SceneControls({
      subscribe: (listener) => this.subscribe(listener),
      importAccept: this._fileFormat?.accept,
      read: () => ({
        // The panel shows display titles; shots keep the stored title for
        // editing and matching.
        scenes: this._project.scenes.map((scene) => ({
          ...scene,
          title: displaySceneTitle(scene),
          shots: scene.shots.map((shot) => ({
            ...shot,
            displayTitle: displayShotTitle(shot.title, shot, scene),
          })),
        })),
        selectedSceneId: this._selectedSceneId,
        selectedShotId: this._selectedShotId,
        running: this._running,
        hasRun: !!this._lastRunJson,
      }),
      actions: {
        selectScene: (id) => this.selectShot(id),
        selectShot: (id) => {
          this._selectedShotId = id;
          this._nextFromSelection = true;
          this._selectionGeneration++;
          this._publish({ type: 'selection-changed' });
        },
        renameShot: (sceneId, shotId, title) => {
          const { scene, shot } = this._getShot(sceneId, shotId);
          if (!shot) return;
          shot.title = title.trim() || shot.title;
          this._saveProject();
          this._shotOutcome('shot-renamed', scene, shot);
        },
        create: (name) => this._createScene(name),
        deleteScene: () => this._deleteSelectedScene(),
        stories: () => this._toggleSelectedSceneInStories(),
        thumb: () => this.captureSceneThumb(),
        tag: (tag) => this._toggleSelectedSceneTag(tag),
        capture: () => this.captureShot(),
        update: () => this.updateSelectedShot(),
        start: (id) => this.startScene(id),
        stop: (reason) => this.stopScene(reason),
        next: () => this.runNextScene(),
        export: () => this.exportProject(),
        import: (file) => this.importProjectFile(file),
        reviewImport: (file) => this._sharing.preview(file),
        download: () => this.downloadLastRunMetadata(),
        load: (sceneId, shotId) => this.loadShot(sceneId, shotId),
        deleteShot: (sceneId, shotId) => this.deleteShot(sceneId, shotId),
        moveShot: (sceneId, shotId, index) =>
          this.moveShot(sceneId, shotId, index),
      },
    });
  }

  /** Rebuild the scene dropdown options and sync the selected value. */
  _renderSceneSelect() {
    if (
      !this._project.scenes.some((scene) => scene.id === this._selectedSceneId)
    ) {
      this._selectedSceneId = this._project.scenes[0]?.id || null;
    }
    this._publish({ type: 'scene-options-changed' });
  }

  /**
   * Rebuild the shot list DOM for the currently selected scene.
   * Each shot row shows title, style/detection/duration metadata, and
   * LOAD/DEL action buttons. Supports click-to-select and double-click rename.
   */
  _renderShotList() {
    const scene = this._getSelectedScene();
    if (
      scene?.shots.length &&
      !scene.shots.some((shot) => shot.id === this._selectedShotId)
    ) {
      this._selectedShotId = scene.shots[0].id;
    }
    this._publish({ type: 'shots-changed' });
  }

  /**
   * Look up the currently selected scene object.
   * @returns {Object|null} The scene, or null if no valid selection
   */
  _getSelectedScene() {
    return (
      this._project.scenes.find(
        (scene) => scene.id === this._selectedSceneId,
      ) || null
    );
  }

  /**
   * Look up a scene by ID across the persisted project first, then transient scenes.
   * @param {string|null|undefined} sceneId
   * @returns {Object|null}
   */
  _findScene(sceneId) {
    if (!sceneId) return null;
    const persisted = this._project.scenes.find((item) => item.id === sceneId);
    if (persisted) return persisted;
    return this._transientScenes.get(sceneId) || null;
  }

  /** Record which scene's layer state most recently landed. */
  _setLoadedScene(scene) {
    this._loadedSceneId = scene?.id ?? null;
    this._loadedScene = scene ?? null;
  }

  /** Resolve the currently loaded scene, keeping the loaded snapshot authoritative for release. */
  _resolveLoadedScene() {
    if (!this._loadedSceneId) return null;
    if (this._loadedScene?.id === this._loadedSceneId) return this._loadedScene;
    return this._findScene(this._loadedSceneId);
  }

  /**
   * Register, replace, or remove an in-memory transient scene by ID.
   * Transient scenes can be loaded, played, and seeked through this director
   * without being written by `_saveProject()`, listed by `listScenes()`, or
   * hijacking the persisted Scenes panel selection.
   * @param {string} sceneId
   * @param {Object|null|undefined} scene - Scene to install, or null/undefined to clear.
   * @returns {boolean} False when `sceneId` is empty or collides with a persisted project scene.
   */
  setTransientScene(sceneId, scene) {
    if (typeof sceneId !== 'string' || !sceneId) return false;
    if (scene == null) {
      if (!this._transientScenes.delete(sceneId)) {
        return !this._project.scenes.some((item) => item.id === sceneId);
      }
      if (this._loadedSceneId === sceneId) {
        this._interactions?.clear();
      }
      if (this._activeSceneId === sceneId && !this._running) {
        const loadedScene =
          this._loadedSceneId && this._loadedSceneId !== sceneId
            ? this._findScene(this._loadedSceneId)
            : null;
        this._activeSceneId = loadedScene ? loadedScene.id : null;
        this._activeShotId = null;
      }
      return true;
    }
    if (typeof scene !== 'object' || !Array.isArray(scene.shots)) return false;
    if (this._project.scenes.some((item) => item.id === sceneId)) return false;
    const normalized = scene.id === sceneId ? scene : { ...scene, id: sceneId };
    const previous = this._transientScenes.get(sceneId);
    this._transientScenes.set(sceneId, normalized);
    if (this._loadedSceneId === sceneId && previous !== normalized) {
      this._interactions?.clear();
    }
    if (
      this._activeSceneId === sceneId &&
      !this._running &&
      !normalized.shots.some((item) => item.id === this._activeShotId)
    ) {
      this._activeShotId = null;
    }
    return true;
  }

  /**
   * Look up a scene (persisted or transient) by ID.
   * @param {string} sceneId
   * @returns {Object|null}
   */
  getScene(sceneId) {
    return this._findScene(sceneId);
  }

  /** Whether run metadata from a completed run is available for download. */
  get hasRun() {
    return !!this._lastRunJson;
  }

  /**
   * Publish a status message in the scene panel while this director is active.
   * Accepts a string or a `() => string` thunk (re-evaluated on locale change).
   * @param {string|(() => string)} text
   */
  setStatus(text) {
    this._setFormatStatus(text);
  }

  /**
   * Record the active playback shot and, for persisted project scenes, sync
   * the Scenes panel selection without letting transient scenes hijack it.
   * @param {Object} scene
   * @param {Object} shot
   */
  _selectPlaybackShot(scene, shot) {
    this._activeSceneId = scene.id;
    this._activeShotId = shot.id;
    if (!this._project.scenes.includes(scene) || this._nextFromSelection)
      return;
    this._selectedSceneId = scene.id;
    this._selectedShotId = scene.shots.includes(shot)
      ? shot.id
      : scene.shots[0]?.id || null;
    this._renderSceneSelect();
    this._renderShotList();
  }

  /**
   * Resolve a scene and shot by their IDs.
   * @param {string} sceneId
   * @param {string} shotId
   * @returns {{ scene: Object|undefined, shot: Object|undefined }}
   */
  _getShot(sceneId, shotId) {
    const scene = this._findScene(sceneId) || undefined;
    const shot = scene?.shots.find((item) => item.id === shotId);
    return { scene, shot };
  }

  /** Append a named empty scene after the controls accept the creation prompt. */
  _createScene(sceneName) {
    if (!sceneName) return;

    const scene = {
      id: uid('scene'),
      // i18n-ignore: stored English, like normalizeProject; displaySceneTitle translates it.
      title: sceneName.trim() || `Scene ${this._project.scenes.length + 1}`,
      shots: [],
    };

    this._project.scenes.push(scene);
    this._selectedSceneId = scene.id;
    this._selectedShotId = null;
    this._saveProject();
    this._publish({ type: 'scene-created', scene });
  }

  /** Delete the currently selected scene after user confirmation. Resets to defaults if empty. */
  _deleteSelectedScene() {
    const scene = this._getSelectedScene();
    if (!scene) return;

    this._project.scenes = this._project.scenes.filter(
      (item) => item.id !== scene.id,
    );
    // Restore default recipes if the user deleted all scenes
    if (!this._project.scenes.length) {
      this._project = createDefaultProject();
    }

    this._selectedSceneId = this._project.scenes[0]?.id || null;
    this._selectedShotId = this._project.scenes[0]?.shots[0]?.id || null;
    if (!this._running && this._activeSceneId === scene.id) {
      this._activeSceneId = null;
      this._activeShotId = null;
    }
    this._saveProject();
    this._publish({ type: 'scene-deleted', scene });
    if (scene.stories) this._publish({ type: 'stories-changed' });
  }

  /** SAVE TO STORIES / REMOVE FROM STORIES for the selected scene. */
  _toggleSelectedSceneInStories() {
    const scene = this._getSelectedScene();
    if (!scene) return;
    const on = !scene.stories;
    if (!this.setSceneInStories(scene.id, on)) return;
    this._updateStatus(() =>
      on ? t('Saved to Stories') : t('Removed from Stories'),
    );
  }

  /** A tag chip: add the tag to the selected scene, or take it off. */
  _toggleSelectedSceneTag(tag) {
    const scene = this._getSelectedScene();
    if (!scene || !STORY_TAGS.includes(tag)) return;
    const tags = scene.storyTags ?? [];
    const next = tags.includes(tag)
      ? tags.filter((item) => item !== tag)
      : [...tags, tag];
    // The panel disables the other chips once a scene has the most tags.
    this.setSceneStoryTags(scene.id, next);
  }

  /**
   * Set the tags a scene shows on its Stories card.
   * @param {string} sceneId
   * @param {string[]} tags Keys from STORY_TAGS, at most STORY_TAG_LIMIT.
   * @returns {boolean} False when the scene does not exist, a tag is not
   *   one of STORY_TAGS, or the project could not be saved (the tags stay as
   *   they were and the save error is shown).
   */
  setSceneStoryTags(sceneId, tags) {
    const scene = this._project.scenes.find(({ id }) => id === sceneId);
    const next = [...new Set(tags)];
    if (
      !scene ||
      next.length > STORY_TAG_LIMIT ||
      !next.every((tag) => STORY_TAGS.includes(tag))
    )
      return false;
    const previous = scene.storyTags;
    if (next.length) scene.storyTags = next;
    else delete scene.storyTags;
    if (!this._saveProject()) {
      if (previous === undefined) delete scene.storyTags;
      else scene.storyTags = previous;
      return false;
    }
    this._publish({ type: 'story-details-changed', scene });
    if (scene.stories) this._publish({ type: 'stories-changed' });
    return true;
  }

  /**
   * THUMBNAIL: keep the globe as drawn now as the selected scene's
   * Stories card image.
   * @returns {Promise<boolean>} Whether a thumbnail was stored.
   */
  async captureSceneThumb() {
    const scene = this._getSelectedScene();
    if (!scene || this._destroyed) return false;
    const canCapture = () => {
      const map = this.styleManager.mapStackController?.getState();
      return map?.activeId === 'esri-imagery' && map.status === 'ready';
    };
    if (!canCapture()) {
      this._updateStatus(() =>
        t('Switch to Esri World Imagery to capture a thumbnail'),
      );
      return false;
    }
    let thumb;
    try {
      thumb = await captureStoryThumb(
        { frame: findFrame(this.viewer), canvas: canvasOf(this.viewer) },
        {
          createCanvas: () => document.createElement('canvas'),
          creditForFrame: () =>
            canCapture()
              ? findCredits(this.viewer)
                  ?.list()
                  .find(({ text }) => text.startsWith('Powered by Esri'))?.text
              : null,
        },
      );
    } catch (error) {
      console.warn('[Scenes] Could not capture the thumbnail:', error);
      if (!this._destroyed)
        this._updateStatus(() => t('Thumbnail could not be captured'));
      return false;
    }
    if (!thumb) {
      if (!this._destroyed)
        this._updateStatus(() => t('Thumbnail could not be captured'));
      return false;
    }
    // The scene may have gone while the frame was drawn.
    if (this._destroyed || !this._project.scenes.includes(scene)) return false;
    return this.setSceneStoryThumb(scene.id, thumb);
  }

  /**
   * Store a scene's Stories card thumbnail.
   * @param {string} sceneId
   * @param {string} thumb A JPEG or PNG data URL (see storyThumb.js).
   * @returns {boolean} False when the scene does not exist.
   */
  setSceneStoryThumb(sceneId, thumb) {
    const scene = this._project.scenes.find(({ id }) => id === sceneId);
    if (!scene) return false;
    const previous = scene.storyThumb;
    scene.storyThumb = thumb;
    if (!this._saveProject()) {
      // An invalid or oversized image is not kept; the save error is shown.
      if (previous === undefined) delete scene.storyThumb;
      else scene.storyThumb = previous;
      return false;
    }
    this._publish({ type: 'story-details-changed', scene });
    if (scene.stories) this._publish({ type: 'stories-changed' });
    this._updateStatus(() => t('Thumbnail captured'));
    return true;
  }

  /**
   * Snapshot the current enabled/params state of every registered data layer,
   * with the params a layer keeps for scene shots.
   * @returns {Object.<string, { enabled: boolean, params?: Object }>}
   */
  _captureLayerStates() {
    const layers = {};
    for (const layer of this.dataManager.getAll()) {
      const params = this.dataManager.getLayerParams(layer.id, { scene: true });
      layers[layer.id] = {
        enabled: !!layer.enabled,
        ...(params ? { params } : {}),
      };
    }
    return layers;
  }

  /**
   * Upgrade an exact legacy, browser-saved scene into the current shot
   * inventory. Recipe matching leaves unrelated user-authored scenes untouched.
   * The original project is checkpointed before the first mutation.
   */
  _bootstrapLegacyShotPacks() {
    for (const recipe of SCENE_APPEND_RECIPES) {
      const bootstrap = recipe.legacySceneBootstrap;
      if (!bootstrap || !Array.isArray(bootstrap.cameraPath)) continue;
      const expectedTitles = Array.isArray(bootstrap.fromShotTitles)
        ? bootstrap.fromShotTitles
        : [];
      const scene = this._project.scenes.find(
        (candidate) =>
          candidate.title === bootstrap.targetSceneTitle &&
          candidate.shots.length === expectedTitles.length &&
          candidate.shots.every(
            (shot, index) => shot.title === expectedTitles[index],
          ),
      );
      if (!scene) continue;

      const originalProject = deepClone(this._project);
      try {
        localStorage.setItem(
          STORAGE_CHECKPOINT_KEY,
          JSON.stringify(originalProject),
        );
      } catch {
        this._toastStorageError();
        continue;
      }

      const canonicalBase = recipeToScene({
        ...recipe,
        id: null,
        cameraPath: bootstrap.cameraPath,
      }).shots;
      for (
        let index = 0;
        index < Math.min(scene.shots.length, canonicalBase.length);
        index++
      ) {
        canonicalBase[index].id = scene.shots[index].id;
        canonicalBase[index].camera = deepClone(scene.shots[index].camera);
      }
      scene.shots = canonicalBase;

      const result = this.appendShotPack(scene.id, recipe.id, {
        writeCheckpoint: false,
        render: false,
        announce: false,
      });
      if (!result.appended) {
        this._project = originalProject;
        continue;
      }
      this._selectedSceneId = scene.id;
      this._selectedShotId = scene.shots[0]?.id || null;
    }
  }

  /**
   * Append a versioned shot pack to one exact persisted
   * Scene. Existing authored shots are never replaced, and the pack marker
   * makes repeat invocations idempotent.
   *
   * @param {string} sceneId Exact target Scene id
   * @param {string} packId Registered append-recipe id
   * @param {Object} [options]
   * @param {boolean} [options.writeCheckpoint=true]
   * @param {boolean} [options.render=true]
   * @param {boolean} [options.announce=true]
   * @returns {{appended: boolean, reason?: string, shotCount?: number, firstShotId?: string}}
   */
  appendShotPack(
    sceneId,
    packId,
    { writeCheckpoint = true, render = true, announce = true } = {},
  ) {
    const scene = this._project.scenes.find(
      (candidate) => candidate.id === sceneId,
    );
    if (!scene) return { appended: false, reason: 'scene-not-found' };
    const recipe = getSceneAppendRecipeById(packId);
    if (!recipe) return { appended: false, reason: 'pack-not-found' };
    scene.appliedShotPacks ||= [];
    const marker = scene.appliedShotPacks.find(
      (entry) => entry.id === recipe.id,
    );
    const targetVersion = Number(recipe.version) || 1;
    if ((Number(marker?.version) || 0) >= targetVersion) {
      return { appended: false, reason: 'already-appended' };
    }

    const pack = recipeToScene(recipe);
    const existingPackShots = scene.shots.filter(
      (shot) => shot.sourcePackId === recipe.id,
    );
    const expanding =
      recipe.expansionFromVersion &&
      marker?.version > 0 &&
      marker.version <= recipe.expansionFromVersion &&
      existingPackShots.length !== recipe.requiredSourcePackBeatIds.length;
    const existingPackBeatIds = existingPackShots.map(
      (shot) => shot.layers?.[recipe.requiredSourcePackLayerId]?.params?.beatId,
    );
    const previousSourcePackVariants = Array.isArray(
      recipe.previousRequiredSourcePackBeatIdVariants,
    )
      ? recipe.previousRequiredSourcePackBeatIdVariants
      : [recipe.previousRequiredSourcePackBeatIds];
    if (
      expanding &&
      !previousSourcePackVariants.some(
        (beatIds) =>
          JSON.stringify(existingPackBeatIds) === JSON.stringify(beatIds),
      )
    ) {
      return {
        appended: false,
        updated: false,
        reason: 'source-pack-mismatch',
      };
    }
    const adoptableTitles = new Set(
      Array.isArray(recipe.adoptExistingShotTitles)
        ? recipe.adoptExistingShotTitles
        : [],
    );
    const adoptedShotIds = new Map();
    if (expanding && adoptableTitles.size) {
      for (const packShot of pack.shots) {
        if (!adoptableTitles.has(packShot.title)) continue;
        const packBeatId =
          packShot.layers?.[recipe.requiredSourcePackLayerId]?.params?.beatId;
        if (
          existingPackShots.some(
            (shot) =>
              shot.layers?.[recipe.requiredSourcePackLayerId]?.params
                ?.beatId === packBeatId,
          )
        )
          continue;
        const candidates = scene.shots.filter(
          (shot) => !shot.sourcePackId && shot.title === packShot.title,
        );
        if (candidates.length === 1)
          adoptedShotIds.set(packShot.id, candidates[0].id);
      }
    }
    const appendedShots = marker
      ? expanding
        ? pack.shots.filter(
            (shot) =>
              !existingPackShots.some(
                (existing) =>
                  existing.layers?.[recipe.requiredSourcePackLayerId]?.params
                    ?.beatId ===
                  shot.layers?.[recipe.requiredSourcePackLayerId]?.params
                    ?.beatId,
              ) && !adoptedShotIds.has(shot.id),
          )
        : []
      : pack.shots;
    const nextShots = deepClone([...scene.shots, ...appendedShots]);
    for (const [packShotId, existingShotId] of adoptedShotIds) {
      const existingShot = nextShots.find((shot) => shot.id === existingShotId);
      const packShot = pack.shots.find((shot) => shot.id === packShotId);
      if (!existingShot || !packShot) continue;
      existingShot.sourcePackId = recipe.id;
      existingShot.sourcePackVersion = targetVersion;
      existingShot.layers = {
        ...deepClone(existingShot.layers || {}),
        ...deepClone(packShot.layers),
      };
    }
    if (expanding) {
      // Insert additions around existing beats, never replace their IDs/cameras.
      for (let i = pack.shots.length - 1; i >= 0; i--) {
        const added = appendedShots.find(
          (shot) => shot.id === pack.shots[i].id,
        );
        if (!added) continue;
        const at = nextShots.findIndex((shot) => shot.id === added.id);
        const [shot] = nextShots.splice(at, 1);
        const nextBeatId =
          pack.shots[i + 1]?.layers?.[recipe.requiredSourcePackLayerId]?.params
            ?.beatId;
        const before = nextShots.findIndex(
          (item) =>
            item.sourcePackId === recipe.id &&
            item.layers?.[recipe.requiredSourcePackLayerId]?.params?.beatId ===
              nextBeatId,
        );
        nextShots.splice(before < 0 ? nextShots.length : before, 0, shot);
      }
    }
    const requiredShotTitles = Array.isArray(recipe.requiredShotTitles)
      ? recipe.requiredShotTitles
      : [];
    const addedBindings = Object.fromEntries([
      ...appendedShots.map((shot) => [shot.title, shot.id]),
      ...[...adoptedShotIds]
        .map(([packShotId, existingShotId]) => [
          pack.shots.find((shot) => shot.id === packShotId)?.title,
          existingShotId,
        ])
        .filter(([title]) => typeof title === 'string'),
    ]);
    const markerBindings = marker?.shotBindings
      ? { ...marker.shotBindings, ...addedBindings }
      : null;
    if (requiredShotTitles.length) {
      const resolvedShots = markerBindings
        ? requiredShotTitles.map(
            (title) =>
              nextShots.find((shot) => shot.id === markerBindings[title]) ||
              null,
          )
        : nextShots;
      const inventoryMatches =
        resolvedShots.length === requiredShotTitles.length &&
        (markerBindings
          ? resolvedShots.every(Boolean) &&
            new Set(resolvedShots.map((shot) => shot.id)).size ===
              requiredShotTitles.length
          : resolvedShots.every(
              (shot, index) => shot.title === requiredShotTitles[index],
            ));
      if (!inventoryMatches) {
        this._updateStatus(() =>
          t('Cannot update {scene}: shot inventory changed', {
            scene: t(recipe.title),
          }),
        );
        return {
          appended: false,
          updated: false,
          reason: 'shot-inventory-mismatch',
        };
      }
    }
    const requiredSourcePackBeatIds = Array.isArray(
      recipe.requiredSourcePackBeatIds,
    )
      ? recipe.requiredSourcePackBeatIds
      : [];
    const requiredSourcePackLayerId =
      typeof recipe.requiredSourcePackLayerId === 'string'
        ? recipe.requiredSourcePackLayerId
        : null;
    if (requiredSourcePackBeatIds.length && requiredSourcePackLayerId) {
      const sourcePackBeatIds = nextShots
        .filter((shot) => shot.sourcePackId === recipe.id)
        .map(
          (shot) => shot.layers?.[requiredSourcePackLayerId]?.params?.beatId,
        );
      const sourcePackMatches =
        sourcePackBeatIds.length === requiredSourcePackBeatIds.length &&
        sourcePackBeatIds.every(
          (beatId, index) => beatId === requiredSourcePackBeatIds[index],
        );
      if (!sourcePackMatches) {
        this._updateStatus(() =>
          t('Cannot update {scene}: evidence beats changed', {
            scene: t(recipe.title),
          }),
        );
        return {
          appended: false,
          updated: false,
          reason: 'source-pack-mismatch',
        };
      }
    }

    const resolvePatchedShot = (patch) => {
      const boundShotId = markerBindings?.[patch.title];
      if (boundShotId)
        return nextShots.find((shot) => shot.id === boundShotId) || null;
      const matches = nextShots.filter((shot) => shot.title === patch.title);
      return matches.length === 1 ? matches[0] : null;
    };
    const resolvedPatches = (recipe.shotPatches || []).map((patch) => ({
      patch,
      shot: resolvePatchedShot(patch),
    }));
    if (resolvedPatches.some(({ shot }) => !shot)) {
      this._updateStatus(() =>
        t('Cannot update {scene}: shot bindings are incomplete', {
          scene: t(recipe.title),
        }),
      );
      return {
        appended: false,
        updated: false,
        reason: 'shot-bindings-incomplete',
      };
    }

    let patchedShotCount = 0;
    for (const { patch, shot } of resolvedPatches) {
      if (patch.camera && !expanding) {
        shot.camera = normalizeShot({ ...shot, camera: patch.camera }).camera;
      }
      if (Number.isFinite(Number(patch.holdSec))) {
        shot.holdSec = Math.max(0, Number(patch.holdSec));
      }
      if (patch.visual) {
        shot.visual = normalizeShot({
          ...shot,
          visual: { ...shot.visual, ...patch.visual },
        }).visual;
      }
      shot.layers ||= {};
      for (const [layerId, target] of Object.entries(patch.layers || {})) {
        shot.layers[layerId] = normalizeLayerEntry(target);
      }
      patchedShotCount++;
    }
    const nextReleaseLayerIds = [
      ...new Set([
        ...(scene.releaseLayerIds || []),
        ...(pack.releaseLayerIds || []),
      ]),
    ];
    const shotBindings = Object.fromEntries(
      requiredShotTitles
        .map((title) => [
          title,
          nextShots.find((shot) => shot.id === markerBindings?.[title])?.id ??
            nextShots.find((shot) => shot.title === title)?.id,
        ])
        .filter(([, shotId]) => typeof shotId === 'string'),
    );

    if (writeCheckpoint) {
      try {
        localStorage.setItem(
          STORAGE_CHECKPOINT_KEY,
          JSON.stringify(this._project),
        );
      } catch {
        this._toastStorageError();
        return { appended: false, reason: 'checkpoint-failed' };
      }
    }

    scene.shots = nextShots;
    scene.releaseLayerIds = nextReleaseLayerIds;
    const nextMarker = {
      id: recipe.id,
      version: targetVersion,
      ...(Object.keys(shotBindings).length ? { shotBindings } : {}),
    };
    if (marker) {
      const markerIndex = scene.appliedShotPacks.indexOf(marker);
      scene.appliedShotPacks[markerIndex] = nextMarker;
    } else {
      scene.appliedShotPacks.push(nextMarker);
    }
    this._selectedSceneId = scene.id;
    this._selectedShotId = appendedShots[0]?.id || this._selectedShotId;
    const saved = this._saveProject();
    if (render) {
      this._renderSceneSelect();
      this._renderShotList();
    }
    if (announce && saved) {
      this._updateStatus(() =>
        marker
          ? tn(
              patchedShotCount,
              'Updated {count} shot: {scene}',
              'Updated {count} shots: {scene}',
              { scene: t(recipe.title) },
            )
          : tn(
              appendedShots.length,
              'Appended {count} shot: {scene}',
              'Appended {count} shots: {scene}',
              { scene: t(recipe.title) },
            ),
      );
    }
    return {
      appended: appendedShots.length > 0,
      updated: Boolean(marker),
      shotCount: appendedShots.length,
      patchedShotCount,
      firstShotId: appendedShots[0]?.id,
    };
  }

  /**
   * Capture the current camera position, visual state, and layer states as a
   * new shot appended to the selected scene, creating a scene first when none
   * is selected.
   */
  captureShot() {
    const camera = this.styleManager.getCameraState();
    if (!camera) {
      this._updateStatus(() => t('Cannot capture shot: camera not ready'));
      return;
    }
    // With no scene, start one first, as NEW SCENE does.
    if (!this._getSelectedScene())
      this._createScene(
        // i18n-ignore: stored English, like _createScene's own fallback.
        `Scene ${this._project.scenes.length + 1}`,
      );
    const scene = this._getSelectedScene();
    if (!scene) return;

    const shot = normalizeShot(
      {
        id: uid('shot'),
        // i18n-ignore: stored English; displayShotTitle translates it when shown.
        title: `Shot ${scene.shots.length + 1}`,
        durationSec: DEFAULT_SHOT_DURATION_SEC,
        holdSec: DEFAULT_HOLD_SEC,
        camera,
        visual: this.styleManager.getVisualState(),
        layers: this._captureLayerStates(),
      },
      scene.shots.length,
    );

    scene.shots.push(shot);
    this._selectedShotId = shot.id;
    const saved = this._saveProject();
    this._shotOutcome('shot-captured', scene, shot);
    if (scene.stories) this._publish({ type: 'stories-changed' });
    if (saved) {
      this._updateStatus(() =>
        t('Captured: {scene} / {shot}', {
          scene: displaySceneTitle(scene),
          shot: displayShotTitle(shot.title, shot, scene),
        }),
      );
    }
  }

  /**
   * Overwrite the currently selected shot's camera, visual, and layer states
   * with the live viewport state. Useful for fine-tuning a shot in-place.
   */
  updateSelectedShot() {
    const scene = this._getSelectedScene();
    if (!scene) return;

    const shot = scene.shots.find((item) => item.id === this._selectedShotId);
    if (!shot) {
      this._updateStatus(() => t('Select a shot first'));
      return;
    }

    const camera = this.styleManager.getCameraState();
    if (!camera) return;

    shot.camera = shot.move
      ? { ...camera, altitudeReference: 'ellipsoid' }
      : camera;
    shot.visual = this.styleManager.getVisualState();
    shot.layers = this._captureLayerStates();

    const saved = this._saveProject();
    this._shotOutcome('shot-updated', scene, shot);
    if (scene.stories && scene.shots[0] === shot)
      this._publish({ type: 'stories-changed' });
    if (saved) {
      this._updateStatus(() =>
        t('Updated: {scene} / {shot}', {
          scene: displaySceneTitle(scene),
          shot: displayShotTitle(shot.title, shot, scene),
        }),
      );
    }
  }

  /**
   * Delete a specific shot from a scene after user confirmation.
   * @param {string} sceneId
   * @param {string} shotId
   */
  deleteShot(sceneId, shotId) {
    const scene = this._project.scenes.find((item) => item.id === sceneId);
    const shot = scene?.shots.find((item) => item.id === shotId);
    if (!scene || !shot) return;

    const index = scene.shots.indexOf(shot);
    scene.shots = scene.shots.filter((item) => item.id !== shot.id);
    if (this._selectedSceneId === sceneId) {
      this._selectedShotId = scene.shots[0]?.id || null;
    }
    if (
      !this._running &&
      this._activeSceneId === sceneId &&
      this._activeShotId === shotId
    ) {
      this._activeShotId =
        sceneId === this._selectedSceneId ? this._selectedShotId : null;
    }
    const inStories = !!scene.stories;
    // A scene without shots has nothing to show in Stories.
    if (!scene.shots.length) delete scene.stories;
    this._saveProject();
    this._shotOutcome('shot-deleted', scene, shot, index);
    if (inStories) this._publish({ type: 'stories-changed' });
  }

  /**
   * Move a shot to another place in its scene's playback order, the shots
   * between shifting over (the shot list's up and down buttons swap it with
   * its neighbour). Not while the scene plays.
   * @param {string} sceneId
   * @param {string} shotId
   * @param {number} index Its new place, kept within the scene's shots.
   * @returns {boolean} Whether it moved.
   */
  moveShot(sceneId, shotId, index) {
    if (this._running || !Number.isInteger(index)) return false;
    const scene = this._project.scenes.find((item) => item.id === sceneId);
    const shot = scene?.shots.find((item) => item.id === shotId);
    if (!scene || !shot) return false;
    const from = scene.shots.indexOf(shot);
    const to = Math.max(0, Math.min(scene.shots.length - 1, index));
    if (from === to) return false;
    const shots = scene.shots.filter((item) => item !== shot);
    shots.splice(to, 0, shot);
    scene.shots = shots;
    this._saveProject();
    this._shotOutcome('shot-moved', scene, shot, to);
    if (scene.stories) this._publish({ type: 'stories-changed' });
    return true;
  }

  /**
   * Load a single shot: apply its visual state, enable/disable layers, and fly
   * the camera to the shot's position. Blocked while a scene run is active.
   *
   * The newest LOAD wins. Two shot rows clicked in quick succession (or a
   * voice load landing on top of a click) both suspend on the visual and layer
   * awaits below; without a generation the OLDER request can complete second
   * and overwrite the operator's newer intent — the camera ends on shot A
   * while the panel reads shot B.
   *
   * @param {string} sceneId
   * @param {string} shotId
   * @param {Object} [options]
   * @param {number} [options.flyDuration=2.2] - Camera flight duration in seconds
   * @param {Object|null} [options.fromCamera=null] - Optional authored replay start pose
   * @param {Object|null} [options.sceneSeek=null] - Deterministic authored-clock snapshot
   */
  loadShot(sceneId, shotId, options) {
    if (this._destroyed)
      return Promise.resolve({ started: false, reason: 'destroyed' });
    this._bumpSceneSeekGeneration();
    this._interactionTransitions = 0;
    const previousGeneration = this._loadGeneration;
    const work = this._loadShot(sceneId, shotId, options);
    const generation = this._loadGeneration;
    const ownsLoad = generation !== previousGeneration;
    return this._trackWork(
      work.then(
        (result) => {
          if (
            ownsLoad &&
            !result?.started &&
            generation === this._loadGeneration
          )
            this._setSceneMediaPlayback();
          return result;
        },
        (error) => {
          if (ownsLoad && generation === this._loadGeneration)
            this._setSceneMediaPlayback();
          throw error;
        },
      ),
    );
  }

  async _loadShot(
    sceneId,
    shotId,
    {
      flyDuration = null,
      fromCamera = null,
      sceneSeek = null,
      playMedia = false,
      selectionGeneration = null,
    } = {},
  ) {
    if (this._running) return { started: false, reason: 'already-running' };
    const { scene, shot } = this._getShot(sceneId, shotId);
    if (!scene || !shot) return { started: false, reason: 'shot-not-found' };
    flyDuration ??= shot.move ? shot.durationSec : 2.2;
    const releaseAuthority = this._releaseAuthority();
    const previousScene = this._resolveLoadedScene();

    if (!this._claimCameraOwnership())
      return { started: false, reason: 'camera-unavailable' };
    if (fromCamera) this._setCameraView(fromCamera);

    // Supersede the previous LOAD before reserving this one: aborting first
    // means an in-flight layer transition is cancelled (and rolled back by the
    // manager) rather than merely ignored once it has already committed.
    this._cancelActiveSceneTravel();
    this._usesAuthoredCamera = !!shot.move;
    this._setSceneMediaPlayback();
    this._interactions?.clear();
    this._dataPacks?.clear();
    this._loadAbort?.abort();
    const controller = new AbortController();
    this._loadAbort = controller;
    const token = this._loadToken(++this._loadGeneration, controller.signal);
    if (
      selectionGeneration === null ||
      this._selectionGeneration === selectionGeneration
    ) {
      this._nextFromSelection = false;
    }
    this._clock.stopShot();
    this._setProgress(0);

    if (
      previousScene &&
      (previousScene.id !== scene.id ||
        (!this._project.scenes.includes(previousScene) &&
          previousScene !== scene))
    ) {
      const released = await this._releaseSceneLayers(
        previousScene,
        token,
        releaseAuthority,
      );
      if (!released || token.cancelled) {
        if (!token.cancelled)
          this._updateStatus(() =>
            t('Could not leave scene: {scene}', {
              scene: displaySceneTitle(previousScene),
            }),
          );
        return;
      }
      this._setLoadedScene(null);
      if (this._activeSceneId === previousScene.id) {
        this._activeSceneId = null;
        this._activeShotId = null;
      }
    }

    const isPersisted = this._project.scenes.includes(scene);
    const targetValid = () => {
      const live = this._findScene(sceneId);
      if (!live) return false;
      if (isPersisted) {
        return live === scene && live.shots.includes(shot);
      }
      return (
        this._transientScenes.get(sceneId) === live &&
        live.shots.some((item) => item.id === shotId)
      );
    };
    const abortSuperseded = () => {
      this._clock.stopShot();
      this._setSceneMediaPlayback();
      if (this._loadAbort === controller) this._loadAbort = null;
      return { started: false, reason: 'superseded' };
    };
    if (!targetValid()) return abortSuperseded();

    this._selectPlaybackShot(scene, shot);

    await this.styleManager.applyVisualState(this._visualStateForShot(shot), {
      isCurrent: () => !token.cancelled,
    });
    if (token.cancelled) return;
    if (!targetValid()) return abortSuperseded();
    const seekState =
      sceneSeek && typeof sceneSeek === 'object' ? sceneSeek : null;
    // Previous-scene disable revokes media ownership. Grant the target only
    // after release and visual setup have succeeded for this live LOAD.
    if (playMedia && !seekState)
      this._setSceneMediaPlayback(scene, shot, token);
    const layerResult = await this._applyLayerStates(
      this._layerStatesForShot(scene, shot, {
        cameraSettled: seekState ? seekState.cameraProgress >= 1 : false,
        sceneSeek: seekState,
      }),
      token,
    );
    if (token.cancelled) return;
    // Layer state is already user-visible before the camera flight settles.
    // Record its owner now so a newer cross-scene LOAD can release it even if
    // it supersedes this request during the flight or is invalidated mid-reconcile.
    this._setLoadedScene(scene);
    if (!targetValid()) return abortSuperseded();
    if (layerResult.refused.length) {
      if (this._loadAbort === controller) this._loadAbort = null;
      return { started: false, reason: 'layers-refused' };
    }
    if (!(await this._applyDataPacks(scene, shot, token)))
      return { started: false, reason: 'data-packs-unavailable' };
    if (token.cancelled) return;
    if (!targetValid()) return abortSuperseded();
    if (seekState) {
      this._setCameraView(
        seekState.camera || resolveCameraPose(scene, shot.camera),
      );
      this._setProgress(seekState.sceneProgress);
      this._publishSceneClock(scene, shot, seekState.sceneElapsedSec, {
        running: false,
        seeking: true,
      });
      if (this._loadAbort === controller) this._loadAbort = null;
      this._updateStatus(() =>
        t('Seeked: {scene} / {shot}', {
          scene: displaySceneTitle(scene),
          shot: displayShotTitle(shot.title, shot, scene),
        }),
      );
      this._activateInteractions(scene, shot);
      return { started: true, shotId };
    }
    const holdSec = this._effectiveShotHoldSec(scene, shot);
    const flightShare = flyDuration / Math.max(0.001, flyDuration + holdSec);
    const sceneTiming = this._sceneTimingForShot(scene, shot);
    this._startShotProgress(
      token,
      flyDuration,
      sceneTiming.startProgress,
      sceneTiming.startProgress + sceneTiming.durationProgress * flightShare,
      {
        scene,
        shot,
        sceneElapsedFrom: sceneTiming.startElapsedSec,
        sceneElapsedTo: sceneTiming.startElapsedSec + flyDuration,
      },
    );
    const cameraTravel = this._beginShotTravel(scene, shot, flyDuration);
    try {
      // Camera motion starts synchronously before yielding. Publish the
      // trail phase immediately afterward so its clock overlaps actual
      // camera motion, never an earlier asynchronous layer-reconcile wait.
      const flight = this._flyShotCamera(scene, shot, flyDuration, token);
      this._publishShotTravel(scene, shot, cameraTravel);
      await flight;
    } catch (error) {
      this._cancelActiveSceneTravel();
      if (!token.cancelled) {
        this._clock.stopShot();
      }
      throw error;
    }
    if (token.cancelled) return;
    if (!targetValid()) return abortSuperseded();
    this._settleShotLayerStates(scene, shot, token, cameraTravel);
    if (token.cancelled) return;
    this._startShotProgress(
      token,
      holdSec,
      sceneTiming.startProgress + sceneTiming.durationProgress * flightShare,
      sceneTiming.endProgress,
      {
        scene,
        shot,
        sceneElapsedFrom: sceneTiming.startElapsedSec + flyDuration,
        sceneElapsedTo: sceneTiming.endElapsedSec,
      },
    );

    if (this._loadAbort === controller) this._loadAbort = null;
    this._activateInteractions(scene, shot);
    this._shotOutcome('shot-loaded', scene, shot);
    this._updateRuntime('');
    return { started: true, shotId };
  }

  /**
   * Treat a scene-owned release layer as OFF in shots that do not declare it.
   * This keeps an appended event lens from leaking backward into the scene's
   * original authored shots while leaving ordinary sparse layer state intact.
   */
  _layerStatesForShot(scene, shot, options) {
    return layerStatesForShot(scene, shot, this._scenePacks, options);
  }

  /** Give opt-in media layers a transient, cancellable shot owner. */
  _setSceneMediaPlayback(scene = null, shot = null, token = null) {
    for (const module of this._sceneMediaModules || [])
      module.setSceneMediaPlayback();
    this._sceneMediaModules = new Set();
    if (!scene || !shot || !token || token.cancelled || token.signal?.aborted)
      return;
    for (const [id, state] of Object.entries(shot.layers || {})) {
      const module = this.dataManager?.layers?.get(id)?.module;
      if (
        !state?.enabled ||
        typeof module?.setSceneMediaPlayback !== 'function'
      )
        continue;
      module.setSceneMediaPlayback({
        sceneId: scene.id,
        shotId: shot.id,
        token,
      });
      this._sceneMediaModules.add(module);
    }
  }

  /** Keep installed append-pack shots on any surface declared by their source recipe. */
  _visualStateForShot(shot) {
    return visualStateForShot(
      shot,
      this._scenePacks,
      this._isMapStackAvailable,
    );
  }

  /** Keep a shot on its final camera pose until its authored layer reveal finishes. */
  _effectiveShotHoldSec(scene, shot, resolvedStates = null) {
    return effectiveShotHoldSec(scene, shot, this._scenePacks, resolvedStates);
  }

  /** Resolve one shot's authored flight plus any runtime-enforced hold. */
  _shotRuntimeDurationSec(scene, shot) {
    return shotRuntimeDurationSec(scene, shot, this._scenePacks);
  }

  /** Signal camera-dependent layers only after the authored flight completes. */
  _settleShotLayerStates(scene, shot, token = null, cameraTravel = null) {
    if (token?.cancelled) return false;
    const settledTravel = cameraTravel
      ? {
          ...cameraTravel,
          active: false,
          completed: true,
          cancelled: false,
        }
      : null;
    const states = this._layerStatesForShot(scene, shot, {
      cameraSettled: true,
      cameraTravel: settledTravel,
    });
    for (const [layerId, state] of Object.entries(states)) {
      if (
        !state?.enabled ||
        state.params?.sceneControls?.deferEvidenceUntilCameraSettled !== true
      ) {
        continue;
      }
      this.dataManager.setLayerParams(layerId, state.params, {
        origin: 'scene',
      });
    }
    if (this._activeSceneTravel?.id === cameraTravel?.id)
      this._activeSceneTravel = null;
    return !token?.cancelled;
  }

  /** Start one camera-owned travel phase that scene layers may follow. */
  _beginShotTravel(scene, shot, durationSec) {
    const travel = {
      id: ++this._sceneTravelGeneration,
      durationSec: Math.max(
        0.2,
        Number(durationSec) || DEFAULT_SHOT_DURATION_SEC,
      ),
      active: true,
      completed: false,
      cancelled: false,
    };
    this._activeSceneTravel = { ...travel, scene, shot };
    return travel;
  }

  /** Publish a travel phase only after the renderer has accepted the camera flight. */
  _publishShotTravel(scene, shot, cameraTravel) {
    const states = this._layerStatesForShot(scene, shot, { cameraTravel });
    for (const [layerId, state] of Object.entries(states)) {
      if (
        !state?.enabled ||
        state.params?.sceneControls?.evidencePathDuringCamera !== true
      )
        continue;
      this.dataManager.setLayerParams(layerId, state.params, {
        origin: 'scene',
      });
    }
  }

  /** Revoke layer-owned travel motion before a newer load, STOP, or teardown. */
  _cancelActiveSceneTravel() {
    this._cameraMotion?.cancel();
    this._usesAuthoredCamera = false;
    // The opening locator owns an additional delayed approach/orbit even after
    // the director's authored flight has settled. Revoke it before cancelling
    // the camera, whose moveEnd/complete callbacks may already be queued.
    this._scenePacks.cancelMotion(
      (id) => this.dataManager?.layers?.get(id)?.module,
    );
    const active = this._activeSceneTravel;
    if (!active) return false;
    this._activeSceneTravel = null;
    const cancelledTravel = {
      id: active.id,
      durationSec: active.durationSec,
      active: false,
      completed: false,
      cancelled: true,
    };
    const states = this._layerStatesForShot(active.scene, active.shot, {
      cameraSettled: false,
      cameraTravel: cancelledTravel,
    });
    for (const [layerId, state] of Object.entries(states)) {
      if (
        !state?.enabled ||
        state.params?.sceneControls?.evidencePathDuringCamera !== true
      )
        continue;
      let cancelled = false;
      try {
        cancelled =
          this.dataManager.setLayerParams(layerId, state.params, {
            origin: 'scene',
          }) !== false;
      } catch (error) {
        console.warn(
          `[Scenes] Could not cancel camera-led state for ${layerId}:`,
          error,
        );
      }
      if (cancelled) continue;
      // Fail closed: an exceptional manager/module must not leave its previous
      // RAF or deadline clock moving after STOP or a superseding LOAD.
      try {
        Promise.resolve(
          this.dataManager.setEnabled(layerId, false, { origin: 'scene' }),
        ).catch((error) =>
          console.warn(
            `[Scenes] Could not disable stale layer ${layerId}:`,
            error,
          ),
        );
      } catch (error) {
        console.warn(
          `[Scenes] Could not disable stale layer ${layerId}:`,
          error,
        );
      }
    }
    return true;
  }

  /** Replay exactly one authored shot from its preceding pose while keeping panels visible. */
  async replayShot(sceneId, shotId) {
    if (this._destroyed) return { started: false, reason: 'destroyed' };
    if (this._running) return { started: false, reason: 'already-running' };
    const { scene, shot } = this._getShot(sceneId, shotId);
    if (!scene || !shot) return { started: false, reason: 'shot-not-found' };
    const shotIndex = scene.shots.findIndex(({ id }) => id === shot.id);
    const previousShot =
      scene.shots[(shotIndex - 1 + scene.shots.length) % scene.shots.length];
    const result = await this.loadShot(sceneId, shotId, {
      playMedia: true,
      flyDuration: shot.durationSec || DEFAULT_SHOT_DURATION_SEC,
      fromCamera: shot.move
        ? null
        : resolveCameraPose(scene, previousShot?.camera),
    });
    return result || { started: false, reason: 'cancelled' };
  }

  /** Continue through this scene's remaining shots without entering recording preview. */
  async continueScene(sceneId, shotId) {
    const { scene, shot } = this._getShot(sceneId, shotId);
    if (!scene || !shot) return { started: false, reason: 'shot-not-found' };
    return this.startScene(sceneId, {
      single: true,
      afterShotId: shotId,
      preview: false,
    });
  }

  /** Load the adjacent shot inside one scene without wrapping at either end. */
  async loadAdjacentShot(sceneId, shotId, direction) {
    if (this._destroyed) return false;
    if (this._running) return false;
    const scene = this._findScene(sceneId);
    const shotIndex = scene?.shots?.findIndex(({ id }) => id === shotId) ?? -1;
    const targetIndex = shotIndex + (direction < 0 ? -1 : 1);
    const target = scene?.shots?.[targetIndex];
    if (!target) return false;
    const result = await this.loadShot(scene.id, target.id);
    return result?.started === true;
  }

  /** Resolve absolute authored-clock timing for one shot. */
  _sceneTimingForShot(scene, shot) {
    return sceneTimingForShot(scene, shot, (scene, shot) =>
      this._shotRuntimeDurationSec(scene, shot),
    );
  }

  /** Resolve a normalized scene-clock position to a shot, phase, and camera pose. */
  _sceneSeekState(scene, progress) {
    return sceneSeekState(
      scene,
      progress,
      (scene, shot) => this._shotRuntimeDurationSec(scene, shot),
      (scene, shot) => this._effectiveShotHoldSec(scene, shot),
    );
  }

  /** Read timing diagnostics without exposing timer handles or mutable clock state. */
  getPlaybackTimingState() {
    return {
      activeTimers:
        this._clock.activeTimers + (this._cameraMotion?.active ? 1 : 0),
      snapshot: this._clock.snapshot,
    };
  }

  /** Subscribe a scene-owned panel to the authoritative authored clock. */
  subscribeSceneClock(listener) {
    return this._clock.subscribe(listener);
  }

  /** Publish one authoritative scene-clock snapshot to attached panels. */
  _publishSceneClock(scene, shot, sceneElapsedSec, options) {
    return this._clock.publish(scene, shot, sceneElapsedSec, options);
  }

  /**
   * Resolves once no run is in progress and every LOAD, seek and interaction
   * tracked so far has settled, including work started while waiting. Callers
   * that put a view back after a scene (Stories' Close) wait on this rather
   * than on `running`, which a LOAD never sets.
   * @returns {Promise<void>}
   */
  async whenIdle() {
    for (;;) {
      await this._waitForRunIdle();
      const pending = [...(this._pendingWork || [])];
      if (!pending.length) {
        if (!this._running) return;
        continue;
      }
      await Promise.allSettled(pending);
    }
  }

  /** Wait for an interrupted run to release camera and layer ownership. */
  _waitForRunIdle() {
    if (!this._running) return Promise.resolve();
    return new Promise((resolve) => this._runIdleResolvers.add(resolve));
  }

  /**
   * Supersede any pending seek. Only a seek's own layer reconcile is aborted:
   * a request that is later rejected must not cancel an in-flight LOAD.
   */
  _bumpSceneSeekGeneration() {
    if (this._seekAbort) {
      this._seekAbort.abort();
      if (this._loadAbort === this._seekAbort) this._loadAbort = null;
      this._seekAbort = null;
    }
    return ++this._sceneSeekGeneration;
  }

  /**
   * Apply a new time inside the already-loaded shot without rebuilding its stack.
   * @returns {Promise<boolean|null>} Null when the shortcut does not apply and
   *   LOAD must rebuild the shot; otherwise whether the seek settled.
   */
  async _seekLoadedShot(
    scene,
    seekState,
    seekGeneration = this._sceneSeekGeneration,
    selectionGeneration = null,
  ) {
    if (this._destroyed) return null;
    const shot = seekState?.shot;
    if (
      !scene ||
      !shot ||
      shot.dataPackIds?.length ||
      shot.interactions?.length ||
      this._loadedSceneId !== scene.id
    )
      return null;
    const isPersisted =
      Array.isArray(this._project?.scenes) &&
      this._project.scenes.includes(scene);
    const hasActiveTracking = this._activeSceneId !== undefined;
    const matchesLoadedShot = hasActiveTracking
      ? this._activeSceneId === scene.id && this._activeShotId === shot.id
      : this._selectedShotId === shot.id;
    if ((!isPersisted && this._loadedScene !== scene) || !matchesLoadedShot)
      return null;
    if (this._destroyed || seekGeneration !== this._sceneSeekGeneration)
      return false;
    if (!this._claimCameraOwnership()) return false;
    if (
      selectionGeneration === null ||
      this._selectionGeneration === selectionGeneration
    ) {
      this._nextFromSelection = false;
    }
    this._cancelActiveSceneTravel();
    this._loadAbort?.abort();
    this._loadAbort = null;
    const generation = ++this._loadGeneration;
    this._clock.stopShot();
    const states = this._layerStatesForShot(scene, shot, {
      cameraSettled: seekState.cameraProgress >= 1,
      sceneSeek: seekState,
    });
    // A manual toggle, or a superseded LOAD transition whose rollback is still
    // settling, leaves declared layers off the shot's stack. Reconcile only
    // those through the cancellable admission path.
    const staleStates = Object.fromEntries(
      Object.entries(states)
        .filter(([id, state]) => {
          const wantEnabled = !!state?.enabled;
          const lifecycle = this.dataManager.getLayerLifecycleState(id);
          return (
            lifecycle &&
            (lifecycle.enabled !== wantEnabled ||
              lifecycle.lifecycleState === 'enabling' ||
              lifecycle.lifecycleState === 'disabling' ||
              lifecycle.uncertain ||
              this.dataManager.isEffectivelyEnabled(id) !== wantEnabled)
          );
        })
        .map(([id, state]) => [id, { enabled: !!state?.enabled }]),
    );
    if (Object.keys(staleStates).length) {
      const previousEnabled = new Map(
        Object.keys(staleStates).map((id) => [
          id,
          this.dataManager.isEffectivelyEnabled(id),
        ]),
      );
      const controller = new AbortController();
      this._loadAbort = controller;
      this._seekAbort = controller;
      const layerResult = await this._applyLayerStates(
        staleStates,
        this._loadToken(generation, controller.signal, seekGeneration),
        { stopOnRefusal: true },
      );
      if (this._loadAbort === controller) this._loadAbort = null;
      if (this._seekAbort === controller) this._seekAbort = null;
      const superseded = () =>
        this._destroyed ||
        this._loadAbort ||
        this._running ||
        seekGeneration !== this._sceneSeekGeneration;
      if (layerResult.cancelled || superseded()) return false;
      if (layerResult.refused.length) {
        // Only a refusal rolls back. A cancelled reconcile leaves layer state
        // to whatever superseded it, as a cancelled LOAD does.
        for (const id of [...layerResult.applied].reverse()) {
          if (superseded()) break;
          await this.dataManager.setEnabled(
            id,
            previousEnabled.get(id) ?? false,
            { origin: 'scene' },
          );
        }
        return false;
      }
    }
    if (this._destroyed || seekGeneration !== this._sceneSeekGeneration)
      return false;
    let applied = true;
    for (const [layerId, state] of Object.entries(states)) {
      if (!state?.enabled || !state.params) continue;
      if (
        this.dataManager.setLayerParams(layerId, state.params, {
          origin: 'scene',
        }) === false
      ) {
        applied = false;
      }
    }
    if (!applied) return null;
    const liveSeekScene = this._findScene(scene.id);
    const seekTargetValid = isPersisted
      ? liveSeekScene === scene && liveSeekScene.shots.includes(shot)
      : Boolean(
          liveSeekScene &&
          this._transientScenes.get(scene.id) === liveSeekScene &&
          liveSeekScene.shots.some((item) => item.id === shot.id),
        );
    if (
      this._destroyed ||
      seekGeneration !== this._sceneSeekGeneration ||
      !seekTargetValid
    )
      return false;
    this._activeSceneId = scene.id;
    this._activeShotId = shot.id;
    this._setCameraView(
      seekState.camera || resolveCameraPose(scene, shot.camera),
    );
    this._setProgress(seekState.sceneProgress);
    this._publishSceneClock(scene, shot, seekState.sceneElapsedSec, {
      running: false,
      seeking: true,
    });
    this._updateStatus(() =>
      t('Seeked: {scene} / {shot}', {
        scene: displaySceneTitle(scene),
        shot: displayShotTitle(shot.title, shot, scene),
      }),
    );
    return true;
  }

  /** Seek to an exact position. Reopening a scene can reload its authored look. */
  seekScene(sceneId, progress, { reloadShot = false } = {}) {
    if (this._destroyed) return Promise.resolve(false);
    this.stopScene(msg('Seeking scene clock'));
    const generation = this._bumpSceneSeekGeneration();
    return this._trackWork(
      this._seekScene(sceneId, progress, generation, reloadShot),
    );
  }

  async _seekScene(sceneId, progress, generation, reloadShot) {
    let scene = this._findScene(sceneId);
    if (!scene?.shots?.length) return false;
    const selectionGeneration = this._selectionGeneration;
    if (this._running) {
      await this._waitForRunIdle();
    }
    if (this._destroyed || generation !== this._sceneSeekGeneration)
      return false;
    scene = this._findScene(sceneId);
    if (!scene?.shots?.length) return false;
    const seekState = this._sceneSeekState(scene, progress);
    if (!seekState) return false;
    if (!reloadShot) {
      const seeked = await this._seekLoadedShot(
        scene,
        seekState,
        generation,
        selectionGeneration,
      );
      if (this._destroyed || generation !== this._sceneSeekGeneration)
        return false;
      if (seeked !== null) return seeked;
    }
    const result = await this._loadShot(scene.id, seekState.shot.id, {
      sceneSeek: seekState,
      selectionGeneration,
    });
    return (
      !this._destroyed &&
      generation === this._sceneSeekGeneration &&
      result?.started === true
    );
  }

  /**
   * Cancellation token for one LOAD, reading "a newer LOAD (or a scene run)
   * has since been requested". Live rather than latched, so a supersession
   * that happens mid-await is seen the moment the await resolves; the signal
   * lets the awaited work itself be cancelled instead of merely disowned.
   * @param {number} generation - The generation this LOAD reserved
   * @param {AbortSignal} [signal] - Abort signal for this LOAD's manager calls
   * @returns {{ cancelled: boolean, signal: AbortSignal|undefined }}
   */
  _loadToken(generation, signal = undefined, seekGeneration = null) {
    const director = this;
    return {
      signal,
      get cancelled() {
        return (
          director._destroyed ||
          Boolean(signal?.aborted) ||
          director._loadGeneration !== generation ||
          (seekGeneration !== null &&
            director._sceneSeekGeneration !== seekGeneration)
        );
      },
    };
  }

  /**
   * Claim camera ownership for a scene flight through the shared navigation
   * policy, releasing any tracked contact, voice orbit, or in-flight tween
   * first. Two writers on the camera is the documented jitter failure mode
   * (see src/data/trackedCamera.js and the orbit refusal in src/cameraVerbs.js),
   * and the policy is also where Cockpit gets to refuse.
   * @returns {boolean} False when the camera is unavailable (Cockpit/disposed).
   */
  _claimCameraOwnership() {
    cancelCameraArrival(this.viewer);
    // Older/headless style managers may predate the facade — proceed then.
    if (typeof this.styleManager?.runImmediateNavigation !== 'function')
      return true;
    let claimed;
    this._claimingCamera = true;
    try {
      claimed = this.styleManager.runImmediateNavigation('scene', () => true);
    } finally {
      this._claimingCamera = false;
    }
    if (claimed === false) {
      this._updateStatus(() => t('Camera unavailable — exit cockpit first'));
      return false;
    }
    return true;
  }

  /** Place the camera at an authored replay start pose without an intermediate flight. */
  _setCameraView(cameraState) {
    const camera = findCamera(this.viewer);
    if (!cameraState || !camera) return false;
    camera.cancelFlight();
    camera.setView({
      destination: {
        lon: cameraState.lon,
        lat: cameraState.lat,
        height: cameraState.alt,
      },
      orientation: {
        heading: toRadians(cameraState.heading || 0),
        pitch: toRadians(cameraState.pitch ?? -35),
        roll: toRadians(cameraState.roll || 0),
      },
    });
    return true;
  }

  /**
   * Build a flat playback queue of { scene, shot } pairs starting from the
   * given scene and wrapping around through all remaining scenes (round-robin).
   * @param {string} startSceneId - Scene to begin playback from
   * @returns {Array<{ scene: Object, shot: Object }>}
   */
  _buildPlaybackQueue(startSceneId, { single = false } = {}) {
    if (!this._project.scenes.some((scene) => scene.id === startSceneId)) {
      const transient = this._transientScenes.get(startSceneId);
      if (transient) {
        return buildPlaybackQueue(
          single ? [transient] : [transient, ...this._project.scenes],
          startSceneId,
          { single },
        );
      }
    }
    return buildPlaybackQueue(this._project.scenes, startSceneId, { single });
  }

  /**
   * Lists scenes for voice/scripting consumers.
   * @returns {Array<{id: string, title: string, shots: number}>}
   */
  listScenes() {
    return this._project.scenes.map((scene) => ({
      id: scene.id,
      title: scene.title,
      shots: scene.shots.length,
    }));
  }

  /**
   * One scene's shots in play order with their display titles and where each
   * starts on the scene clock, for callers that show or resume a scene by
   * shot (Stories).
   * @param {string} sceneId
   * @returns {Array<{id: string, title: string, startSec: number, durationSec: number}>}
   */
  listShots(sceneId) {
    const scene = this._findScene(sceneId);
    return (scene?.shots ?? []).map((shot) => {
      const timing = this._sceneTimingForShot(scene, shot);
      return {
        id: shot.id,
        title: displayShotTitle(shot.title, shot, scene),
        startSec: timing.startElapsedSec,
        durationSec: timing.durationSec,
      };
    });
  }

  /**
   * Select a scene and one of its shots in the Scenes panel, as picking them
   * there does (Stories' "Open in GEV" hands a story over for authoring).
   * @param {string} sceneId
   * @param {string|null} [shotId] Defaults to the scene's first shot.
   * @returns {boolean} False when the scene is not installed.
   */
  selectShot(sceneId, shotId = null) {
    const scene = this._project.scenes.find(({ id }) => id === sceneId);
    if (!scene) return false;
    this._selectedSceneId = scene.id;
    this._selectedShotId = scene.shots.some(({ id }) => id === shotId)
      ? shotId
      : (scene.shots[0]?.id ?? null);
    this._nextFromSelection = true;
    this._selectionGeneration++;
    this._renderSceneSelect();
    this._renderShotList();
    return true;
  }

  /**
   * Whether the project has this scene (a built-in can be deleted, or be
   * missing from an imported project).
   * @param {string} sceneId
   * @returns {boolean}
   */
  hasScene(sceneId) {
    return this._project.scenes.some(
      ({ id, shots }) => id === sceneId && shots.length > 0,
    );
  }

  /**
   * The scene and shot AUTHORING has selected, for putting back after
   * playback (Stories plays a scene by selecting it).
   * @returns {{sceneId: string|null, shotId: string|null}}
   */
  selection() {
    return {
      sceneId: this._selectedSceneId ?? null,
      shotId: this._selectedShotId ?? null,
    };
  }

  /**
   * Publish a scene to the Stories page, or take it off.
   * @param {string} sceneId
   * @param {boolean} on
   * @returns {boolean} False when the scene does not exist, has no shots and
   *   `on` is true, or the project could not be saved (the scene stays as it
   *   was and the save error is shown).
   */
  setSceneInStories(sceneId, on) {
    const scene = this._project.scenes.find(({ id }) => id === sceneId);
    if (!scene || (on && !scene.shots.length)) return false;
    const previous = scene.stories;
    if (on) scene.stories = true;
    else delete scene.stories;
    if (!this._saveProject()) {
      if (previous === undefined) delete scene.stories;
      else scene.stories = previous;
      return false;
    }
    this._publish({ type: 'stories-changed' });
    return true;
  }

  /**
   * The scenes published to Stories that have a shot, in project order.
   * `camera` is the first shot's camera as captured; `thumb` is the card
   * thumbnail's data URL ('' when none was captured) and `tags` its tags.
   * @returns {Array<{id: string, title: string, camera: object, shotCount: number, thumb: string, tags: string[]}>}
   */
  storyScenes() {
    return this._project.scenes
      .filter((scene) => scene.stories === true && scene.shots.length > 0)
      .map((scene) => ({
        id: scene.id,
        title: displaySceneTitle(scene),
        camera: deepClone(scene.shots[0].camera),
        shotCount: scene.shots.length,
        thumb: scene.storyThumb ?? '',
        tags: [...(scene.storyTags ?? [])],
      }));
  }

  /**
   * The person's own scenes that are not on the Stories page, with a shot:
   * Stories lists them as drafts, visible only here, so a scene made in
   * AUTHORING can always be opened again from Stories.
   * @returns {Array<{id: string, title: string, camera: object, shotCount: number, thumb: string, tags: string[]}>}
   */
  draftScenes() {
    return this._project.scenes
      .filter(
        (scene) =>
          scene.stories !== true &&
          scene.shots.length > 0 &&
          !BUILT_IN_SCENE_IDS.has(scene.id),
      )
      .map((scene) => ({
        id: scene.id,
        title: displaySceneTitle(scene),
        camera: deepClone(scene.shots[0].camera),
        shotCount: scene.shots.length,
        thumb: scene.storyThumb ?? '',
        tags: [...(scene.storyTags ?? [])],
      }));
  }

  /**
   * Finds a scene by id, exact title, or case-insensitive title substring.
   * @param {string} query - Scene id or (partial) title.
   * @returns {{id: string, title: string, shots: number}|null}
   */
  findSceneByQuery(query) {
    const q = String(query ?? '')
      .trim()
      .toLowerCase();
    if (!q) return null;
    const candidates = [
      ...this._project.scenes,
      ...this._transientScenes.values(),
    ];
    const scene =
      candidates.find((item) => item.id === query) ||
      candidates.find((item) => String(item.title ?? '').toLowerCase() === q) ||
      candidates.find((item) =>
        String(item.title ?? '')
          .toLowerCase()
          .includes(q),
      );
    return scene
      ? { id: scene.id, title: scene.title, shots: scene.shots.length }
      : null;
  }

  /**
   * Playback status snapshot for voice read-back.
   * @returns {{running: boolean, selectedSceneId: string|null, sceneCount: number}}
   */
  getPlaybackStatus() {
    return {
      running: this._running,
      selectedSceneId: this._selectedSceneId,
      selectedShotId: this._selectedShotId,
      activeSceneId: this._activeSceneId ?? this._selectedSceneId,
      activeShotId: this._activeSceneId
        ? this._activeShotId
        : this._selectedShotId,
      elapsedMs: this._activeRun
        ? Math.max(0, Date.now() - Date.parse(this._activeRun.startedAt))
        : null,
      estimatedDurationMs: this._activeRun
        ? Math.round(this._activeRun.estimatedDurationSec * 1000)
        : null,
      sceneCount: this._project.scenes.length,
    };
  }

  /** @returns {boolean} Whether a scene run is currently in progress */
  get running() {
    return this._running;
  }

  /** Whether an existing run, LOAD, seek or interaction still owns work. */
  get busy() {
    return this.running || Boolean(this._pendingWork?.size);
  }

  /**
   * Start a full scene run beginning at the given scene.
   *
   * Enters recording mode (hides panels, enables safe frame), then iterates
   * through the playback queue applying each shot's visual state, toggling
   * layers, flying the camera, and pausing for the hold duration. Each shot
   * transition is logged as a telemetry event. The run can be cancelled via
   * Escape or the stop button (checked between shots and during sleeps).
   *
   * @param {string} [sceneId] - Scene to start from; defaults to the current selection
   * @param {object} [options]
   * @param {boolean} [options.single=false] - Play only the named scene instead of
   *   round-robining through the whole project (voice playback uses this).
   * @param {string|null} [options.afterShotId=null] - Begin after this shot without wrapping
   * @param {number|null} [options.fromProgress=null] - Begin at this point of the
   *   start scene (0–1 of its clock), partway into a shot when it falls inside
   *   one: camera, hold and clock carry on from there, as after a seek.
   * @param {boolean} [options.preview=true] - Enter recording preview and release the scene on exit
   * @returns {Promise<{started: boolean, reason?: string, shots?: number}>}
   */
  startScene(sceneId, options) {
    if (this._destroyed)
      return Promise.resolve({ started: false, reason: 'destroyed' });
    this._bumpSceneSeekGeneration();
    return this._trackWork(this._startScene(sceneId, options));
  }

  async _startScene(
    sceneId,
    {
      single = false,
      afterShotId = null,
      fromProgress = null,
      preview = true,
    } = {},
  ) {
    if (this._running) return { started: false, reason: 'already-running' };

    const startSceneId =
      sceneId || this._selectedSceneId || this._project.scenes[0]?.id;
    let queue = this._buildPlaybackQueue(startSceneId, { single });
    if (afterShotId !== null) {
      const index = queue.findIndex(
        ({ scene, shot }) =>
          scene.id === startSceneId && shot.id === afterShotId,
      );
      if (index < 0) return { started: false, reason: 'shot-not-found' };
      queue = queue.slice(index + 1);
      if (!queue.length) return { started: false, reason: 'scene-complete' };
    } else if (fromProgress !== null) {
      const scene = this._findScene(startSceneId);
      const resume = scene ? this._sceneSeekState(scene, fromProgress) : null;
      const index = resume
        ? queue.findIndex(
            ({ scene, shot }) =>
              scene.id === startSceneId && shot.id === resume.shot.id,
          )
        : -1;
      if (index < 0) return { started: false, reason: 'shot-not-found' };
      queue = queue.slice(index);
      if (resume.shotElapsedSec > 0) queue[0] = { ...queue[0], resume };
    }
    if (!queue.length) {
      this._updateStatus(() => t('No shots to run'));
      return { started: false, reason: 'no-shots' };
    }

    // Playback owns the camera for the whole run, so claim it the way every
    // other camera consumer does. Without this the follow camera keeps writing
    // the tracked contact's frame while each shot flies, and the run ends with
    // trackedEntity still set half a world from where the camera actually is.
    if (!this._claimCameraOwnership()) {
      return { started: false, reason: 'camera-unavailable' };
    }

    // A run supersedes any LOAD still suspended on its own awaits, so that
    // load cannot land a stale shot's layers on top of the run's first shot.
    // Aborting cancels a layer transition already in flight; bumping the
    // generation disowns everything the load has not yet started.
    this._setSceneMediaPlayback();
    this._cancelActiveSceneTravel();
    this._interactions?.clear();
    this._dataPacks?.clear();
    this._loadAbort?.abort();
    this._loadAbort = null;
    this._loadGeneration++;
    this._clock.stopShot();

    this._usesAuthoredCamera = queue.some(({ shot }) => !!shot.move);

    // Every release this run reaches, however late, answers to the
    // authority it starts under (revokeSceneRelease).
    const releaseAuthority = this._releaseAuthority();
    // Transition to running state
    const firstSceneId = queue[0]?.scene?.id ?? startSceneId;
    const firstShotId = queue[0]?.shot?.id ?? null;
    this._activeSceneId = firstSceneId;
    this._activeShotId = firstShotId;
    this._nextFromSelection = false;
    this._activeRunScenes = new Map(
      queue.map(({ scene }) => [scene.id, scene]),
    );
    this._running = true;
    this._previewRun = preview;
    if (preview) this._setPlaybackActive(true);
    this._setButtons(true);
    this._setProgress(0);

    // Create a cancellation token shared across async steps. Held in a local
    // as well: _finishRun() clears this._runToken, so the loop must not read
    // cancellation off the instance after cleanup has started. Its signal is
    // what actually stops in-flight manager work when STOP arrives — the
    // boolean alone only stops the NEXT step.
    this._runAbort = new AbortController();
    this._runToken = { cancelled: false, signal: this._runAbort.signal };
    const token = this._runToken;
    if (preview) {
      this.styleManager.setRecordingMode(true, {
        hidePanels: true,
        hudMode: 'full',
        safeFrame: '16:9',
      });
    }

    // Pre-compute total duration for the progress bar
    const estimatedDurationSec = queue.reduce((sum, item) => {
      return (
        sum +
        (item.shot.durationSec || 0) +
        this._effectiveShotHoldSec(item.scene, item.shot) -
        (item.resume?.shotElapsedSec || 0)
      );
    }, 0);

    // Initialize telemetry accumulator for this run
    this._activeRun = {
      recipeId: `project-${PROJECT_VERSION}`,
      // i18n-ignore: run telemetry record, downloaded as JSON
      title: 'Editable Scene Run',
      startedAt: new Date().toISOString(),
      estimatedDurationSec,
      scenesRun: new Set(queue.map(({ scene }) => scene.id)).size,
      events: [],
    };

    this._startProgressTicker(estimatedDurationSec || 1);
    this._logEvent('scene_run_start', {
      count: queue.length,
      sceneId: firstSceneId,
      shotId: firstShotId,
    });
    this._setPlaybackKeyboardEnabled(true);

    let runResult = { started: true, shots: queue.length };
    try {
      await playSceneQueue(queue, {
        token,
        adapter: createScenePlaybackAdapter(this, DEFAULT_SHOT_DURATION_SEC, {
          releaseAuthority,
        }),
        previousScene: this._resolveLoadedScene(),
        releaseOnFinish: preview,
      });
    } catch (error) {
      this._updateStatus(() =>
        t('Error: {message}', {
          message: error.message || 'run failed',
        }),
      );
      this._logEvent('scene_run_error', {
        message: error.message || 'unknown error',
      });
      runResult = { started: false, reason: 'run-failed' };
    } finally {
      this._finishRun();
    }
    return runResult;
  }

  /**
   * Advance to the next shot in the playback queue (wrapping around) and load
   * it without starting a full run. Used for manual step-through navigation.
   */
  async runNextScene() {
    if (this._destroyed || this._running) return;

    const activeTransient =
      !this._nextFromSelection &&
      this._activeSceneId &&
      this._transientScenes.has(this._activeSceneId)
        ? this._activeSceneId
        : null;
    const startSceneId =
      activeTransient || this._selectedSceneId || this._project.scenes[0]?.id;
    const currentShotId = activeTransient
      ? this._activeShotId
      : this._selectedShotId;
    const queue = this._buildPlaybackQueue(startSceneId, {
      single: Boolean(activeTransient),
    });
    if (!queue.length) return;

    // Find the shot after the current selection, wrapping to the start
    let next = queue[0];
    if (currentShotId) {
      const idx = queue.findIndex((item) => item.shot.id === currentShotId);
      if (idx >= 0) next = queue[(idx + 1) % queue.length];
    }

    await this.loadShot(next.scene.id, next.shot.id);
  }

  /**
   * Cancel the active scene run. Sets the cancellation token, aborts the
   * run's in-flight layer transitions and camera flight, and logs a
   * stop event.
   *
   * The abort is the part that stops work already under way: a layer
   * transition awaited by _applyLayerStates cannot see a boolean, and without
   * the signal it commits after the operator has stopped — leaving the layer
   * enabled while the post-await check skips its params. The manager rolls an
   * aborted enable back through the module's own disable().
   *
   * @param {string} [reason='Stopped'] - Cancellation reason, in English: it
   *   is logged as data and translated only for the status line (callers mark
   *   theirs with msg()).
   */
  stopScene(reason = msg('Stopped')) {
    this._setSceneMediaPlayback();
    this._interactions?.clear();
    this._dataPacks?.clear();
    this._bumpSceneSeekGeneration();
    this._loadAbort?.abort();
    this._loadAbort = null;
    this._loadGeneration++;
    this._clock.stopShot();
    this._cancelActiveSceneTravel();
    // Stop runs in teardown too, after the viewer may be gone.
    findCamera(this.viewer)?.cancelFlight();
    this._clock.stop();
    if (!this._running || !this._runToken) return;
    this._runToken.cancelled = true;
    this._runAbort?.abort();
    this._updateStatus(() => t(reason));
    this._logEvent('scene_stopped', {
      reason,
      sceneId: this._activeSceneId ?? this._selectedSceneId,
      shotId: this._activeSceneId ? this._activeShotId : this._selectedShotId,
    });
  }

  /** Apply only the shot's declared packs through registered sources. */
  async _applyDataPacks(scene, shot, token) {
    try {
      return (await this._dataPacks?.apply(scene, shot, token)) ?? true;
    } catch (error) {
      if (!token?.cancelled) this._updateStatus(error.message);
      return false;
    }
  }

  /** Copied resource state for lifecycle checks and diagnostics. */
  getDataPackState() {
    return this._dataPacks?.getState() || { status: 'idle', count: 0 };
  }

  /** Activate only after LOAD/seek settles. Running timelines never branch automatically. */
  _activateInteractions(scene, shot) {
    if (!scene || this._findScene(scene.id) !== scene) return;
    try {
      this._interactions?.activate(shot, this._dataPacks.getTargets());
    } catch (error) {
      this._updateStatus(error.message);
    }
  }

  /** Execute a validated action through the existing camera and layer admission paths. */
  async _executeInteraction(action, signal) {
    if (signal.aborted || this._running || this._destroyed) return false;
    if (
      this._loadedScene &&
      this._findScene(this._loadedSceneId) !== this._loadedScene
    ) {
      return false;
    }
    const targetSceneId = this._activeSceneId ?? this._selectedSceneId;
    const targetShotId = this._activeShotId ?? this._selectedShotId;
    const { scene, shot } = this._getShot(targetSceneId, targetShotId);
    if (!scene || !shot) return false;
    if (action.type === 'focus') {
      if (!this._claimCameraOwnership()) return false;
      this._cancelActiveSceneTravel();
      this._clock.stopShot();
      return this._setCameraView(
        resolveCameraPose(scene, { anchorId: action.anchorId, pitch: -90 }),
      );
    }
    if (action.type === 'layer') {
      if (
        !this.dataManager.getAll().some((layer) => layer.id === action.layerId)
      )
        return false;
      return this.dataManager.setEnabled(action.layerId, action.enabled, {
        signal,
        origin: 'scene',
      });
    }
    if (action.type === 'shot') {
      if (this._interactionTransitions >= 64) {
        this._updateStatus(() =>
          t('Scene transition limit reached — load a shot to reset'),
        );
        return false;
      }
      this._interactionTransitions++;
      // Replacement clears this action's owner; the new LOAD owns its own cancellation.
      const target = scene.shots.find((item) => item.id === action.shotId);
      return this.seekScene(
        scene.id,
        this._sceneTimingForShot(scene, target).startProgress,
      );
    }
    return false;
  }

  /** Copied interaction state for lifecycle diagnostics. */
  getInteractionState() {
    return (
      this._interactions?.getState() || {
        active: false,
        busy: false,
        selected: null,
        count: 0,
      }
    );
  }

  /** Copied authoring and bundled-byte diagnostics for lifecycle checks. */
  getSharingState() {
    return {
      ...this._sharing?.getState(),
      assets: this._bundleAssets?.getState() || { count: 0, bytes: 0 },
    };
  }

  /**
   * Replace or clear the pluggable file-format adapter used by project export,
   * share download, and import preparation.
   * @param {object|null} [fileFormat]
   */
  setFileFormat(fileFormat = null) {
    this._fileFormat = fileFormat;
    this._controls?.setImportAccept(fileFormat?.accept);
  }

  /** Report a status line from a file-format hook while this director lives. */
  _setFormatStatus(text) {
    if (this._destroyed) return;
    this._updateStatus(typeof text === 'function' ? text : () => text);
  }

  /** Export the entire project as a timestamped JSON file download. */
  exportProject() {
    if (typeof this._fileFormat?.exportProject === 'function') {
      return this._fileFormat.exportProject({
        project: this._project,
        selectedSceneId: this._selectedSceneId,
        setStatus: (text) => this._setFormatStatus(text),
        publishExported: () => {
          if (this._destroyed) return;
          this._publish({ type: 'project-exported', project: this._project });
        },
      });
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = `scene-presets-${stamp}.json`;
    let payload;
    try {
      payload = stringifySceneDocument(this._project);
    } catch (error) {
      this._updateStatus(() =>
        t('Export failed: {error}', { error: error.message }),
      );
      return;
    }
    // Trigger a browser download via a temporary anchor element
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    this._setStatus(() => t('Project exported'));
    this._publish({ type: 'project-exported', project: this._project });
  }

  /**
   * Import a project from a user-selected JSON file, replacing the current project.
   * The file is normalized/migrated on load; invalid JSON shows an error status.
   * @param {File} file - Browser File object from an <input type="file">
   */
  async importProjectFile(
    file,
    {
      prepared,
      expectedProject,
      selection,
      signal,
      onApplied,
      displayName,
    } = {},
  ) {
    const generation = (this._importGeneration =
      (this._importGeneration || 0) + 1);
    const importActive = () =>
      !this._destroyed &&
      generation === this._importGeneration &&
      !signal?.aborted;
    const setStatus = (text) => {
      if (importActive()) this._setFormatStatus(text);
    };
    try {
      let targetFile = file;
      let effectiveSelection = selection;
      let effectiveOnApplied = onApplied;
      let effectiveDisplayName = displayName ?? file?.name ?? '';
      if (!prepared) {
        this._sharing?.close();
        const format = this._fileFormat;
        if (typeof format?.prepareImport === 'function') {
          let converted;
          try {
            converted = await format.prepareImport(file, {
              signal,
              setStatus,
            });
          } catch (error) {
            if (importActive())
              this._setFormatStatus(() =>
                t('Import failed: {error}', {
                  error: error?.message || String(error),
                }),
              );
            return false;
          }
          if (!importActive() || !converted) return false;
          targetFile = converted.file ?? file;
          effectiveSelection = selection ?? converted.selection;
          effectiveOnApplied = onApplied ?? converted.onApplied;
          effectiveDisplayName =
            displayName ?? converted.displayName ?? file?.name ?? '';
        }
      }
      const input = prepared || (await readSceneShare(targetFile, { signal }));
      if (signal?.aborted) return false;
      if (this._destroyed || generation !== this._importGeneration)
        return false;
      const project = normalizeProject(
        parseSceneDocument(stringifySceneDocument(input.project)),
      );
      if (
        expectedProject &&
        expectedProject !== JSON.stringify(this._project, null, 2)
      )
        return false;
      // Validate before touching playback, selection or the saved project.
      this.stopScene(msg('Importing project'));
      await Promise.allSettled([...(this._pendingWork || [])]);
      if (this._destroyed || generation !== this._importGeneration) return;
      if (
        signal?.aborted ||
        (expectedProject &&
          expectedProject !== JSON.stringify(this._project, null, 2))
      )
        return false;
      this._project = project;
      for (const scene of project.scenes) {
        this._transientScenes.delete(scene.id);
      }
      const retainedPaths = new Set(
        project.scenes.flatMap((scene) =>
          (scene.dataPacks || [])
            .filter((pack) => pack.source.adapter === BUNDLE_SOURCE)
            .map((pack) => pack.source.path),
        ),
      );
      this._bundleAssets?.replace(
        new Map(
          [...(input.assets || [])].filter(([path]) => retainedPaths.has(path)),
        ),
      );
      this._storageReadError = null;
      // Keep authoring on the named or current scene, else the first scene
      // that is not a built-in one, else the first scene.
      const selected =
        project.scenes.find(({ id }) => id === effectiveSelection?.sceneId) ||
        project.scenes.find(({ id }) => id === this._selectedSceneId) ||
        project.scenes.find(({ id }) => !BUILT_IN_SCENE_IDS.has(id)) ||
        project.scenes[0] ||
        null;
      this._selectedSceneId = selected?.id ?? null;
      this._selectedShotId =
        selected?.shots.find(({ id }) => id === effectiveSelection?.shotId)
          ?.id ||
        selected?.shots[0]?.id ||
        null;
      this._setLoadedScene(null);
      if (
        !this._running &&
        (!this._activeSceneId ||
          !this._transientScenes.has(this._activeSceneId))
      ) {
        this._activeSceneId = null;
        this._activeShotId = null;
      }
      const saved = this._saveProject();
      this._publish({ type: 'project-imported', project });
      this._publish({ type: 'stories-changed' });
      let handledStatus = false;
      if (typeof effectiveOnApplied === 'function') {
        try {
          handledStatus =
            effectiveOnApplied({
              saved,
              fileName: effectiveDisplayName,
              setStatus,
            }) === true;
        } catch (error) {
          console.error('[Scenes] fileFormat.onApplied failed:', error);
        }
      }
      if (saved && !handledStatus)
        this._updateStatus(() =>
          t('Imported {file}', { file: effectiveDisplayName }),
        );
      return true;
    } catch (error) {
      if (
        signal?.aborted ||
        this._destroyed ||
        generation !== this._importGeneration
      )
        return false;
      this._updateStatus(() =>
        error instanceof SceneDocumentError
          ? t('Import failed: {error}', { error: error.message })
          : t('Import failed (could not read JSON file)'),
      );
    }
  }

  /** Download the telemetry metadata from the most recent completed run as JSON. */
  downloadLastRunMetadata() {
    if (!this._lastRunJson) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = `scene-run-${stamp}.json`;
    const blob = new Blob([this._lastRunJson], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  /**
   * Reconcile data layer states to match the shot's target configuration.
   * Only layers the shot declares are touched — see src/scenes/scenePolicy.js
   * for why undeclared layers are left alone.
   *
   * A refused layer is reported. setEnabled() answers false when a guard
   * vetoes the transition; swallowing that answer is how playback came to
   * claim success over a scene it never assembled.
   *
   * The token's signal is handed to every transition, so a stop or a newer
   * request cancels the layer that is CURRENTLY moving rather than only the
   * ones not started yet. Checking the boolean after the await is a backstop:
   * by then an un-aborted transition has already committed, and the pass would
   * return without its params — the layer left on with stale ones.
   *
   * Cancellation is read BEFORE the refusal branch on purpose: an aborted
   * transition also answers false, and reporting the operator's own stop as a
   * refused layer would be a lie.
   *
   * @param {Object.<string, { enabled: boolean, params?: Object }>} targetStates
   * @param {{ cancelled: boolean, signal?: AbortSignal }|null} [token]
   *   Cancellation token — a stop or a newer request ends the pass and aborts
   *   the transition in flight.
   * @returns {Promise<{ applied: string[], refused: string[], cancelled: boolean }>}
   */
  async _applyLayerStates(
    targetStates,
    token = null,
    { stopOnRefusal = false } = {},
  ) {
    const applied = [];
    const refused = [];
    const abort = () => ({ applied, refused, cancelled: true });
    if (token?.cancelled) return abort();

    const signal = token?.signal;
    const registered = new Set(
      this.dataManager.getAll().map((layer) => layer.id),
    );
    for (const { id, enabled, params } of sceneLayerPlan(
      targetStates,
      registered,
    )) {
      let settled;
      if (params && typeof this.dataManager.restoreLayerState === 'function') {
        const outcome = await this.dataManager.restoreLayerState(
          id,
          { enabled, params },
          { ...(signal ? { signal } : {}), origin: 'scene' },
        );
        settled = outcome?.succeeded === true;
      } else {
        settled = await this.dataManager.setEnabled(id, enabled, {
          ...(signal ? { signal } : {}),
          origin: 'scene',
        });
      }
      if (token?.cancelled) return abort();
      if (settled === false) {
        refused.push(id);
        console.warn(
          `[Scenes] Layer refused: ${id} → ${enabled ? 'on' : 'off'}`,
        );
        if (stopOnRefusal) break;
        continue;
      }
      if (params && typeof this.dataManager.restoreLayerState !== 'function') {
        this.dataManager.setLayerParams(id, params, { origin: 'scene' });
      }
      applied.push(id);
    }

    if (refused.length) {
      this._updateStatus(() =>
        t('Layers refused: {layers}', { layers: refused.join(', ') }),
      );
      this._logEvent('shot_layers_refused', { layerIds: [...refused] });
    }
    return { applied, refused, cancelled: false };
  }

  /**
   * Release only the layers a scene explicitly owns beyond its final shot.
   * Normal recipes remain sparse and leave undeclared operator layers alone.
   * Event lenses opt into this hook so their panels, imagery, and map-stack
   * ownership cannot leak into the next recipe or survive a stopped run.
   *
   * @param {Object|null} scene - Scene carrying optional releaseLayerIds
   * @param {{ cancelled?: boolean, signal?: AbortSignal }} [token] - Optional LOAD/run token
   * @returns {Promise<boolean>} True only when every owned layer is released
   */
  async _releaseSceneLayers(
    scene,
    token = null,
    authority = this._releaseAuthority(),
  ) {
    this._interactions?.clear();
    this._dataPacks?.clear();
    const layerIds = Array.isArray(scene?.releaseLayerIds)
      ? scene.releaseLayerIds
      : [];
    // revokeSceneRelease() ends this release's authority over layers.
    const revoked = authority;
    const signal = token?.signal
      ? AbortSignal.any([token.signal, revoked])
      : revoked;
    let released = true;
    for (const layerId of layerIds) {
      if (token?.cancelled || revoked.aborted) return false;
      try {
        const settled = await this.dataManager.setEnabled(layerId, false, {
          origin: 'scene',
          signal,
        });
        if (settled === false) {
          released = false;
          console.warn(
            `[Scenes] Scene-owned layer refused release: ${layerId}`,
          );
          this._logEvent('scene_layer_release_refused', {
            sceneId: scene.id,
            layerId,
          });
        }
      } catch (error) {
        released = false;
        console.warn(
          `[Scenes] Scene-owned layer release failed: ${layerId}`,
          error,
        );
        this._logEvent('scene_layer_release_error', {
          sceneId: scene.id,
          layerId,
          message: error?.message || 'unknown error',
        });
      }
    }
    return released && !token?.cancelled && !revoked.aborted;
  }

  /**
   * Stop every scene layer release still in flight from turning any further
   * layer off: the one under way is aborted and the rest are skipped. For a
   * caller that stopped waiting on a teardown (whenIdle) and is about to put
   * layers back itself; a release started afterwards is unaffected.
   */
  revokeSceneRelease() {
    this._releaseAbort?.abort();
    this._releaseAbort = null;
  }

  /**
   * The current authority to turn scene layers off, as an abort signal. A run
   * or LOAD takes it when it starts, so a revocation also covers the cleanup
   * it reaches later (a release at a scene change or at the run's end).
   * @returns {AbortSignal}
   */
  _releaseAuthority() {
    this._releaseAbort ??= new AbortController();
    return this._releaseAbort.signal;
  }

  /**
   * Use the authored sampler only for explicit moves; ordinary shots keep their
   * existing flights. A resumed shot (`fromProgress` > 0) continues along the
   * path a seek samples, so it goes on from exactly where the seek framed it.
   */
  async _flyShotCamera(scene, shot, durationSec, token, fromProgress = 0) {
    const move = resolveCameraMove(scene, shot);
    if (fromProgress > 0)
      return this._resumeShotCamera(
        scene,
        shot,
        move,
        durationSec,
        token,
        fromProgress,
      );
    if (!move)
      return this._flyCamera(
        resolveCameraPose(scene, shot.camera),
        durationSec,
        token,
      );
    const completed = await this._cameraMotion.play(
      { ...move, durationSec },
      token,
    );
    if (!completed && !token.cancelled && !this._destroyed)
      this.stopScene(msg('Camera move interrupted'));
  }

  /** Play the rest of a shot's flight from `fromProgress` of the way along. */
  async _resumeShotCamera(scene, shot, move, durationSec, token, fromProgress) {
    const index = scene.shots.indexOf(shot);
    const from = resolveCameraPose(
      scene,
      scene.shots[index - 1]?.camera || shot.camera,
    );
    const to = resolveCameraPose(scene, shot.camera);
    // A resumed ordinary flight is driven frame by frame like an authored
    // move, so a camera gesture during it stops the run the same way.
    const authored = this._usesAuthoredCamera;
    this._usesAuthoredCamera = true;
    let completed;
    try {
      completed = await this._cameraMotion.play(
        { ...move, durationSec },
        token,
        {
          fromProgress,
          ...(move ? {} : { sample: (_, p) => cameraAtProgress(from, to, p) }),
        },
      );
    } finally {
      if (!token.cancelled) this._usesAuthoredCamera = authored;
    }
    if (!completed && !token.cancelled && !this._destroyed)
      this.stopScene(msg('Camera move interrupted'));
  }

  /**
   * Fly the camera to the given position over the specified duration
   * using cubic ease-in-out. Resolves when the flight completes, is cancelled,
   * or a safety timeout fires (duration + 0.6s).
   * @param {Object} cameraState - Target { lat, lon, alt, heading, pitch, roll }
   * @param {number} durationSec - Flight duration in seconds
   * @param {{ cancelled: boolean }} token - Cancellation token checked before starting
   */
  async _flyCamera(cameraState, durationSec, token) {
    if (!cameraState || token.cancelled) return;

    const duration = Math.max(
      0.2,
      Number(durationSec) || DEFAULT_SHOT_DURATION_SEC,
    );
    const destination = {
      lon: cameraState.lon,
      lat: cameraState.lat,
      height: cameraState.alt,
    };

    await new Promise((resolve) => {
      // Guard against double-resolve from both callback and timeout
      let done = false;
      let timer;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };

      cameraOf(this.viewer).flyTo(destination, {
        orientation: {
          heading: toRadians(cameraState.heading || 0),
          pitch: toRadians(cameraState.pitch ?? -35),
          roll: toRadians(cameraState.roll || 0),
        },
        durationS: duration,
        easing: 'cubicInOut',
        onComplete: finish,
        onCancel: finish,
      });

      // Safety timeout in case the flight's callbacks fail to fire
      if (!done) timer = setTimeout(finish, (duration + 0.6) * 1000);
    });
  }

  /** Let an opt-in media owner finish playback and its fade before the next flight. */
  async _holdShot(scene, shot, token, resume = null) {
    const readers = Object.entries(
      this._layerStatesForShot(scene, shot),
    ).flatMap(([id, state]) => {
      const module = this.dataManager?.layers?.get(id)?.module;
      if (!state.enabled || typeof module?.getSceneShotMediaHold !== 'function')
        return [];
      const read = () => module.getSceneShotMediaHold(state.params?.beatId);
      const initial = read();
      return initial
        ? [
            {
              read,
              maxWaitMs: Math.min(
                20000,
                Math.max(0, Number(initial.maxWaitMs) || 0),
              ),
            },
          ]
        : [];
    });
    // Resumed inside the hold, its layers play on from that moment. A clip
    // they started again plays the hold out as from its start (its media
    // gate, or the shot's whole hold for a clip without one); otherwise only
    // the rest of the hold is left to wait.
    const restartedClip =
      resume?.holdElapsedSec > 0 &&
      Object.entries(this._layerStatesForShot(scene, shot)).some(
        ([id, state]) =>
          state.enabled &&
          this.dataManager?.layers
            ?.get(id)
            ?.module?.sceneShotRestartsMedia?.(state.params?.beatId) === true,
      );
    if (resume?.holdElapsedSec > 0 && !restartedClip) {
      await this._sleep(
        Math.max(0, resume.holdDurationSec - resume.holdElapsedSec) * 1000,
        token,
      );
      return;
    }
    if (!readers.length) {
      await this._sleep(this._effectiveShotHoldSec(scene, shot) * 1000, token);
      return;
    }
    const began = Date.now();
    while (!token.cancelled && !token.signal?.aborted) {
      const pending = readers.filter(({ read }) => read()?.pending === true);
      if (!pending.length) return;
      if (pending.some(({ maxWaitMs }) => Date.now() - began >= maxWaitMs)) {
        this.stopScene(msg('Scene media timed out'));
        throw new Error(
          'Scene media did not finish within its bounded playback window',
        );
      }
      await this._sleep(70, token);
    }
  }

  /** Wait through the playback clock so Stop also releases pending holds. */
  async _sleep(ms, token) {
    return this._clock.wait(ms, token);
  }

  /**
   * Start an interval that updates the progress bar based on wall-clock
   * elapsed time relative to the estimated total run duration.
   * @param {number} totalSec - Estimated total duration in seconds
   */
  _startProgressTicker(totalSec) {
    return this._clock.startRunProgress(totalSec);
  }

  /** Track one LOAD/replay flight and hold without pretending a full run is active. */
  _startShotProgress(token, seconds, from, to, sceneClock = null) {
    return this._clock.startShotProgress(token, seconds, from, to, sceneClock);
  }

  /** Drive the public authored clock through one running shot. */
  _startSceneClockTicker(scene, shot, token, offsetSec = 0) {
    return this._clock.startScene(scene, shot, token, offsetSec);
  }

  /**
   * Clean up after a scene run (whether completed, errored, or cancelled).
   * Stops the progress ticker, exits recording mode only when owned, finalizes telemetry,
   * and resets UI buttons to the idle state.
   */
  _finishRun() {
    this._setSceneMediaPlayback();
    this._clock.finish();
    this._setPlaybackKeyboardEnabled(false);
    // Covers the error path too: a run that threw mid-shot must not leave a
    // layer transition running against a director that has stopped watching.
    this._runAbort?.abort();
    this._runAbort = null;
    this._cancelActiveSceneTravel();

    if (this._previewRun) {
      this.styleManager.setRecordingMode(false);
      this._setPlaybackActive(false);
    }
    this._previewRun = false;
    this._updateRuntime('');
    this._running = false;

    // Finalize telemetry and archive it for download
    if (this._activeRun) {
      this._activeRun.endedAt = new Date().toISOString();
      this._activeRun.wasCancelled = this._runToken?.cancelled || false;
      this._lastRun = this._activeRun;
      this._lastRunJson = JSON.stringify(this._activeRun, null, 2);
      this._activeRun = null;
    }

    const runScenes = this._activeRunScenes;
    this._activeRunScenes = new Map();
    this._runToken = null;
    const prevActiveSceneId = this._activeSceneId;
    const nextActiveScene = this._loadedSceneId
      ? this._findScene(this._loadedSceneId)
      : null;
    this._activeSceneId = nextActiveScene ? nextActiveScene.id : null;
    if (
      !nextActiveScene ||
      nextActiveScene.id !== prevActiveSceneId ||
      !nextActiveScene.shots?.some((item) => item.id === this._activeShotId)
    ) {
      this._activeShotId = null;
    }
    this._setButtons(false);
    const clockSnapshot = this._clock.snapshot;
    if (clockSnapshot) {
      const scene =
        runScenes.get(clockSnapshot.sceneId) ||
        this._findScene(clockSnapshot.sceneId);
      const shot = scene?.shots?.find(({ id }) => id === clockSnapshot.shotId);
      if (scene && shot) {
        this._publishSceneClock(scene, shot, clockSnapshot.sceneElapsedSec, {
          running: false,
          seeking: clockSnapshot.seeking,
        });
      }
    }
    for (const resolve of this._runIdleResolvers) resolve();
    this._runIdleResolvers.clear();
  }

  /**
   * Toggle disabled state on all scene panel buttons based on run state.
   * Editing controls are disabled during a run; stop is disabled when idle.
   * @param {boolean} isRunning
   */
  _setButtons(isRunning) {
    this._publish({ type: 'buttons-changed', running: isRunning });
  }

  _setPlaybackActive(active) {
    this._presentation.playbackActive = active;
    this._publish({ type: 'playback-presentation' });
  }

  _setPlaybackKeyboardEnabled(enabled) {
    this._presentation.keyboardEnabled = enabled;
    this._publish({ type: 'playback-keyboard' });
  }

  /**
   * Update the progress bar fill width and label.
   * @param {number} progress - Value in [0, 1]
   */
  _setProgress(progress) {
    this._presentation.progress = progress;
    this._publish({ type: 'progress-changed' });
  }

  /**
   * Set the status line text in the scene panel.
   * @param {string} text
   */
  _updateStatus(text) {
    this._setStatus(text);
    this._publish({ type: 'status-changed' });
  }

  /**
   * Set the status line without publishing. A function is called again when
   * the locale changes, so its text follows the language.
   * @param {string|(() => string)} text
   */
  _setStatus(text) {
    this._statusText = text;
    this._presentation.status = typeof text === 'function' ? text() : text;
  }

  /**
   * Set the runtime label (scene/shot name) and toggle its active class.
   * @param {string} text - Empty string hides the label
   */
  _updateRuntime(text) {
    this._presentation.runtime = text;
    this._publish({ type: 'runtime-changed' });
  }

  /**
   * Append a timestamped telemetry event to the active run log.
   * @param {string} type - Event type identifier (e.g. 'shot_start', 'scene_stopped')
   * @param {Object|null} payload - Arbitrary event data
   */
  _logEvent(type, payload) {
    if (!this._activeRun) return;
    this._publish({ type: 'run-event', event: type, detail: payload || null });
    this._activeRun.events.push({
      t: new Date().toISOString(),
      type,
      payload: payload || null,
    });
  }
}

export { createScenePackRegistry } from './packs/registry.js';
