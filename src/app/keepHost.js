import { watch } from 'vue';
import { isDrawnMark } from '../annotations/drawMarks.js';
import { remapSnapshotIds } from './keepRemap.js';

/**
 * An application's way to keep the person's work across a page reload
 * (createApplicationTools' `keep`). Core stores nothing: the host asks for a
 * `snapshot()` when `onChange` says something changed, keeps it where it
 * likes, and hands it back to `restore()` on the next visit.
 *
 * What a snapshot holds: the shapes the person drew, the files they
 * imported (their bytes come from `fileBytes(id)`; the fields chosen to show
 * under their areas' names, and how one over the limits was fitted, travel
 * with them), their area groups, and their ended runs. Marks a workflow draws
 * are not the person's and are not kept.
 */
const VERSION = 1;

const ENDED = new Set(['succeeded', 'failed', 'cancelled']);
const isObject = (value) =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const pairOf = (point) =>
  Array.isArray(point)
    ? [Number(point[0]), Number(point[1])]
    : [Number(point?.lon), Number(point?.lat)];
const pairsOf = (points) => (Array.isArray(points) ? points : []).map(pairOf);
const finite = (pairs) =>
  pairs.every(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat));

/**
 * A request `annotate` rebuilds the mark from, or null when the mark has none
 * (an arrow, a shape without enough points). The outline is read as the mark
 * holds it, not through `drawMarkGeometry`: that one wraps longitudes and
 * gives nothing for a shape across the antimeridian or a pin.
 */
function specOf(mark) {
  const common = {
    manual: true,
    label: mark.name ?? (mark.manual ? null : (mark.label ?? null)),
    color: mark.color,
  };
  if (mark.type === 'pin') {
    const [lon, lat] = pairOf(mark.anchor);
    return Number.isFinite(lon) && Number.isFinite(lat)
      ? { type: 'pin', latitude: lat, longitude: lon, ...common }
      : null;
  }
  if (mark.type === 'route') {
    const path = pairsOf(mark.path);
    if (path.length < 2 || !finite(path)) return null;
    return {
      type: 'route',
      path,
      ...common,
      ...(mark.unmeasured ? { measure: false } : {}),
      ...(mark.dashed ? { dashed: true } : {}),
    };
  }
  if (mark.type === 'area') {
    const ring = pairsOf(mark.ring);
    if (ring.length < 3 || !finite(ring)) return null;
    const parts =
      mark.origin === 'area' && Array.isArray(mark.polygons)
        ? mark.polygons.map((rings) => rings.map(pairsOf))
        : null;
    return {
      type: 'area',
      ring,
      ...(parts ? { origin: 'area', polygons: parts } : {}),
      ...common,
      ...(mark.drawnAs ? { drawnAs: mark.drawnAs } : {}),
      ...(mark.synthesized ? { approximate: true } : {}),
      ...(typeof mark.areaId === 'string' ? { areaId: mark.areaId } : {}),
      ...(mark.reach ? { reach: { ...mark.reach } } : {}),
    };
  }
  return null;
}

/** Every id a snapshot speaks for, so new ids never collide with them. */
function idsOf(snapshot) {
  const ids = [];
  for (const shape of snapshot.shapes) ids.push(shape?.id);
  for (const file of snapshot.files) ids.push(file?.id);
  for (const run of snapshot.runs) {
    const scope = run?.resolvedInput?.scope;
    ids.push(scope?.markId, scope?.areaId, scope?.resolvedAreaId);
  }
  const members = snapshot.groups?.members;
  if (isObject(members)) ids.push(...Object.keys(members));
  const strings = ids.filter((id) => typeof id === 'string' && id);
  // An area id names its mark after `drawn:`.
  return [
    ...strings,
    ...strings.map((id) => (id.startsWith('drawn:') ? id.slice(6) : id)),
  ];
}

/** Whether a snapshot is one `restore` can read at all. */
function readable(snapshot) {
  return (
    isObject(snapshot) &&
    snapshot.version === VERSION &&
    Array.isArray(snapshot.shapes) &&
    Array.isArray(snapshot.files) &&
    Array.isArray(snapshot.runs) &&
    (snapshot.groups === undefined || isObject(snapshot.groups))
  );
}

/** A file the import tool reads, from a File, Blob, ArrayBuffer or typed array. */
const asFile = (bytes, name) => {
  if (typeof File === 'function' && bytes instanceof File) return bytes;
  if (
    (typeof Blob === 'function' && bytes instanceof Blob) ||
    bytes instanceof ArrayBuffer ||
    ArrayBuffer.isView(bytes)
  )
    return new File([bytes], name);
  return bytes ?? null;
};

