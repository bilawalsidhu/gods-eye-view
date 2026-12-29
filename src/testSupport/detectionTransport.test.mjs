import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inProcessTransport,
  linkSource,
  loopbackTransport,
} from './detectionTransport.mjs';
import { recordingOffscreenCanvas } from './detectionGolden.mjs';
import {
  DetectionSource,
  DetectionSourceMirror,
} from '../data/detectionSource.js';

test('in process, a message is delivered as sent, the same object', () => {
  const transport = inProcessTransport();
  const got = [];
  transport.receive((m) => got.push(m));
  const message = { a: new Float64Array(2) };
  transport.send(message);
  assert.equal(got[0], message);
});

test('a loopback delivers a copy lag frames later, its buffers moved', () => {
  const transport = loopbackTransport(2);
  const got = [];
  transport.receive((m) => got.push(m));
  const numbers = new Float64Array([1, 2]);
  transport.send({ numbers }, [numbers.buffer]);
  assert.equal(numbers.buffer.detached, true);
  assert.equal(got.length, 0);
  transport.tick();
  assert.equal(got.length, 0);
  transport.tick();
  assert.equal(got.length, 1);
  assert.deepEqual([...got[0].numbers], [1, 2]);
});

test('a loopback refuses a message that views a buffer it gave away', () => {
  const transport = loopbackTransport(1);
  transport.receive(() => {});
  const message = { numbers: new Float64Array(4) };
  transport.send(message, [message.numbers.buffer]);
  assert.throws(
    () => transport.send(message, []),
    /views buffers it gave away \(numbers\)/,
  );
});

test('a source sent through a loopback is mirrored a frame later and its messages come back to be written again', () => {
  const transport = loopbackTransport(1);
  const source = new DetectionSource();
  const link = linkSource(source, new DetectionSourceMirror(), transport);
  const slot = source.slotFor('a');
  source.setPoint(slot, { x: 1, y: 2, z: 3 });
  source.setOrder([slot], 1);
  link.send();
  assert.equal(link.mirror.count, 0);
  transport.tick();
  assert.equal(link.mirror.count, 1);
  assert.deepEqual([...link.mirror.motion.subarray(0, 3)], [1, 2, 3]);
  // Handed back at the next tick: the next message is written into it.
  transport.tick();
  assert.equal(source._pool.length, 1);
  const back = source._pool[0];
  source.setPoint(slot, { x: 4, y: 5, z: 6 });
  link.send();
  assert.equal(source._pool.length, 0);
  transport.tick();
  assert.deepEqual([...link.mirror.motion.subarray(0, 3)], [4, 5, 6]);
  assert.ok(back.params.buffer.detached, 'the reused message was sent again');
});

test('an offscreen canvas hands over what it drew as a bitmap, drawn inline where it is drawn whole', () => {
  const counter = {};
  const canvas = recordingOffscreenCanvas(100, 50, counter);
  const ctx = canvas.getContext('2d');
  ctx.strokeStyle = '#ff0000';
  ctx.strokeRect(1, 2, 3, 4);
  const bitmap = canvas.transferToImageBitmap();
  assert.deepEqual(bitmap.calls, [
    'strokeStyle=#ff0000',
    'strokeRect(1,2,3,4)',
  ]);
  // Started afresh.
  assert.equal(canvas.transferToImageBitmap().calls.length, 0);
  const page = recordingOffscreenCanvas(100, 50, counter);
  const drawn = page.getContext('2d');
  drawn.drawImage(bitmap, 0, 0);
  drawn.drawImage(bitmap, 0, 0, 100, 50);
  const own = page.transferToImageBitmap().calls;
  assert.deepEqual(own, [...bitmap.calls, ...bitmap.calls]);
  assert.throws(() => drawn.drawImage(bitmap, 5, 0), /other than whole/);
  bitmap.close();
  assert.throws(() => drawn.drawImage(bitmap, 0, 0), /closed/);
});
