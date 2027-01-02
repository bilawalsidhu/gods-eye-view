/** Session-local file controls, serial loading and application-owned navigation. */
import {
  GeoImportError,
  MAX_IMPORTED_FILES,
  bundleShapefileFiles,
  loadGeoFile,
  shapefilePartsFile,
  importDisplayName,
} from '../data/geoFileImport.js';
import {
  importedDrawingPoints,
  removeImportedDrawing,
  showImportedDrawing,
} from '../data/geoImportPins.js';
import { checkPictureFile, isPictureFile } from '../data/geoImportPictures.js';
import { fieldCount, fileLines } from '../data/geoImportShared.js';
import { markRaw } from 'vue';
import { formatNumber, t, tn, translateKnown } from '../i18n/index.js';
import { flyToFootprint } from './flyToDataSource.js';
import { createAreaHighlight } from './areaHighlight.js';
import {
  canvasOf,
  findCamera,
  findFrame,
  findGlobe,
} from '../render/rendererOf.js';

/** Every position of a GeoJSON geometry, `[lon, lat, 0]`. */
function geometryPoints(geometry) {
  const out = [];
  const walk = (c) => {
    if (typeof c?.[0] === 'number') out.push([c[0], c[1], 0]);
    else if (Array.isArray(c)) for (const kid of c) walk(kid);
  };
  if (geometry?.type === 'GeometryCollection')
    for (const part of geometry.geometries) walk(part.coordinates);
  else walk(geometry?.coordinates);
  return out;
}

/** Fly to the whole footprint of one imported file's drawing. */
const flyToDrawing = (viewer, drawing, options) =>
  flyToFootprint(viewer, importedDrawingPoints(drawing), options);

// TOOLS, the panel the Import control and its over-limit card are in.
const TOOLS_PANEL_ID = 'utilities-panel';
// `askFit`'s answer when the card cannot show.
const UNSHOWN = Symbol('unshown');

// One color per file, in import order, from the whiteboard palette.
const COLORS = ['#39d0ff', '#ffb547', '#5dff9f', '#ff6b6b', '#8be9ff'];

/** An import error's values, with its counts and limits in local numerals. */
function localizedValues(values) {
  return Object.fromEntries(
    Object.entries(values || {}).map(([name, value]) => [
      name,
      typeof value === 'number' ? formatNumber(value) : value,
    ]),
  );
}

/**
 * Run the Import control.
 * @param {{viewer: object, load?: Function, document?: Document,
 *   publish?: Function, connect?: Function}} deps
 *   `load(file, {viewer, color})` defaults to `loadGeoFile`; tests pass a double.
 *   `publish({files, rows, hint})` hands the files with their features, the
 *   file list and hint to the views that render them.
 *   `connect(actions)` answers the view's pick and row buttons
 *   and returns their disconnect. `pictures` is an application's way to take
 *   pictures without a place (src/app/tools.js `importPictures`), and
 *   `openPicture(id)` shows the page of one just added.
 * @returns {{destroy: Function, importFiles: Function, list: Function,
 *   setVisible: Function, flyTo: Function, remove: Function, drawn: Function,
 *   features: Function, featureAtHit: Function, flyToFeature: Function,
 *   diagnostics: Function}|null}
 */
