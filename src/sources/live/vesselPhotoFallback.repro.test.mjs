import test from 'node:test';
import assert from 'node:assert/strict';
import { createVesselSource } from './standalone.js';

const brokenBody = () =>
  new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"results":{"bind'));
        c.error(new TypeError('network lost'));
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );

test('an interrupted Wikidata body is a failure, not a confirmed miss', async () => {
  const fetchImpl = async (url) =>
    String(url).includes('openvesselphotos')
      ? new Response('', { status: 404 })
      : brokenBody();
  const source = createVesselSource({ fetchImpl });
  await assert.rejects(
    source.getEnrichment({ kind: 'photo', id: '310627000', imo: '9241061' }),
  );
});

test('an Open Vessel Photos outage still lets the Commons lookup run', async () => {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(String(url));
    if (String(url).includes('openvesselphotos'))
      return new Response('', { status: 503 });
    return Response.json({ results: { bindings: [] } });
  };
  const source = createVesselSource({ fetchImpl });
  try {
    await source.getEnrichment({
      kind: 'photo',
      id: '310627000',
      imo: '9241061',
    });
  } catch {}
  assert.ok(
    asked.some((u) => u.startsWith('https://query.wikidata.org/')),
    'Wikidata asked',
  );
});

test('an Open Vessel Photos outage with no Commons photo stays a retryable failure', async () => {
  const fetchImpl = async (url) =>
    String(url).includes('openvesselphotos')
      ? new Response('', { status: 503 })
      : Response.json({ results: { bindings: [] } });
  await assert.rejects(
    createVesselSource({ fetchImpl }).getEnrichment({
      kind: 'photo',
      id: '310627000',
    }),
    { status: 503 },
  );
});

test('an interrupted primary photo answer can retry after Commons has no match', async () => {
  const fetchImpl = async (url) =>
    String(url).includes('openvesselphotos')
      ? brokenBody()
      : Response.json({ results: { bindings: [] } });
  await assert.rejects(
    createVesselSource({ fetchImpl }).getEnrichment({
      kind: 'photo',
      id: '310627000',
    }),
    { code: 'unavailable' },
  );
});
