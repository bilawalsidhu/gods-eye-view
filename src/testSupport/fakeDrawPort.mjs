/**
 * A draw port (`src/render/contract/draw.d.ts`) that keeps what it is
 * given, for layer tests: each set's spec, items by id, `show` and whether
 * it was disposed. `bindFakeDraw` binds it to a viewer double, as the
 * application binds its renderer, so the layer's `drawOf(viewer)` finds it.
 */
import { bindRenderer } from '../render/rendererOf.js';

export function fakeDrawPort() {
  const sets = new Map();
  const viewSheets = [];
  const make = (kind) => (spec) => {
    const live = sets.get(spec.id);
    if (live && !live.disposed)
      throw new Error(`a set with id ${spec.id} is live`);
    const record = {
      kind,
      spec: { ...spec },
      items: new Map(),
      show: spec.show !== false,
      disposed: false,
      writes: 0,
      // How many times set replaced every item (a rebuild in the real port).
      replaced: 0,
      // How many writes rebuild the set in the real port: each set, and each
      // upsert that adds a clamped shape (a ground primitive is rebuilt to
      // take it in).
      rebuilds: 0,
      ready: new Set(),
      loadFailed: new Set(),
      drawn: new Set(),
    };
    sets.set(spec.id, record);
    const write = (fn) => {
      if (record.disposed) throw new Error(`set ${spec.id} is disposed`);
      fn();
      record.writes += 1;
    };
    return {
      id: spec.id,
      set: (items) =>
        write(() => {
          record.items.clear();
          record.replaced += 1;
          record.rebuilds += 1;
          for (const item of items) record.items.set(item.id, item);
        }),
      upsert: (items) =>
        write(() => {
          if (
            items.some(
              (item) =>
                item.height === 'clampGround' && !record.items.has(item.id),
            )
          )
            record.rebuilds += 1;
          for (const item of items) record.items.set(item.id, item);
        }),
      remove: (ids) =>
        write(() => {
          for (const id of ids) record.items.delete(id);
        }),
      clear: () => write(() => record.items.clear()),
      setOptions(options) {
        Object.assign(record.spec, options);
        if ('show' in options) record.show = options.show !== false;
      },
      size: () => record.items.size,
      get show() {
        return record.show;
      },
      set show(value) {
        record.show = value;
      },
      on(event, cb) {
        const listeners = {
          ready: record.ready,
          loadFailed: record.loadFailed,
          drawn: record.drawn,
        }[event];
        if (!listeners) return () => {};
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      dispose() {
        record.disposed = true;
      },
    };
  };
  return {
    sets,
    /** The live set with this id, or undefined. */
    set: (id) => (sets.get(id)?.disposed ? undefined : sets.get(id)),
    /** The live set whose id starts with `prefix`, or undefined. */
    find: (prefix) =>
      [...sets.values()].find(
        (record) => !record.disposed && record.spec.id.startsWith(prefix),
      ),
    icons: make('icons'),
    points: make('points'),
    lines: make('lines'),
    shapes: make('shapes'),
    models: make('models'),
    quads: make('quads'),
    meshes: make('meshes'),
    /** Fire a models set's `ready` for an item, as a load finishing does. */
    ready(setId, id) {
      for (const cb of [...(sets.get(setId)?.ready ?? [])]) cb(id);
    },
    /**
     * Fire a set's `drawn`, as its latest write being drawn does. A hidden
     * or disposed set says nothing, as the real port's do not.
     */
    drawn(setId) {
      const record = sets.get(setId);
      if (!record || record.disposed || !record.show) return;
      for (const cb of [...record.drawn]) cb();
    },
    /** Fire a models set's `loadFailed` for an item, as a failed load does. */
    loadFailed(setId, id, message = 'the model did not load') {
      for (const cb of [...(sets.get(setId)?.loadFailed ?? [])])
        cb(id, message);
    },
    clampState: () => 'draped',
    setPrefixAlpha: () => false,
    on: () => () => {},
    atlas() {},
    /** The `views(id, sheet)` registrations, in order, as `[id, sheet]`. */
    viewSheets,
    views(id, sheet) {
      viewSheets.push([id, sheet]);
    },
  };
}

/**
 * Bind a fake draw port to `viewer`; `renderer` adds other ports.
 * @returns {{draw: ReturnType<typeof fakeDrawPort>, unbind: () => void}}
 */
export function bindFakeDraw(viewer, renderer = {}) {
  const draw = fakeDrawPort();
  const unbind = bindRenderer(viewer, {
    // The double's canvas, as `bindFakeCesiumCamera`'s renderer reports it.
    get canvas() {
      return viewer.canvas ?? viewer.scene?.canvas;
    },
    ...renderer,
    draw,
  });
  return { draw, unbind };
}
