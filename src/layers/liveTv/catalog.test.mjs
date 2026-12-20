import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isSafeLiveTvStreamUrl,
  joinLiveTvCatalog,
  normalizeLiveTvCatalog,
  resolveLiveTvCountry,
} from './catalog.js';

test('joins public HLS streams, logos and channel metadata by country', () => {
  const catalog = joinLiveTvCatalog(
    {
      channels: [
        {
          id: 'fr24.fr',
          name: 'France 24',
          country: 'FR',
          categories: ['news'],
          network: 'France Médias Monde',
        },
        {
          id: 'nsfw.fr',
          name: 'Adult TV',
          country: 'FR',
          is_nsfw: true,
        },
        {
          id: 'closed.fr',
          name: 'Closed TV',
          country: 'FR',
          closed: true,
        },
        { id: 'offline.fr', name: 'Offline', country: 'FR' },
      ],
      streams: [
        {
          channel: 'fr24.fr',
          url: 'https://cdn.example.org/fr24/1080.m3u8',
          quality: '1080p',
          labels: ['Geo-blocked'],
          status: 'online',
        },
        {
          channel: 'fr24.fr',
          url: 'http://cdn.example.org/fr24/720.m3u8',
          quality: '720p',
        },
        {
          channel: 'fr24.fr',
          url: 'https://127.0.0.1/fr24.m3u8',
          quality: '1080p',
        },
      ],
      logos: [
        { channel: 'fr24.fr', url: 'https://logos.example.org/fr24.png' },
        { channel: 'closed.fr', url: 'https://logos.example.org/closed.png' },
      ],
    },
    { now: () => 1_700_000_000_000 },
  );

  assert.equal(catalog.totalChannels, 1);
  assert.equal(catalog.countries[0].code, 'FR');
  assert.equal(catalog.countries[0].count, 1);
  assert.deepEqual(catalog.countries[0].channels[0], {
    id: 'fr24.fr',
    name: 'France 24',
    countryCode: 'FR',
    network: 'France Médias Monde',
    categories: ['news'],
    logo: 'https://logos.example.org/fr24.png',
    streams: [
      {
        url: 'https://cdn.example.org/fr24/1080.m3u8',
        quality: '1080p',
        labels: ['Geo-blocked'],
        status: 'online',
        geoBlocked: true,
      },
    ],
  });
  assert.equal(catalog.updatedAt, '2023-11-14T22:13:20.000Z');
});

test('rejects private, credentialed, non-HLS and non-HTTPS stream URLs', () => {
  for (const url of [
    'http://cdn.example.org/live.m3u8',
    'https://localhost/live.m3u8',
    'https://media.localhost/live.m3u8',
    'https://192.168.1.1/live.m3u8',
    'https://user:pass@cdn.example.org/live.m3u8',
    'https://cdn.example.org/live.mp4',
    'https://cdn.example.org:8443/live.m3u8',
  ])
    assert.equal(isSafeLiveTvStreamUrl(url), false, url);
  assert.equal(
    isSafeLiveTvStreamUrl('https://cdn.example.org/live.m3u8?token=short'),
    true,
  );
});

test('normalizes browser catalogs and resolves country names against available codes', () => {
  const catalog = normalizeLiveTvCatalog({
    updatedAt: '2024-01-01T00:00:00.000Z',
    countries: [
      {
        code: 'FR',
        channels: [
          {
            id: 'fr24.fr',
            name: 'France 24',
            countryCode: 'FR',
            streams: [
              { url: 'https://cdn.example.org/live.m3u8', quality: '720p' },
              { url: 'https://localhost/private.m3u8' },
            ],
          },
        ],
      },
      {
        code: 'US',
        channels: [
          {
            id: 'bad',
            name: 'Bad country mismatch',
            countryCode: 'CA',
            streams: [{ url: 'https://cdn.example.org/other.m3u8' }],
          },
        ],
      },
    ],
  });

  assert.equal(catalog.totalChannels, 1);
  assert.equal(catalog.countries[0].channels[0].streams.length, 1);
  assert.equal(resolveLiveTvCountry('France', catalog.countries)?.code, 'FR');
  assert.equal(resolveLiveTvCountry('US', catalog.countries)?.code, 'US');
  assert.equal(resolveLiveTvCountry('Canada', catalog.countries), null);
});