/**
 * @param {{annotations: object, geoImport?: ?object, runs?: ?object,
 *   areas: object, display: object, runsStore: object}} deps `runs` is the
 *   workflows' run list (null without workflows); `display` publishes the
 *   imported files' list.
 * @returns {{api: object, destroy: Function}}
 */
export function installKeepHost({
  annotations,
  geoImport = null,
  runs = null,
  areas,
  display,
  runsStore,
}) {
  const listeners = new Set();
  let pending = false;
  let destroyed = false;
  // While a restore runs its own changes are not the person's: the host is
  // told once, after, so it never saves a half-restored page.
  let restoring = false;
  const changed = () => {
    if (pending || destroyed || restoring) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      if (destroyed) return;
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch {
          // One host listener's failure must not stop the others.
        }
      }
    });
  };

  const files = () => display.geoImport?.files ?? [];
  // The marks Context ▸ Areas lists (the ones the person drew), less any
  // that are fading out. Marks a search placed are not the person's work,
  // nor is a search outline until the person keeps it (`keep(id)`).
  const marks = () =>
    (annotations?.list?.() ?? []).filter(
      (mark) =>
        isDrawnMark(mark) &&
        !mark.expiring &&
        mark.ttlMs == null &&
        !mark.transient,
    );
  const ended = () =>
    (runs?.list?.() ?? []).filter((run) => ENDED.has(run.status));

  // The engine also reports a workflow's own marks; only a change in the
  // person's marks (or their look) counts.
  const signatures = {
    marks: () =>
      JSON.stringify(
        marks().map((m) => [
          m.id,
          m.name,
          m.color,
          m.hidden,
          m.type,
          m.reach?.by ?? null,
        ]),
      ),
    files: () =>
      JSON.stringify(
        files().map((f) => [
          f.id,
          f.name,
          f.color,
          f.visible,
          f.lines ?? [],
          f.state ?? null,
        ]),
      ),
    groups: () => JSON.stringify([areas.folders, areas.members]),
    // A live run's readout moves its `readoutRev` (runs.js readoutChanged).
    runs: () =>
      JSON.stringify(
        ended().map((r) => [
          r.runId,
          r.status,
          r.name ?? null,
          r.title ?? null,
          r.readoutRev ?? 0,
        ]),
      ),
  };
  const last = Object.fromEntries(
    Object.entries(signatures).map(([key, sign]) => [key, sign()]),
  );
  const check = (key) => () => {
    const next = signatures[key]();
    if (next === last[key]) return;
    last[key] = next;
    changed();
  };

  const stops = [
    annotations?.onChange?.(check('marks')),
    runs?.subscribe?.(check('runs')),
    watch(() => display.geoImport, check('files'), { flush: 'sync' }),
    watch(() => [areas.folders, areas.members], check('groups'), {
      flush: 'sync',
    }),
  ];

  function snapshot() {
    const shapes = [];
    const unkept = [];
    for (const mark of marks()) {
      const spec = specOf(mark);
      if (!spec) unkept.push(mark.id);
      else shapes.push({ id: mark.id, spec, hidden: Boolean(mark.hidden) });
    }
    return {
      version: VERSION,
      savedAt: Date.now(),
      shapes,
      unkept,
      files: files().map(({ id, name, color, visible, lines, fit, state }) => ({
        id,
        name,
        color,
        visible: Boolean(visible),
        ...(lines?.length ? { lines: [...lines] } : {}),
        // How a file over the limits was fitted, so it comes back the same.
        ...(fit ? { fit } : {}),
        // Where a picture was put (importPictures' own words for it).
        ...(state ? { state } : {}),
      })),
      groups: {
        folders: areas.folders.map(({ id, name }) => ({ id, name })),
        members: { ...areas.members },
      },
      runs: runs?.keptRecords?.() ?? [],
    };
  }

  /**
   * Put a snapshot back. Meant to be called once per page, on a page without
   * the snapshot's work: a second call adds copies. Where a kept shape's or
   * file's id is already taken, the kept one comes back under a new id and
   * the snapshot's runs and groups follow it (`remapSnapshotIds`); what is
   * already on the page is never touched. `onChange` fires once, after.
   * Restoring never moves the camera.
   * @param {object} saved A snapshot from `snapshot()`.
   * @param {{fileBytes?: (id: string) => any}} [options] `fileBytes(id)`
   *   gives a kept file's bytes as a File, Blob, ArrayBuffer or typed array,
   *   or a promise of one; a file without bytes (or whose promise fails) is
   *   skipped.
   * @returns {Promise<{shapes: number, files: number, runs: number,
   *   skipped: string[]}>} How many of each came back, and `kind:id` for each
   *   item that did not.
   */
  async function restore(saved, { fileBytes = () => null } = {}) {
    const result = { shapes: 0, files: 0, runs: 0, skipped: [] };
    if (!readable(saved)) return result;
    restoring = true;
    try {
      return await restoreAll(saved, fileBytes, result);
    } finally {
      restoring = false;
      for (const [key, sign] of Object.entries(signatures)) last[key] = sign();
      changed();
    }
  }

  async function restoreAll(saved, fileBytes, result) {
    const ids = idsOf(saved);
    annotations?.reserveIds?.(ids);
    geoImport?.reserveIds?.(ids);
    const shapeMap = new Map();
    const fileMap = new Map();

    // Shapes first, in one call, so the engine keeps their ids where free.
    const specs = saved.shapes.filter(
      (shape) =>
        isObject(shape) && typeof shape.id === 'string' && isObject(shape.spec),
    );
    for (const shape of saved.shapes)
      if (!specs.includes(shape))
        result.skipped.push(`shape:${shape?.id ?? '?'}`);
    if (specs.length && annotations) {
      const before = new Set(annotations.list().map((mark) => mark.id));
      let outcome = null;
      try {
        outcome = await annotations.annotate(
          // Hidden from the first frame, so a hidden shape never shows.
          specs.map((shape) => ({
            ...shape.spec,
            manual: true,
            id: shape.id,
            hidden: shape.hidden === true,
          })),
          { restore: true, persist: true, flyTo: false },
        );
      } catch {
        outcome = null;
      }
      specs.forEach((shape, at) => {
        const made = outcome?.results?.[at];
        if (!made?.ok || typeof made.id !== 'string') {
          result.skipped.push(`shape:${shape.id}`);
          return;
        }
        if (made.id !== shape.id) shapeMap.set(shape.id, made.id);
        // A mark that was already there absorbed this one: leave it be.
        if (before.has(made.id)) {
          result.skipped.push(`shape:${shape.id}`);
          return;
        }
        result.shapes += 1;
      });
    }

    // Files: one at a time, each with its own bytes.
    for (const file of saved.files) {
      if (!isObject(file) || typeof file.id !== 'string') {
        result.skipped.push(`file:${file?.id ?? '?'}`);
        continue;
      }
      let bytes = null;
      try {
        bytes = asFile(await fileBytes(file.id), String(file.name ?? file.id));
      } catch {
        bytes = null;
      }
      if (!bytes || !geoImport) {
        result.skipped.push(`file:${file.id}`);
        continue;
      }
      try {
        const [outcome] = await geoImport.importFiles([bytes], {
          restore: [
            {
              id: file.id,
              color: file.color,
              visible: file.visible !== false,
              lines: file.lines,
              ...(isObject(file.fit) ? { fit: file.fit } : {}),
              ...(isObject(file.state) ? { state: file.state } : {}),
            },
          ],
        });
        if (outcome?.ok) {
          result.files += 1;
          if (outcome.id !== file.id) fileMap.set(file.id, outcome.id);
        } else result.skipped.push(`file:${file.id}`);
      } catch {
        result.skipped.push(`file:${file.id}`);
      }
    }

    // Groups and runs follow any id that had to change.
    const rest = remapSnapshotIds(saved, { shapes: shapeMap, files: fileMap });
    if (isObject(rest.groups))
      areas.setGroups(rest.groups.folders, rest.groups.members);

    // Runs last: they point at the areas above, and show nothing.
    if (runs) {
      const added = runs.restore(rest.runs);
      result.runs = added.length;
      rest.runs.forEach((run, at) => {
        if (!added.includes(run?.runId))
          result.skipped.push(`run:${run?.runId ?? at}`);
      });
    }
    return result;
  }

  return {
    api: {
      snapshot,
      fileBytes: (id) => geoImport?.fileBytes?.(id) ?? null,
      restore,
      onChange(listener) {
        if (typeof listener !== 'function') return () => {};
        // A host that listens keeps the person's work, groups included, so
        // the browser's own copy stops (standalone Core never listens).
        areas.hostKeepsGroups?.();
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      setNote(note) {
        runsStore.hostNote =
          isObject(note) && typeof note.text === 'string' ? note : null;
      },
    },
    destroy() {
      destroyed = true;
      listeners.clear();
      for (const stop of stops) stop?.();
      runsStore.hostNote = null;
    },
  };
}
