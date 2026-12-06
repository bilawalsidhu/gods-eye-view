// P copies the ground point under the mouse, as "lat, lon".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shellMethod } from '../testSupport/readShellSource.mjs';
import './../testSupport/loadCatalogs.mjs';

const copyCursorPoint = shellMethod('_copyCursorPoint');

function shellWith(text, writeText) {
  const toasts = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText } },
  });
  return {
    shell: {
      _hudCursor: { copyText: () => text },
      _showToast: (message) => toasts.push(message),
    },
    toasts,
    restore() {
      if (previous) Object.defineProperty(globalThis, 'navigator', previous);
      else delete globalThis.navigator;
    },
  };
}

test('P copies the point under the mouse and says so', async () => {
  const written = [];
  const f = shellWith('30.26213, -97.74801', async (text) =>
    written.push(text),
  );
  try {
    assert.equal(await copyCursorPoint.call(f.shell), true);
    assert.deepEqual(written, ['30.26213, -97.74801']);
    assert.deepEqual(f.toasts, ['Copied 30.26213, -97.74801']);
  } finally {
    f.restore();
  }
});

test('with no point under the mouse nothing is copied and the toast says why', async () => {
  const written = [];
  const f = shellWith(null, async (text) => written.push(text));
  try {
    assert.equal(await copyCursorPoint.call(f.shell), false);
    assert.deepEqual(written, []);
    assert.deepEqual(f.toasts, ['Point at the ground to copy its coordinates']);
  } finally {
    f.restore();
  }
});

test('a refused clipboard says the copy failed', async () => {
  const f = shellWith('1.00000, 2.00000', async () => {
    throw new Error('denied');
  });
  try {
    assert.equal(await copyCursorPoint.call(f.shell), false);
    assert.deepEqual(f.toasts, ['Copy failed']);
  } finally {
    f.restore();
  }
});
