import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFrameAncestors, embedFramingPlugin } from '../../build/embed-framing.js';
import { embedHeaders, embedMiddleware } from './embedHeaders.mjs';

const quiet = () => {};

/** The frame-ancestors header an embed document gets for `ancestors`. */
const embedPolicy = (ancestors) =>
  embedHeaders(embedMiddleware(embedFramingPlugin({ ancestors, warn: quiet })))['content-security-policy'];

test('frame-ancestors lists may be space- or comma-separated', () => {
  const spaced = parseFrameAncestors('http://127.0.0.1:4187 https://app.example.com', { warn: quiet });
  const commas = parseFrameAncestors('http://127.0.0.1:4187,https://app.example.com', { warn: quiet });
  const mixed = parseFrameAncestors(' http://127.0.0.1:4187 , https://app.example.com/ ', { warn: quiet });
  const expected = { anywhere: false, sources: ['http://127.0.0.1:4187', 'https://app.example.com'] };
  assert.deepEqual(spaced, expected);
  assert.deepEqual(commas, expected);
  assert.deepEqual(mixed, expected);
});

test('keywords gain quotes, wildcards and schemes are kept, duplicates collapse', () => {
  assert.deepEqual(parseFrameAncestors("self, https://*.example.com:*, https:, 'self'", { warn: quiet }), {
    anywhere: false,
    sources: ["'self'", 'https://*.example.com:*', 'https:'],
  });
  assert.deepEqual(parseFrameAncestors('*', { warn: quiet }), { anywhere: true, sources: [] });
});

test('a source with a path is kept, trailing slash included', () => {
  const warnings = [];
  assert.deepEqual(
    parseFrameAncestors('https://partner.example/embed/, https://b.example/page.html', {
      warn: (m) => warnings.push(m),
    }),
    { anywhere: false, sources: ['https://partner.example/embed/', 'https://b.example/page.html'] },
  );
  assert.deepEqual(warnings, []);
  assert.equal(embedPolicy('https://partner.example/embed/'), 'frame-ancestors https://partner.example/embed/');
});

test('a bare * host after a scheme is kept', () => {
  const warnings = [];
  assert.deepEqual(parseFrameAncestors('https://*, wss://*:443', { warn: (m) => warnings.push(m) }), {
    anywhere: false,
    sources: ['https://*', 'wss://*:443'],
  });
  assert.deepEqual(warnings, []);
  assert.equal(embedPolicy('https://*'), 'frame-ancestors https://*');
});

test('* inside a list is kept as a source', () => {
  const warnings = [];
  assert.deepEqual(parseFrameAncestors("'self', *", { warn: (m) => warnings.push(m) }), {
    anywhere: false,
    sources: ["'self'", '*'],
  });
  assert.deepEqual(warnings, []);
  assert.equal(embedPolicy("'self' *"), "frame-ancestors 'self' *");
});

test('anything that is not a CSP source is dropped with a warning, never injected', () => {
  const warnings = [];
  const injected = parseFrameAncestors('https://ok.example; script-src *', { warn: (m) => warnings.push(m) });
  assert.deepEqual(injected, { anywhere: false, sources: [] });
  assert.equal(warnings.length, 1);
  const rejected = [
    'https://a.example/embed?x=1',
    'https://a.example/embed#top',
    "'unsafe-inline'",
    'https://a.example/"x"',
    "https://a.example/it's",
    '*:443',
  ];
  const parsed = parseFrameAncestors(`${rejected.join(', ')}, https://ok.example`, {
    warn: (m) => warnings.push(m),
  });
  assert.deepEqual(parsed, { anywhere: false, sources: ['https://ok.example'] });
  assert.equal(warnings.length, 1 + rejected.length);
  // Nothing valid: the plugin keeps the server's default framing protection.
  assert.equal(embedFramingPlugin({ ancestors: 'https://a.example/x?y', warn: quiet }).configureServer, undefined);
});

test("'none' alone wins over other sources", () => {
  const warnings = [];
  assert.deepEqual(parseFrameAncestors("none https://a.example", { warn: (m) => warnings.push(m) }), {
    anywhere: false,
    sources: ["'none'"],
  });
  assert.equal(warnings.length, 1);
});

test('a comma list produces a valid header on embed documents', () => {
  assert.equal(
    embedPolicy('http://localhost:4187,https://app.example.com'),
    'frame-ancestors http://localhost:4187 https://app.example.com',
  );
});
