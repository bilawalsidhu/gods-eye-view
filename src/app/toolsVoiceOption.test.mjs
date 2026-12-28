import assert from 'node:assert/strict';
import test from 'node:test';
import { createApplicationTools } from './tools.js';

const base = { signal: new AbortController().signal, defer() {} };
const attempt = (voice) => {
  try {
    createApplicationTools({ ...base, voice });
  } catch (error) {
    return error.message;
  }
  return null;
};

test('a null voice option is read like an absent one', () => {
  // The bare options fail further on, in the scene; that failure must be
  // the same whether `voice` is omitted, empty or null.
  const omitted = attempt(undefined);
  assert.ok(omitted, 'the bare options cannot start an application');
  assert.equal(attempt(null), omitted);
  assert.equal(attempt({}), omitted);
});
