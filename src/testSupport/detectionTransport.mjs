/**
 * Transports between the page detection paints in and an engine that reads
 * its sources elsewhere, for the detection goldens (`detectionGolden.mjs`):
 * how a message crosses, and when.
 *
 * - `inProcessTransport()`: a message is delivered as it is sent, the same
 *   object (lag 0): what a page and an engine in one thread do.
 * - `loopbackTransport(lag)`: a message is copied as `postMessage` copies
 *   one (`structuredClone`, its transfer list moved, not copied) and
 *   delivered `lag` frames later (`tick()` once a frame): what a worker
 *   does. A buffer moved is detached where it was sent from, so a sender
 *   that writes into one it sent fails: `send` refuses a message any of
 *   whose typed arrays views a detached buffer, and writing through such an
 *   array is lost, which the goldens show.
 * - `roundTripTransport(lag, makeHost)`: a transport to a host in this
 *   thread, as a page reaches a worker (`detectionSweepClient.js`): each
 *   message copied as `postMessage` copies one, the host's answer delivered
 *   `lag` frames later (0: at once).
 *
 * The first two have two ends: `send(message, transfer)` on the sending
 * side and `receive(fn)` the receiver's handler, and the way back,
 * `sendBack` and `receiveBack`, for a receiver to hand a message's buffers
 * back to be written again.
 */

import { Worker } from 'node:worker_threads';
import { detectionMessageTransfer } from '../data/detectionSource.js';

/** Whether any typed array of `message` (to one level of nesting) is detached. */
function detachedArrays(message) {
  const found = [];
  const visit = (value, at, depth) => {
    if (ArrayBuffer.isView(value)) {
      if (value.buffer.detached) found.push(at);
      return;
    }
    if (!value || typeof value !== 'object' || depth > 2) return;
    for (const key of Object.keys(value))
      visit(value[key], at ? `${at}.${key}` : key, depth + 1);
  };
  visit(message, '', 0);
  return found;
}

function channel(deliver) {
  let handler = null;
  return {
    receive(fn) {
      handler = fn;
    },
    deliver(message) {
      if (!handler) throw new Error('transport: nothing receives');
      handler(message);
    },
    deliverWith: deliver,
  };
}

/** A transport delivering each message at once, by reference (lag 0). */
export function inProcessTransport() {
  const there = channel();
  const back = channel();
  return {
    lag: 0,
    send(message) {
      there.deliver(message);
    },
    receive: there.receive,
    sendBack(message) {
      back.deliver(message);
    },
    receiveBack: back.receive,
    tick() {},
    pending: () => 0,
  };
}

/**
 * A transport copying each message as `postMessage` does and delivering it
 * `lag` frames after it was sent (`tick()` once a frame, after sending);
 * the way back delivers at the next `tick()`.
 * @param {number} lag Frames, 0 or more.
 */
export function loopbackTransport(lag) {
  if (!(Number.isInteger(lag) && lag >= 0))
    throw new Error(`transport: lag ${lag} is not a whole number of frames`);
  const there = channel();
  const back = channel();
  let frame = 0;
  const queue = [];
  const backQueue = [];
  const copy = (message, transfer) => {
    const detached = detachedArrays(message);
    if (detached.length > 0)
      throw new Error(
        `transport: a message sent again views buffers it gave away (${detached.join(', ')})`,
      );
    return structuredClone(message, { transfer });
  };
  return {
    lag,
    send(message, transfer = []) {
      queue.push({ due: frame + lag, message: copy(message, transfer) });
      if (lag === 0) this.flush();
    },
    receive: there.receive,
    sendBack(message, transfer = []) {
      backQueue.push(copy(message, transfer));
    },
    receiveBack: back.receive,
    /** Deliver what is due now. */
    flush() {
      while (queue.length > 0 && queue[0].due <= frame)
        there.deliver(queue.shift().message);
    },
    /** A frame passes: what was handed back arrives, then what is due. */
    tick() {
      frame++;
      while (backQueue.length > 0) back.deliver(backQueue.shift());
      this.flush();
    },
    pending: () => queue.length,
  };
}

