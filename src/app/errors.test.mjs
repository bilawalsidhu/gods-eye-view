import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { describeError, describeErrorForLog } from './errors.js';

test('a failed Cesium request reads as failed, with its status when a reply came', () => {
  assert.equal(
    describeError(new Cesium.RequestErrorEvent()),
    'Cesium network error',
  );
  assert.equal(
    describeError(new Cesium.RequestErrorEvent(503)),
    'Cesium HTTP 503',
  );
});

test('a failed request a worker posted back reads as one too', () => {
  // A worker's error arrives as a structured clone: the fields without the
  // class, so no toString of its own.
  const posted = structuredClone(new Cesium.RequestErrorEvent());
  assert.equal(Object.getPrototypeOf(posted), Object.prototype);
  assert.equal(describeError(posted), 'Cesium network error');
  assert.equal(
    describeError(structuredClone(new Cesium.RequestErrorEvent(404))),
    'Cesium HTTP 404',
  );
});

test('a failed request keeps the start of the reply it got', () => {
  const refused = new Cesium.RequestErrorEvent(
    403,
    '{\n  "error": "API key not valid"\n}',
  );
  assert.equal(
    describeError(refused),
    'Cesium HTTP 403: { "error": "API key not valid" }',
  );
  const long = describeError(
    new Cesium.RequestErrorEvent(500, 'x'.repeat(400)),
  );
  assert.equal(long, `Cesium HTTP 500: ${'x'.repeat(159)}…`);
  assert.equal(
    describeError(new Cesium.RequestErrorEvent(502, '  ')),
    'Cesium HTTP 502',
  );
});

test('the reply preview ends on a whole Unicode character', () => {
  const response = `${'x'.repeat(158)}😀more`;
  assert.equal(
    describeError(new Cesium.RequestErrorEvent(500, response)),
    `Cesium HTTP 500: ${'x'.repeat(158)}😀…`,
  );
});

test('the reply preview does not scan past its prefix', () => {
  const response = `start${' '.repeat(1024)}end`;
  assert.equal(
    describeError(new Cesium.RequestErrorEvent(500, response)),
    'Cesium HTTP 500: start…',
  );
});

test('errors, strings and objects with a message read as before', () => {
  assert.equal(describeError(new Error(' boom ')), 'boom');
  assert.equal(describeError(new TypeError('')), 'TypeError');
  assert.equal(describeError(' late '), 'late');
  assert.equal(
    describeError({ name: 'SyntaxError', message: 'Unexpected token' }),
    'Unexpected token',
  );
  assert.equal(describeError({ error: 'denied' }), 'denied');
  assert.equal(describeError({ code: 7 }), '{"code":7}');
  assert.equal(describeError({ statusCode: 500 }), '{"statusCode":500}');
  assert.equal(describeError(null), 'Unknown initialization error');
});

test('logs retain the stack from a serialized worker exception', () => {
  const stack =
    'SyntaxError: Unexpected token\n    at createGeometry (worker.js:11)';
  assert.equal(
    describeErrorForLog({
      name: 'SyntaxError',
      message: 'Unexpected token',
      stack,
    }),
    stack,
  );
});

test('serialized worker exceptions keep their message when the stack has no heading', () => {
  const error = { name: 'Error', message: 'worker rejected' };
  assert.equal(
    describeErrorForLog({ ...error, stack: 'build@worker.js:1:2' }),
    'Error: worker rejected\nbuild@worker.js:1:2',
  );
  assert.equal(
    describeErrorForLog({ ...error, stack: '' }),
    'Error: worker rejected',
  );
});
