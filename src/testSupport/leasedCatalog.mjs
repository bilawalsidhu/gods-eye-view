/**
 * A satellites catalog that lends its entries, as a host keeping the catalog
 * in columns does: an entry read from it (`get`, or a step of `forEach`,
 * `for…of`, `values()`, `entries()`) is valid only until the next read or
 * step on the same catalog. Here a stale entry is poisoned: reading or
 * writing it throws, so a reader that keeps an entry past its turn fails at
 * the read instead of seeing another satellite's fields.
 *
 * `leaseCatalog(map)` stands in front of the layer's own Map (writes go
 * through to it, and its steps through its own `forEach` and iterators), one
 * stand-in a Map, so `layerState._catalog` compared with itself stays the
 * same object. An entry's plain-object fields (`ucs`, `satcat`, …) are lent
 * with it; those in `KEPT_FIELDS` are not, because the host keeps those
 * objects alive an id and a reader may keep them.
 *
 * With `{ reuse: true }` (`leaseCatalog.reuse`) every read instead answers
 * the same object, re-aimed at the entry just read, as the host's view is:
 * a stale reader then sees another entry's fields, and a reader that tells
 * entries apart by identity sees one.
 *
 * `registerLeasedCatalog.mjs` puts this in front of every catalog the layer
 * reads, for a whole test run.
 */

/**
 * Fields lent as they are: the host keeps their objects alive an id, and
 * the layer keeps them. The satrec; the sensor-pack entry (sensors.js),
 * which the Context card and the Cockpit keep; and the Cockpit identity the
 * layer works out once and writes on the entry (cockpitSubject.js), whose
 * parts the Cockpit keeps. Arrays (`groups`) are not lent either.
 */
const KEPT_FIELDS = new Set(['satrec', 'sensor', 'cockpitIdentity']);

/** Whether `value` is an object lent with its entry. */
function lentObject(key, value) {
  if (KEPT_FIELDS.has(key) || value === null || typeof value !== 'object')
    return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

let totalReads = 0;

class StaleEntryError extends Error {
  constructor(id, key, lentAt, now) {
    super(
      `satellite catalog entry ${id} read after the catalog moved on ` +
        `(field ${String(key)}; lent at read ${lentAt}, catalog at read ${now})`,
    );
    this.name = 'StaleEntryError';
  }
}

/**
 * A catalog in front of `map` that lends entries until its next read.
 * @param {Map<number, object>} map The layer's catalog.
 * @param {{reuse?: boolean}} [options]
 */
function createLeasedCatalog(map, { reuse = false } = {}) {
  let generation = 0;
  let reads = 0;

  /** A view of `target` lent at the current generation. */
  function lend(id, target) {
    const lentAt = generation;
    const nested = new Map();
    const check = (key) => {
      if (lentAt !== generation)
        throw new StaleEntryError(id, key, lentAt, generation);
    };
    const lendField = (key, value) => {
      if (!lentObject(key, value)) return value;
      let view = nested.get(value);
      if (!view) {
        view = lend(`${id}.${String(key)}`, value);
        nested.set(value, view);
      }
      return view;
    };
    return new Proxy(
      {},
      {
        get(_, key) {
          check(key);
          return lendField(key, target[key]);
        },
        set(_, key, value) {
          check(key);
          target[key] = value;
          return true;
        },
        has(_, key) {
          check(key);
          return key in target;
        },
        deleteProperty(_, key) {
          check(key);
          return delete target[key];
        },
        ownKeys() {
          check('ownKeys');
          return Reflect.ownKeys(target);
        },
        getOwnPropertyDescriptor(_, key) {
          check(key);
          const own = Reflect.getOwnPropertyDescriptor(target, key);
          if (!own) return undefined;
          return {
            value: lendField(key, target[key]),
            writable: true,
            enumerable: own.enumerable,
            configurable: true,
          };
        },
        defineProperty(_, key, descriptor) {
          check(key);
          return Reflect.defineProperty(target, key, descriptor);
        },
        getPrototypeOf() {
          return Object.getPrototypeOf(target);
        },
      },
    );
  }

  // The one view `reuse` answers with, re-aimed at each read.
  let aimed = null;
  const reused = new Proxy(
    {},
    {
      get: (_, key) => aimed[key],
      set: (_, key, value) => {
        aimed[key] = value;
        return true;
      },
      has: (_, key) => key in aimed,
      deleteProperty: (_, key) => delete aimed[key],
      ownKeys: () => Reflect.ownKeys(aimed),
      getOwnPropertyDescriptor: (_, key) => {
        const own = Reflect.getOwnPropertyDescriptor(aimed, key);
        return own && { ...own, configurable: true };
      },
      defineProperty: (_, key, descriptor) =>
        Reflect.defineProperty(aimed, key, descriptor),
      getPrototypeOf: () => Object.getPrototypeOf(aimed),
    },
  );

  /** Move the catalog on and lend `entry` (undefined stays undefined). */
  function read(id, entry) {
    generation += 1;
    reads += 1;
    totalReads += 1;
    if (entry === undefined) return undefined;
    if (reuse) {
      aimed = entry;
      return reused;
    }
    return lend(id, entry);
  }

  const catalog = {
    get size() {
      return map.size;
    },
    get(id) {
      return read(id, map.get(id));
    },
    has: (id) => map.has(id),
    set(id, entry) {
      map.set(id, entry);
      return catalog;
    },
    delete: (id) => map.delete(id),
    clear: () => map.clear(),
    keys: () => map.keys(),
    *entries() {
      for (const [id, entry] of map.entries()) yield [id, read(id, entry)];
    },
    *values() {
      for (const [id, entry] of map.entries()) yield read(id, entry);
    },
    [Symbol.iterator]() {
      return catalog.entries();
    },
    forEach(callback, thisArg) {
      map.forEach((entry, id) =>
        callback.call(thisArg, read(id, entry), id, catalog),
      );
    },
    /** How many entries were lent (gets and steps). */
    get reads() {
      return reads;
    },
    /** The Map behind the stand-in. */
    get map() {
      return map;
    },
  };
  return catalog;
}

const standIns = new WeakMap();
const reusedStandIns = new WeakMap();

/** How many entries every stand-in in this process has lent. */
export function leasedReads() {
  return totalReads;
}

/**
 * The stand-in in front of `map` (one a Map), or `map` itself when it is not
 * a Map (null, undefined, or a stand-in already).
 * @param {Map<number, object>|null|undefined} map
 */
export function leaseCatalog(map) {
  if (!(map instanceof Map)) return map;
  let standIn = standIns.get(map);
  if (!standIn) {
    standIn = createLeasedCatalog(map);
    standIns.set(map, standIn);
  }
  return standIn;
}

/** As `leaseCatalog`, answering every read with one re-aimed object. */
leaseCatalog.reuse = function reuseCatalog(map) {
  if (!(map instanceof Map)) return map;
  let standIn = reusedStandIns.get(map);
  if (!standIn) {
    standIn = createLeasedCatalog(map, { reuse: true });
    reusedStandIns.set(map, standIn);
  }
  return standIn;
};

export { StaleEntryError };