/**
 * A detection source (`DetectionSource`) sent to a mirror
 * (`DetectionSourceMirror`) through `transport`: `send()` writes what
 * changed and sends it with its buffers moved; the mirror applies each
 * message it receives and hands it back, and the source writes into it
 * again. Returns the mirror, which detection reads.
 * @param {import('../data/detectionSource.js').DetectionSource} source
 * @param {import('../data/detectionSource.js').DetectionSourceMirror} mirror
 * @param {ReturnType<typeof inProcessTransport>} transport
 */
export function linkSource(source, mirror, transport) {
  const transfer = [];
  const backTransfer = [];
  transport.receive((message) => {
    mirror.apply(message);
    transport.sendBack(
      message,
      detectionMessageTransfer(message, backTransfer),
    );
  });
  transport.receiveBack((message) => source.recycle(message));
  return {
    mirror,
    send() {
      const message = source.writeMessage();
      transport.send(message, message.transferList(transfer));
    },
  };
}

/** `message` copied as `postMessage` copies it, its `transfer` list moved. */
function copyMessage(message, transfer) {
  const detached = detachedArrays(message);
  if (detached.length > 0)
    throw new Error(
      `transport: a message sent again views buffers it gave away (${detached.join(', ')})`,
    );
  return structuredClone(message, { transfer });
}

/**
 * A transport to a host in this thread, as a page reaches a worker: what
 * the page posts (`post(message, transfer)`) is copied as `postMessage`
 * copies it and handed to the host at once; the host's answers (the `post`
 * `makeHost` is given) are copied the same way and delivered to the page's
 * handler (`onMessage`) `lag` frames later, at `tick()` (once a frame,
 * before the paint), or at once with lag 0. `makeHost(post)` returns the
 * host: `{receive(message)}`.
 * @param {number} lag Frames, 0 or more.
 * @param {(post: (message: object, transfer: ArrayBuffer[]) => void) => {receive: (message: object) => void}} makeHost
 */
export function roundTripTransport(lag, makeHost) {
  if (!(Number.isInteger(lag) && lag >= 0))
    throw new Error(`transport: lag ${lag} is not a whole number of frames`);
  let frame = 0;
  let handler = null;
  const replies = [];
  const host = makeHost((message, transfer = []) => {
    const copy = copyMessage(message, transfer);
    if (lag === 0) {
      if (!handler) throw new Error('transport: nothing receives');
      handler(copy);
    } else replies.push({ due: frame + lag, message: copy });
  });
  return {
    lag,
    failed: false,
    post(message, transfer = []) {
      host.receive(copyMessage(message, transfer));
    },
    onMessage(fn) {
      handler = fn;
    },
    /** A frame passes: the answers due are delivered. */
    tick() {
      frame++;
      while (replies.length > 0 && replies[0].due <= frame)
        handler(replies.shift().message);
    },
    close() {},
    pending: () => replies.length,
    host,
  };
}

/**
 * A transport to the index's module worker (`detectionSweepWorker.js`) run
 * in a worker thread, an isolate of its own as in a page. `settled()`
 * resolves once every input posted has its answer, waited out on the event
 * loop (a scene's timers are its own): a test awaits it after each frame.
 * `close()` ends the thread.
 */
export function threadTransport() {
  const url = new URL('../data/detectionSweepWorker.js', import.meta.url).href;
  const worker = new Worker(
    `const { parentPort } = require('node:worker_threads');
     globalThis.self = {
       postMessage: (m, t) => parentPort.postMessage(m, t),
       onmessage: null,
     };
     parentPort.on('message', (data) => self.onmessage({ data }));
     import(${JSON.stringify(url)});`,
    { eval: true },
  );
  let handler = null;
  let posts = 0;
  let answers = 0;
  worker.on('message', (message) => {
    answers++;
    handler?.(message);
  });
  return {
    failed: false,
    post(message, transfer) {
      posts++;
      worker.postMessage(message, transfer);
    },
    onMessage(fn) {
      handler = fn;
    },
    tick() {},
    async settled() {
      while (answers < posts)
        await new Promise((resolve) => setImmediate(resolve));
    },
    close() {
      handler = null;
      return worker.terminate();
    },
  };
}