export function initGeoFileImport({
  viewer,
  load = loadGeoFile,
  document: doc = globalThis.document,
  flyToSource = flyToDrawing,
  navigation = null,
  ground = null,
  subscribeMapSource = null,
  publish = () => {},
  connect = () => () => {},
  highlight: givenHighlight = null,
  pictures = null,
  openPicture = () => {},
}) {
  // A page without the Import control (the Tools panel omitted, in
  // LayerPanelsView) has no file import.
  if (!viewer || !doc?.getElementById('geo-import-button')) return null;

  const imports = [];
  const listeners = [];
  let queue = Promise.resolve();
  let seq = 0;
  let colorAt = 0;
  let destroyed = false;
  let dragDepth = 0;
  let cameraIntent = 0;
  let hint = '';
  // A file over the limits waiting for the person's choice (`askFit`).
  let asking = null;
  const lifetime = new AbortController();
  let removeMapSource;

  const listen = (target, type, listener, options) => {
    if (!target?.addEventListener) return;
    target.addEventListener(type, listener, options);
    listeners.push([target, type, listener, options]);
  };
  const setHint = (text) => {
    hint = text || '';
    present();
  };
  const render = () => findFrame(viewer)?.requestRender('geo-import');
  let groundTimer,
    groundQueued = false,
    groundAgain = false;
  // The queued refresh, started once: in its turn of the queue, or as soon
  // as a file ahead of it waits for the person's choice (`askFit`).
  let groundWaiting = false,
    groundRun = null;
  const groundRemovers = [];
  const scheduleGround = () => {
    if (destroyed || !imports.length) return;
    if (groundQueued) {
      groundAgain = true;
      return;
    }
    clearTimeout(groundTimer);
    groundTimer = setTimeout(() => {
      groundQueued = true;
      groundWaiting = true;
      queue = queue.catch(() => {}).then(startGround);
      // Nothing is read while a file waits for its choice: refresh now.
      if (asking) startGround();
    }, 200);
  };
  const startGround = () => {
    if (!groundWaiting) return groundRun;
    groundWaiting = false;
    groundRun = refreshGround().finally(() => (groundRun = null));
    return groundRun;
  };
  async function refreshGround() {
    try {
      for (const item of imports) {
        if (destroyed) return;
        if (item.visible) await item.refreshGround?.(lifetime.signal);
      }
      render();
    } catch {
      if (!destroyed)
        setHint(
          t(
            'Ground heights could not be refreshed. Try the file again when the map has loaded.',
          ),
        );
    } finally {
      groundQueued = false;
      if (groundAgain) {
        groundAgain = false;
        scheduleGround();
      }
    }
  }
  removeMapSource = subscribeMapSource?.(scheduleGround);
  const camera = findCamera(viewer);
  if (camera) groundRemovers.push(camera.on('moveEnd', scheduleGround));
  // Terrain tiles finishing loading: the queue running dry, once each time.
  let terrainPending = null;
  const globe = findGlobe(viewer);
  if (globe)
    groundRemovers.push(
      globe.on('progress', (progress) => {
        const pending = progress.terrainPending;
        if (pending === terrainPending) return;
        terrainPending = pending;
        if (!pending) scheduleGround();
      }),
    );

  /**
   * One file's features as areas: `import:<file>:<index>` ids, the file they
   * came from, their name as their only property, and their own fields from
   * the file (`[name, value]` pairs, or null) with how many it has, kept or
   * not (`fieldCount`). Kept per drawing.
   */
  function featuresOf(item) {
    if (!item?.drawing?.features) return [];
    if (item.features) return item.features;
    item.features = Object.freeze(
      item.drawing.features().map((feature) =>
        Object.freeze({
          id: `import:${item.id}:${feature.index}`,
          index: feature.index,
          kind: feature.kind,
          geometry: feature.geometry,
          source: { importId: item.id, name: item.name },
          properties: feature.name ? { name: feature.name } : {},
          fields: item.fields?.[feature.index] ?? null,
          fieldCount: fieldCount(item.fields?.[feature.index]),
        }),
      ),
    );
    return item.features;
  }

  /**
   * A picture an application placed, as a drawing: it draws and frames it
   * itself. `changed` publishes its row again.
   */
  async function loadPicture(file, { state, visible }) {
    await checkPictureFile(file, lifetime.signal);
    let item = null;
    const picture = await pictures.open({
      file,
      state,
      visible,
      signal: lifetime.signal,
      changed: () => {
        if (destroyed || !item || !imports.includes(item)) return;
        present();
        render();
      },
    });
    return {
      name: importDisplayName(file.name),
      format: 'picture',
      entityCount: 0,
      drawing: picture.drawing,
      picture,
      revoke: () => picture.drawing.destroy(),
      added: (made) => (item = made),
    };
  }
  // A kept picture comes back even while new ones are not taken.
  const readsAsPicture = (file, saved) =>
    Boolean(pictures) &&
    isPictureFile(file) &&
    (Boolean(saved) || pictures.offered());

  /** Publish the file list and hint; the view renders them. */
  function present() {
    return publish({
      ...(pictures ? { takesPictures: pictures.offered() } : {}),
      // A file over the limits: its counts and the fits it offers, until the
      // person picks one (`fitGeoImport`).
      overLimit: asking?.overLimit ?? null,
      // The files with their features, for the Areas tab. The feature lists
      // stay raw: a file may hold twenty thousand.
      files: imports.map((item) => {
        const list = featuresOf(item);
        return {
          id: item.id,
          name: item.name,
          color: item.color,
          visible: Boolean(item.visible),
          convertedFrom: item.convertedFrom,
          count: list.length,
          features: markRaw([...list]),
          // The fields shown under each of its areas' names.
          lines: [...item.lines],
          ...(item.fit ? { fit: item.fit } : {}),
          ...(item.simplified ? { simplified: item.simplified } : {}),
          ...(item.picture
            ? {
                picture: markRaw(item.picture),
                row: item.picture.row(),
                state: item.picture.state(),
              }
            : {}),
        };
      }),
      rows: imports.map((item) => ({
        id: item.id,
        name: item.name,
        // KML and KMZ draw with their own styles; their swatch says so
        // instead of claiming a color the globe does not show.
        ownStyles: item.ownStyles,
        color: item.color,
        title: `${item.name} — ${item.format.toUpperCase()}, ${tn(
          item.entityCount,
          '{count} map object',
          '{count} map objects',
          { count: formatNumber(item.entityCount) },
        )}${item.ownStyles ? t(', drawn with its own styles') : ''}`,
        actions: [
          {
            icon: item.visible ? 'visibility' : 'visibility_off',
            label: item.visible
              ? t('Hide {name}', { name: item.name })
              : t('Show {name}', { name: item.name }),
            action: 'toggle',
            pressed: Boolean(item.visible),
          },
          {
            icon: 'my_location',
            label: t('Fly to {name}', { name: item.name }),
            action: 'fly',
          },
          {
            icon: 'close',
            label: t('Remove {name}', { name: item.name }),
            action: 'remove',
          },
        ],
      })),
      hint,
    });
  }

  const find = (id) => imports.find((item) => item.id === id) || null;

  /** Show or hide one imported file. */
  function setVisible(id, visible) {
    const item = find(id);
    if (!item) return false;
    item.visible = Boolean(visible);
    showImportedDrawing(item.drawing, item.visible);
    if (highlighted === id) showHighlight(item);
    if (item.visible) scheduleGround();
    present();
    render();
    return true;
  }

  /** Choose the fields shown under the names of one file's areas. */
  function setLines(id, names) {
    const item = find(id);
    if (!item) return false;
    item.lines = fileLines(names);
    present();
    return true;
  }

  // Not viewer.flyTo: it frames ground-clamped points underground until the
  // destination's terrain has loaded (see ./flyToDataSource.js).
  const fly = (item) => {
    if (!item.visible) setVisible(item.id, true);
    flyToSource(viewer, item.drawing, { ground });
    return true;
  };

  /**
   * Fly the camera to one imported file: an immediate navigation, so Cockpit
   * can refuse it and the current follow/track owner is released first.
   */
  function flyTo(id) {
    const item = find(id);
    if (!item) return false;
    if (typeof navigation?.runImmediateNavigation === 'function')
      return (
        navigation.runImmediateNavigation('file', () => fly(item)) !== false
      );
    return fly(item);
  }

  /** Stamp a deferred fly for an import batch; false when refused. */
  const beginAutoFly = () =>
    typeof navigation?.beginDeferredLocationNavigation === 'function'
      ? navigation.beginDeferredLocationNavigation()
      : null;
  /** Re-assert the stamp right before flying; false when superseded. */
  const autoFlyStillOwns = (generation) => {
    if (generation === false) return false;
    if (generation === null) return true;
    return typeof navigation?.reassertDeferredLocationNavigation === 'function'
      ? navigation.reassertDeferredLocationNavigation(generation) === true
      : true;
  };

  /**
   * Move the id counter past ids a host kept, so a new file never takes one.
   * Reads `import-<n>` and the file part of `import:<file>:<index>`.
   */
  function reserveIds(ids) {
    for (const id of Array.isArray(ids) ? ids : []) {
      const match = /^import(?::import)?-(\d+)(?::\d+)?$/.exec(String(id));
      if (match) seq = Math.max(seq, Number(match[1]));
    }
  }

  /** Remove one imported file from the globe and the list. */
  function remove(id) {
    const at = imports.findIndex((item) => item.id === id);
    if (at < 0) return false;
    const [item] = imports.splice(at, 1);
    removeImportedDrawing(item.drawing);
    item.revoke?.();
    if (highlighted === id) highlightFeature(null);
    present();
    render();
    return true;
  }

  /**
   * Import files, one after another. Returns one outcome per file, counting
   * a Shapefile's parts chosen together as one.
   * @param {Iterable<File>} files
   * @param {{restore?: Array<{id: string, color: string, visible: boolean,
   *   lines?: string[], fit?: object, state?: object}>}} [options] `restore[i]` gives
   *   `files[i]` back the id, color, shown state, chosen lines, fit to the
   *   limits and (a picture's) `state` it had before a reload, without flying the camera or asking
   *   again. An id already in use is ignored and the file takes a fresh one.
   * @returns {Promise<Array<{name: string, ok: boolean, id?: string,
   *   removed?: number, error?: string, cancelled?: boolean}>>} `cancelled`:
   *   a file over the limits the person chose not to load.
   */
  function importFiles(files, { restore } = {}) {
    // A Shapefile's .shp, .dbf and .prj chosen together import as one file.
    const list = bundleShapefileFiles([...(files || [])]);
    if (destroyed || !list.length) return Promise.resolve([]);
    // These wait behind a file's over-limit card: show it again (the person
    // may have closed TOOLS), or refuse that file when it cannot show.
    if (asking && !revealChoice()) answer(UNSHOWN);
    // Capture the user's intent when the files are chosen, including time
    // spent waiting for an earlier batch. Later navigation must still win.
    const generation = beginAutoFly();
    const intent = ++cameraIntent;
    const run = queue.then(() =>
      importBatch(list, generation, intent, restore),
    );
    queue = run.catch(() => {});
    return run;
  }

  async function importBatch(list, generation, intent, restore) {
    const outcomes = [];
    if (destroyed || !list.length) return outcomes;
    for (let [position, file] of list.entries()) {
      if (destroyed) break;
      const saved = Array.isArray(restore) ? restore[position] : null;
      const fileName = String(file?.name || 'file');
      if (imports.length >= MAX_IMPORTED_FILES) {
        outcomes.push({
          name: fileName,
          ok: false,
          error: t('At most {count} files at once — remove one first.', {
            count: formatNumber(MAX_IMPORTED_FILES),
          }),
        });
        continue;
      }
      setHint(t('Reading {name}…', { name: fileName }));
      const color =
        typeof saved?.color === 'string'
          ? saved.color
          : COLORS[colorAt % COLORS.length];
      let loaded;
      let fit = saved?.fit ?? null;
      try {
        // Parts picked together become one zipped file: what is kept for a
        // reload is then that file's bytes, like any other import's.
        if (file?.shapefileParts) file = await shapefilePartsFile(file);
        for (;;) {
          try {
            loaded = readsAsPicture(file, saved)
              ? await loadPicture(file, {
                  state: saved?.state ?? null,
                  visible: saved ? saved.visible !== false : true,
                })
              : await load(file, {
                  viewer,
                  color,
                  signal: lifetime.signal,
                  ...(fit ? { fit } : {}),
                });
            break;
          } catch (error) {
            // Over the limits: the person picks a fit, and it is read again.
            if (fit || destroyed || !error?.overLimit) throw error;
            fit = await askFit(error.overLimit);
            // A ground refresh begun while it asked ends before any read.
            await groundRun;
            // A card that cannot show refuses the file with the reason.
            if (fit === UNSHOWN) throw error;
            if (!fit) break;
            setHint(t('Reading {name}…', { name: fileName }));
          }
        }
      } catch (error) {
        outcomes.push({
          name: fileName,
          ok: false,
          error:
            error instanceof GeoImportError || error?.name === 'GeoImportError'
              ? typeof error.template === 'function'
                ? error.template(localizedValues(error.values))
                : t(
                    error.template || error.message,
                    localizedValues(error.values),
                  )
              : t('That file could not be read.'),
        });
        continue;
      }
      if (!loaded) {
        if (destroyed) break;
        outcomes.push({ name: fileName, ok: false, cancelled: true });
        continue;
      }
      if (destroyed) {
        loaded.revoke?.();
        break;
      }
      try {
        loaded.mount?.();
      } catch {
        // Something in it the renderer would not draw: refused whole.
        loaded.revoke?.();
        outcomes.push({
          name: fileName,
          ok: false,
          error: t('That file could not be read.'),
        });
        continue;
      }
      // A restored file keeps its saved id unless another file holds it; the
      // counter moves past it so a later import never reuses it.
      const keepId = saved && typeof saved.id === 'string' && !find(saved.id);
      if (!saved) colorAt += 1;
      // A restored palette colour moves the palette past it, so the next
      // import takes the colour it would have had without the reload.
      else if (COLORS.includes(color))
        colorAt = Math.max(colorAt, COLORS.indexOf(color) + 1);
      if (keepId) reserveIds([saved.id]);
      else {
        do seq += 1;
        while (find(`import-${seq}`));
      }
      const item = {
        id: keepId ? saved.id : `import-${seq}`,
        source: file,
        name: loaded.name || fileName,
        format: loaded.format,
        convertedFrom: loaded.convertedFrom || null,
        ownStyles: loaded.format === 'kml' || loaded.format === 'kmz',
        entityCount: loaded.entityCount,
        fields: Array.isArray(loaded.fields) ? loaded.fields : null,
        lines: fileLines(saved?.lines),
        removed: loaded.removed || 0,
        color,
        visible: saved ? saved.visible !== false : true,
        drawing: loaded.drawing,
        revoke: loaded.revoke,
        refreshGround: loaded.refreshGround,
        fit: loaded.fit ?? null,
        simplified: loaded.simplified,
        picture: loaded.picture ?? null,
      };
      imports.push(item);
      loaded.added?.(item);
      if (!item.visible) showImportedDrawing(item.drawing, false);
      present();
      render();
      outcomes.push({
        name: fileName,
        ok: true,
        id: item.id,
        removed: item.removed,
        convertedFrom: item.convertedFrom,
      });
      // A picture has no place to fly to yet: its page opens instead.
      if (item.picture) {
        if (!saved) openPicture(item.id);
        continue;
      }
      // Fly to the first file of a batch that lands, so a drop shows its
      // result, unless something else took the camera meanwhile.
      if (
        !saved &&
        outcomes.filter((o) => o.ok).length === 1 &&
        intent === cameraIntent &&
        autoFlyStillOwns(generation)
      )
        fly(item);
    }
    if (!destroyed) setHint(summarize(outcomes));
    return outcomes;
  }

  /**
   * Show a file's over-limit card and wait for the person's choice: the fit
   * to load it with, null for Cancel (and when the import is destroyed), or
   * UNSHOWN when the card cannot show.
   */
  function askFit(overLimit) {
    if (!revealChoice()) return Promise.resolve(UNSHOWN);
    return new Promise((resolve) => {
      asking = { overLimit, resolve };
      setHint('');
      startGround();
    });
  }
  /**
   * Open TOOLS (on a phone, its sheet), where the card shows under Import,
   * as the shell opens a panel for a feature. False when Import still has
   * no box on the page (TOOLS hidden in Cockpit or a clean view).
   */
  function revealChoice() {
    navigation?.setPanelCollapsed?.(TOOLS_PANEL_ID, false, { explicit: true });
    navigation?.revealPanel?.(TOOLS_PANEL_ID);
    const button = doc.getElementById('geo-import-button');
    return !button?.getClientRects || button.getClientRects().length > 0;
  }
  /** End the wait for a choice with `fit`, taking the card away. */
  function answer(fit) {
    const { resolve } = asking;
    asking = null;
    present();
    resolve(fit);
  }
  /** The card's buttons: 'simplify', 'first' or 'cancel'. */
  function chooseFit(choice) {
    if (!asking) return false;
    const { overLimit } = asking;
    let fit = null;
    if (choice === 'simplify' && overLimit.simplify)
      fit = { simplify: overLimit.simplify.tolerance };
    else if (choice === 'first' && overLimit.first > 0)
      fit = { first: overLimit.first };
    else if (choice !== 'cancel') return false;
    answer(fit);
    return true;
  }

  // ---- controls ----------------------------------------------------------
  // The view opens the picker; its pick and the row buttons call these.
  // The area open in Context ▸ Areas, drawn over its file (areaHighlight.js).
  const highlight = givenHighlight ?? createAreaHighlight(viewer);
  let highlighted = null;
  let highlightedIndex = null;
  function highlightFeature(id, index) {
    const item = id == null ? null : find(id);
    const feature = item
      ? featuresOf(item).find((f) => f.index === index)
      : null;
    highlighted = feature ? id : null;
    highlightedIndex = feature ? index : null;
    if (feature) showHighlight(item);
    else highlight.show(null);
  }
  // A hidden file shows no highlight; shown again, its open area has it back.
  function showHighlight(item) {
    const feature = item.visible
      ? featuresOf(item).find((f) => f.index === highlightedIndex)
      : null;
    highlight.show(feature?.geometry ?? null);
  }
  const disconnect = connect({
    importGeoFiles: (files) => void importFiles(files),
    toggleGeoImport: (id) => setVisible(id, !find(id)?.visible),
    flyToGeoImport: flyTo,
    removeGeoImport: remove,
    flyToGeoImportFeature: (id, index) => handle.flyToFeature(id, index),
    highlightGeoImportFeature: highlightFeature,
    setGeoImportLines: setLines,
    fitGeoImport: chooseFit,
  });

  // ---- drop onto the globe ----------------------------------------------
  const container = viewer.container;
  const gesture = () => {
    cameraIntent += 1;
  };
  listen(canvasOf(viewer) || container, 'pointerdown', gesture, {
    passive: true,
  });
  listen(canvasOf(viewer) || container, 'wheel', gesture, {
    passive: true,
  });
  const hasFiles = (event) =>
    [...(event.dataTransfer?.types || [])].includes('Files');
  const setDragging = (on) =>
    doc.body?.classList?.toggle('gev-geo-import-drag', on);
  listen(container, 'dragenter', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    setDragging(true);
  });
  listen(doc, 'dragover', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });
  listen(container, 'dragleave', (event) => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) setDragging(false);
  });
  listen(doc, 'drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    setDragging(false);
    const files = [...(event.dataTransfer?.files || [])];
    if (files.length) void importFiles(files);
  });
  // A picture pasted over the page, not into a field (or a view of its own
  // that took it).
  listen(doc, 'paste', (event) => {
    if (event.defaultPrevented || !pictures?.offered()) return;
    if (event.target?.closest?.('input, textarea, [contenteditable]')) return;
    const files = [...(event.clipboardData?.files || [])].filter(isPictureFile);
    if (!files.length) return;
    event.preventDefault();
    void importFiles(files);
  });
  const stopPictures = pictures?.subscribe?.(() => {
    if (!destroyed) present();
  });

  present();

  const handle = {
    importFiles,
    reserveIds,
    /** The `File` the person gave for an imported file, or null. */
    fileBytes: (id) => find(id)?.source ?? null,
    list: () =>
      imports.map(
        ({ id, name, format, entityCount, removed, visible, lines, fit }) => ({
          id,
          name,
          format,
          entityCount,
          removed,
          visible,
          lines: [...lines],
          ...(fit ? { fit } : {}),
        }),
      ),
    setVisible,
    setLines,
    flyTo,
    remove,
    /** One file's features as areas (see `featuresOf`); empty when gone. */
    features: (id) => featuresOf(find(id)),
    /** The file and feature a picked item belongs to, or null. */
    featureAtHit(hit) {
      if (!hit || typeof hit.set !== 'string') return null;
      for (const item of imports) {
        const ids = item.drawing?.ids;
        if (!ids || !Object.values(ids).includes(hit.set)) continue;
        const index = item.drawing.featureOfItem?.(hit.id);
        return index == null ? null : { importId: item.id, index };
      }
      return null;
    },
    /** Fly to one feature of a file, as Fly to does for the whole file. */
    flyToFeature(id, index) {
      const item = find(id);
      const feature = featuresOf(item).find((f) => f.index === index);
      if (!feature) return false;
      const go = () => {
        if (!item.visible) setVisible(item.id, true);
        flyToFootprint(viewer, geometryPoints(feature.geometry), { ground });
        return true;
      };
      if (typeof navigation?.runImmediateNavigation === 'function')
        return navigation.runImmediateNavigation('file', go) !== false;
      return go();
    },
    /** What a file drew: its sets' ids, whether shown, and their items. */
    drawn: (id) => {
      const item = imports.find((entry) => entry.id === id);
      if (!item?.drawing) return null;
      return {
        sets: { ...item.drawing.ids },
        show: item.drawing.show,
        ...item.drawing.items?.(),
      };
    },
    diagnostics: () => ({
      files: imports.length,
      entities: imports.reduce((n, item) => n + item.entityCount, 0),
      listeners: listeners.length,
      destroyed,
    }),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      asking?.resolve(null);
      asking = null;
      disconnect();
      highlight.destroy();
      lifetime.abort();
      removeMapSource?.();
      stopPictures?.();
      clearTimeout(groundTimer);
      for (const remove of groundRemovers) remove();
      for (const item of imports.splice(0)) {
        removeImportedDrawing(item.drawing);
        item.revoke?.();
      }
      for (const [target, type, listener, options] of listeners.splice(0))
        target.removeEventListener(type, listener, options);
      setDragging(false);
      setHint('');
      if (globalThis.window?.__gevGeoImport === handle)
        delete globalThis.window.__gevGeoImport;
    },
  };
  if (globalThis.window) globalThis.window.__gevGeoImport = handle;
  return handle;
}

