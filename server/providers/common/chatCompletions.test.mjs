import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bearerAuthHeaders,
  chatCompletionsUrl,
  normalizeChatBaseUrl,
} from './chatCompletions.js';

test('compatible endpoints keep their path and reject ambiguous destinations', () => {
  const base = normalizeChatBaseUrl(' https://host.test/inference/v1/ ');
  assert.equal(base, 'https://host.test/inference/v1');
  assert.equal(
    chatCompletionsUrl(base),
    'https://host.test/inference/v1/chat/completions',
  );
  for (const input of [
    'host.test/v1',
    'http:host.test',
    'file:///etc/passwd',
    'http://user:secret@host.test/v1',
    'http://host.test/v1?',
    'http://host.test/v1#',
    'http://host.test/v1?token=secret',
    'http://host.test/v1#fragment',
  ]) {
    assert.equal(normalizeChatBaseUrl(input), null);
  }
});

test('wire headers never discover or substitute credentials', () => {
  assert.deepEqual(bearerAuthHeaders(null), {});
  assert.deepEqual(bearerAuthHeaders('dedicated'), {
    Authorization: 'Bearer dedicated',
  });
});
