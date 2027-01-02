import { readResponseBytesCapped } from '../../sources/httpBody.js';

// Browsers open at most six HTTP/1.1 connections per host.
const MAX_RANGE_REQUESTS = 6;
const MAX_LANE_REQUESTS = 4;
const MAX_RANGES_PER_READ = 32;
const MAX_READ_BYTES = 24 * 1024 * 1024;
// Ranges are fetched as parallel parts of at most 512 KiB: one connection to
// a distant bucket is slower than four sharing the same bytes.
const PART_BYTES = 512 * 1024;

/** Reading a value renews its place within the shared byte budget. */
export function createByteCache(maxBytes) {
  const entries = new Map();
  let total = 0;
  function remove(key) {
    const entry = entries.get(key);
    if (!entry) return;
    total -= entry.bytes;
    entries.delete(key);
  }
  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    set(key, value, bytes) {
      remove(key);
      if (bytes > maxBytes) return;
      entries.set(key, { value, bytes });
      total += bytes;
      while (total > maxBytes) remove(entries.keys().next().value);
    },
    delete: remove,
  };
}

/**
 * Runs at most `limit` operations at once, in arrival order, except that a
 * lane (one read) with `laneLimit` running yields to a later lane, and an
 * `urgent` operation queues ahead of every one that is not. A free slot is
 * never left idle while operations wait.
 * @returns {(operation: () => Promise<unknown>, signal?: AbortSignal,
 *   lane?: unknown, options?: { urgent?: boolean }) => Promise<unknown>}
 */
export function createRangeLimiter(
  limit = MAX_RANGE_REQUESTS,
  laneLimit = MAX_LANE_REQUESTS,
) {
  const queue = [];
  const running = new Map();
  let active = 0;
  function startNext() {
    while (active < limit && queue.length) {
      const index = queue.findIndex(
        ({ lane }) => (running.get(lane) ?? 0) < laneLimit,
      );
      queue.splice(Math.max(0, index), 1)[0].start();
    }
  }
  return (operation, signal, lane = {}, { urgent = false } = {}) =>
    new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const entry = { lane, start };
      const abort = () => {
        const index = queue.indexOf(entry);
        if (index >= 0) queue.splice(index, 1);
        reject(new DOMException('Range request aborted', 'AbortError'));
      };
      function start() {
        signal?.removeEventListener('abort', abort);
        active++;
        running.set(lane, (running.get(lane) ?? 0) + 1);
        Promise.resolve()
          .then(operation)
          .then(resolve, reject)
          .finally(() => {
            active--;
            const count = running.get(lane) - 1;
            if (count) running.set(lane, count);
            else running.delete(lane);
            startNext();
          });
      }
      // An urgent read (a small cloud-mask block) waits only for other urgent ones.
      entry.urgent = urgent;
      if (urgent) {
        const after = queue.findIndex((queued) => !queued.urgent);
        queue.splice(after < 0 ? queue.length : after, 0, entry);
      } else queue.push(entry);
      signal?.addEventListener('abort', abort, { once: true });
      startNext();
    });
}

/**
 * Starts an operation shared by its waiters. Leaving rejects just that waiter.
 * The last waiter to leave before settlement aborts the operation and calls onAbandon.
 */
export function createFlight(run, onAbandon) {
  const controller = new AbortController();
  let users = 0;
  let settled = false;
  const promise = Promise.resolve()
    .then(() => run(controller.signal))
    .finally(() => {
      settled = true;
    });
  promise.catch(() => {});
  return {
    promise,
    join(signal, value = promise) {
      signal?.throwIfAborted();
      users++;
      return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal?.addEventListener('abort', abort, { once: true });
        value
          .then(resolve, reject)
          .finally(() => signal?.removeEventListener('abort', abort));
      }).finally(() => {
        users--;
        if (!users && !settled) {
          controller.abort();
          onAbandon?.();
        }
      });
    },
  };
}