/**
 * One line for the hint after an import batch. The first file converted
 * from a projected system is named with that system.
 * @param {Array<{name: string, ok: boolean, error?: string, removed?: number,
 *   cancelled?: boolean, convertedFrom?: string|null}>} outcomes
 * @returns {string}
 */
export function summarize(outcomes) {
  // A file the person chose not to load (Cancel on its card) says nothing.
  const failed = outcomes.filter((o) => !o.ok && !o.cancelled);
  const added = outcomes.filter((o) => o.ok).length;
  const converted = outcomes.find((o) => o.ok && o.convertedFrom);
  const parts = [];
  if (added && converted)
    parts.push(
      tn(
        added,
        'Added {count} file · {name} converted from {system}.',
        'Added {count} files · {name} converted from {system}.',
        {
          count: formatNumber(added),
          name: converted.name,
          system: converted.convertedFrom,
        },
      ),
    );
  else if (added)
    parts.push(
      tn(added, 'Added {count} file.', 'Added {count} files.', {
        count: formatNumber(added),
      }),
    );
  // Import errors stay English in the outcome; they translate here.
  const error = translateKnown(failed[0]?.error);
  if (failed.length === 1) parts.push(`${failed[0].name}: ${error}`);
  else if (failed.length > 1)
    parts.push(
      tn(
        failed.length,
        '{count} file could not be added ({name}: {error})',
        '{count} files could not be added ({name}: {error})',
        { count: formatNumber(failed.length), name: failed[0].name, error },
      ),
    );
  const stripped = outcomes.reduce(
    (n, o) => n + (o.ok ? o.removed || 0 : 0),
    0,
  );
  if (added && stripped) parts.push(t('Some KML content was left out.'));
  return parts.join(' ');
}
