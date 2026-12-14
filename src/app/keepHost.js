import { watch } from 'vue';
import { drawMarkGeometry } from '../annotations/drawMarks.js';

/**
 * An application's way to keep the person's work across a page reload
 * (createApplicationTools' `keep`). Core stores nothing: the host asks for a
 * `snapshot()` when `onChange` says something changed, keeps it where it
 * likes, and hands it back to `restore()` on the next visit.
 *
 * What a snapshot holds: the shapes the person drew, the files they
 * imported (their bytes come from `fileBytes(id)`), their area groups, and
 * their ended runs. Marks a workflow draws are not the person's and are not
 * kept.
 */
const VERSION = 1;

const ENDED = new Set(['succeeded', 'failed', 'cancelled']);
const isObject = (value) =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Draw's spec for a drawn mark, as `finishSpec` would make it, or null. */
function specOf(mark) {
  const color = mark.color;
  const label = mark.name ?? null;
  if (mark.type === 'pin') {
    const { lon, lat } = mark.anchor ?? {};
    return Number.isFinite(lon) && Number.isFinite(lat)
      ? {
          type: 'pin',
          manual: true,
          latitude: lat,
          longitude: lon,
          label,
          color,
        }
      : null;
  }
  const geometry = drawMarkGeometry(mark);
  if (geometry?.type === 'LineString')
    return {
      type: 'route',
      manual: true,
      path: geometry.coordinates,
      label,
      color,
    };
  // A shape of several parts is not one Draw could have made.
  if (geometry?.type === 'Polygon')
    return {
      type: 'area',
      manual: true,
      ring: geometry.coordinates[0],
      label,
      color,
      ...(mark.drawnAs ? { drawnAs: mark.drawnAs } : {}),
    };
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

const asFile = (bytes, name) => {
  if (typeof File === 'function' && bytes instanceof File) return bytes;
  if (typeof Blob === 'function' && bytes instanceof Blob)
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
  const changed = () => {
    if (pending || destroyed) return;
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
  const marks = () =>
    (annotations?.list?.() ?? []).filter((mark) => mark.manual);
  const ended = () =>
    (runs?.list?.() ?? []).filter((run) => ENDED.has(run.status));

  // The engine also reports a workflow's own marks; only a change in the
  // person's marks (or their look) counts.
  const signatures = {
    marks: () =>
      JSON.stringify(
        marks().map((m) => [m.id, m.name, m.color, m.hidden, m.type]),
      ),
    files: () =>
      JSON.stringify(files().map((f) => [f.id, f.name, f.color, f.visible])),
    groups: () => JSON.stringify([areas.folders, areas.members]),
    runs: () =>
      JSON.stringify(
        ended().map((r) => [
          r.runId,
          r.status,
          r.name ?? null,
          r.title ?? null,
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
    for (const mark of marks()) {
      const spec = specOf(mark);
      if (spec)
        shapes.push({ id: mark.id, spec, hidden: Boolean(mark.hidden) });
    }
    return {
      version: VERSION,
      savedAt: Date.now(),
      shapes,
      files: files().map(({ id, name, color, visible }) => ({
        id,
        name,
        color,
        visible: Boolean(visible),
      })),
      groups: {
        folders: areas.folders.map(({ id, name }) => ({ id, name })),
        members: { ...areas.members },
      },
      runs: runs?.keptRecords?.() ?? [],
    };
  }

  async function restore(saved, { fileBytes = () => null } = {}) {
    const result = { shapes: 0, files: 0, runs: 0, skipped: [] };
    if (!readable(saved)) return result;
    const ids = idsOf(saved);
    annotations?.reserveIds?.(ids);
    geoImport?.reserveIds?.(ids);

    // Shapes first, in one call, so the engine keeps their ids.
    const specs = saved.shapes.filter(
      (shape) =>
        isObject(shape) && typeof shape.id === 'string' && isObject(shape.spec),
    );
    for (const shape of saved.shapes)
      if (!specs.includes(shape))
        result.skipped.push(`shape:${shape?.id ?? '?'}`);
    if (specs.length && annotations) {
      await annotations.annotate(
        specs.map((shape) => ({ ...shape.spec, manual: true, id: shape.id })),
        { restore: true, persist: true, flyTo: false },
      );
      const present = new Set(annotations.list().map((mark) => mark.id));
      for (const shape of specs) {
        if (!present.has(shape.id)) {
          result.skipped.push(`shape:${shape.id}`);
          continue;
        }
        result.shapes += 1;
        if (shape.hidden === true) annotations.setHidden(shape.id, true);
      }
    }

    // Files: one at a time, each with its own bytes.
    for (const file of saved.files) {
      if (!isObject(file) || typeof file.id !== 'string') {
        result.skipped.push(`file:${file?.id ?? '?'}`);
        continue;
      }
      let bytes = null;
      try {
        bytes = asFile(fileBytes(file.id), String(file.name ?? file.id));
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
            },
          ],
        });
        if (outcome?.ok) result.files += 1;
        else result.skipped.push(`file:${file.id}`);
      } catch {
        result.skipped.push(`file:${file.id}`);
      }
    }

    if (isObject(saved.groups))
      areas.setGroups(saved.groups.folders, saved.groups.members);

    // Runs last: they point at the areas above, and show nothing.
    if (runs) {
      const added = runs.restore(saved.runs);
      result.runs = added.length;
      saved.runs.forEach((run, at) => {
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