function runsOf(ids) {
  const runs = [];
  for (const id of ids) {
    const run = runs.at(-1);
    if (run && run.last + 1 === id) run.last = id;
    else runs.push({ first: id, last: id });
  }
  return runs;
}

/**
 * A geotiff source reading `url` in cached blocks of `blockSize` bytes. Runs
 * of missing blocks are fetched as parallel parts of at most `partBytes`,
 * through `limiter`, with the read's signal as its lane. A download is shared
 * through `pending` by every read that needs its blocks.
 */
export function createRangeSource(
  url,
  {
    fetchImpl,
    blocks,
    limiter,
    pending = new Map(),
    blockSize = 65536,
    partBytes = PART_BYTES,
    urgent = false,
  },
) {
  let fileSize = null;
  const keyOf = (id) => url + '#' + id;
  const partBlocks = Math.max(1, Math.floor(partBytes / blockSize));
  /** Blocks first..last as one range. */
  async function download(first, last, signal) {
    const a = first * blockSize;
    const b = (last + 1) * blockSize - 1;
    const response = await fetchImpl(url, {
      headers: { Range: 'bytes=' + a + '-' + b },
      signal,
    });
    const readBody = (length) =>
      readResponseBytesCapped(response, length, signal).catch((error) => {
        if (error.code === 'RESPONSE_TOO_LARGE')
          throw new Error('Bad COG range length');
        throw error;
      });
    const header = response.headers.get('Content-Range');
    // Cross-origin 206 responses can hide Content-Range from browser code.
    if (response.status === 206 && header === null) {
      const length = b - a + 1;
      const bytes = await readBody(length);
      if (
        !bytes.length ||
        (fileSize !== null && bytes.length !== Math.min(length, fileSize - a))
      )
        throw new Error('Bad COG range length');
      if (bytes.length < length) fileSize = a + bytes.length;
      return { bytes, total: fileSize };
    }
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(header);
    const total = Number(match?.[3]);
    const end = Math.min(b, total - 1);
    if (
      response.status !== 206 ||
      !match ||
      !Number.isSafeInteger(total) ||
      a > end ||
      +match[1] !== a ||
      +match[2] !== end ||
      (fileSize !== null && fileSize !== total)
    ) {
      // A broken error body must not turn an HTTP refusal into a network retry.
      await response.body?.cancel().catch(() => {});
      throw new Error(
        response.status === 200
          ? 'COG host ignored the byte range'
          : 'Bad COG Content-Range',
      );
    }
    const bytes = await readBody(end - a + 1);
    if (bytes.length !== end - a + 1) throw new Error('Short COG range');
    fileSize = total;
    return { bytes, total };
  }
  /** Starts one download per part of each run and registers each block of the part as pending. */
  function startDownloads(runs, lane, prefetch = false) {
    for (const { first, last } of runs) {
      const count = last - first + 1;
      const size = Math.ceil(count / Math.ceil(count / partBlocks));
      for (let start = first; start <= last; start += size) {
        const end = Math.min(last, start + size - 1);
        const flight = createFlight(
          (own) =>
            limiter(() => download(start, end, own), own, lane, { urgent }),
          () => {
            for (let id = start; id <= end; id++) {
              const key = keyOf(id);
              if (pending.get(key)?.flight === flight) pending.delete(key);
            }
          },
        );
        for (let id = start; id <= end; id++) {
          const offset = (id - start) * blockSize;
          const key = keyOf(id);
          const block = flight.promise
            .then(({ bytes, total }) => {
              const part = bytes.slice(offset, offset + blockSize);
              const block = { part, total };
              if (part.byteLength) blocks.set(key, block, part.byteLength);
              return block;
            })
            .finally(() => {
              if (pending.get(key)?.block === block) pending.delete(key);
            });
          pending.set(key, { flight, block, prefetch });
        }
      }
    }
  }

  /** The ids of the blocks the slices cover, in slice order, without repeats or blocks past the known end. */
  function blockIds(slices) {
    const ids = [];
    const seen = new Set();
    let total = 0;
    for (const { offset, length } of slices) {
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(length) ||
        length < 0 ||
        !Number.isSafeInteger(offset + length)
      )
        throw new Error('COG read too large');
      total += length;
      if (total > MAX_READ_BYTES) throw new Error('COG read too large');
      const end = Math.min(offset + length, fileSize ?? Infinity);
      if (end <= offset) continue;
      const last = Math.floor((end - 1) / blockSize);
      for (let id = Math.floor(offset / blockSize); id <= last; id++) {
        if (seen.has(id)) continue;
        if (fileSize !== null && id * blockSize >= fileSize) break;
        seen.add(id);
        ids.push(id);
      }
    }
    return ids;
  }

  // A read can join a prefetch before the connection drops. Give those
  // blocks one ordinary read, sharing it with other readers and keeping
  // both passes within the original read's limits.
  async function readBlocks(ids, signal) {
    const lane = signal ?? {};
    const held = new Map();
    let rangesLeft = MAX_RANGES_PER_READ;
    let bytesLeft = MAX_READ_BYTES;
    for (let pass = 0; pass < 2; pass++) {
      signal?.throwIfAborted();
      const missing = [];
      const waits = [];
      for (const id of ids) {
        if (held.has(id)) continue;
        const key = keyOf(id);
        const cached = blocks.get(key);
        if (cached) {
          fileSize ??= cached.total;
          held.set(id, cached.part);
        } else if (fileSize !== null && id * blockSize >= fileSize) {
          held.set(id, new Uint8Array(0));
        } else if (pending.has(key)) waits.push([id, pending.get(key)]);
        else missing.push(id);
      }
      const runs = runsOf(missing);
      rangesLeft -= runs.length;
      bytesLeft -= missing.length * blockSize;
      if (rangesLeft < 0 || bytesLeft < 0)
        throw new Error('COG read too large');
      startDownloads(runs, lane);
      for (const id of missing) waits.push([id, pending.get(keyOf(id))]);
      await Promise.all(
        waits.map(async ([id, { flight, block, prefetch }]) => {
          try {
            const { part, total } = await flight.join(signal, block);
            fileSize ??= total;
            held.set(id, part);
          } catch (error) {
            // Fetch rejects a lost connection with TypeError. HTTP responses
            // (including throttling) and invalid ranges stay final.
            if (
              pass ||
              !prefetch ||
              signal?.aborted ||
              !(error instanceof TypeError)
            )
              throw error;
          }
        }),
      );
      if (held.size === ids.length) break;
    }
    return held;
  }

  return {
    async fetch(slices, signal) {
      signal?.throwIfAborted();
      const ids = blockIds(slices).sort((a, b) => a - b);
      const held = await readBlocks(ids, signal);
      signal?.throwIfAborted();
      return slices.map(({ offset, length }) => {
        const out = new Uint8Array(length);
        const end = Math.min(offset + length, fileSize ?? Infinity);
        for (let pos = offset; pos < end;) {
          const id = Math.floor(pos / blockSize);
          const within = pos % blockSize;
          const count = Math.min(blockSize - within, end - pos);
          out.set(held.get(id).subarray(within, within + count), pos - offset);
          pos += count;
        }
        return out.buffer;
      });
    },
    /**
     * Downloads into the block cache the blocks of the slices that are neither
     * cached nor loading. Resolves when those downloads end. A failed one is
     * left to the read that needs it.
     */
    async prefetch(slices, signal) {
      signal?.throwIfAborted();
      const missing = blockIds(slices)
        .filter((id) => {
          const key = keyOf(id);
          return !blocks.get(key) && !pending.has(key);
        })
        .sort((a, b) => a - b);
      startDownloads(runsOf(missing), signal ?? {}, true);
      await Promise.allSettled(
        missing.map((id) => {
          const { flight, block } = pending.get(keyOf(id));
          return flight.join(signal, block);
        }),
      );
    },
  };
}
