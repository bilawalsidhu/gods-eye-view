// AIS feed errors are English data in the layer's stats (what voice, the
// analyst and the HUD summary read); the degradation chip and the Layers panel
// show them in the UI language through translateFeedError().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale, t } from '../i18n/index.js';
import { translateFeedError } from '../ui/statusText.js';
import aisLiveVesselsLayer from './aisLiveVessels.js';

const { deriveAisFeedError, classifyAisFeedSnapshot } =
  aisLiveVesselsLayer.testing.parts.queries;

test('AIS degraded-feed reasons are localized in es', () => {
  setLocale('es');
  try {
    const cases = [
      [
        { status: 'down', reconnectAttempt: 3 },
        'fuente caída — reintentando despacio (intento 3)',
      ],
      [{ status: 'missing-key' }, 'AISSTREAM_API_KEY no está configurada'],
      [
        { status: 'stale', silentForMs: 90000 },
        'fuente en silencio 90 s — sin datos AIS',
      ],
      [
        { status: 'auth-failed' },
        'Clave de API rechazada — revisa AISSTREAM_API_KEY',
      ],
      [{ status: 'connecting' }, 'conectando con la fuente…'],
      [{ status: 'closed' }, 'fuente desconectada'],
    ];
    for (const [payload, spanish] of cases) {
      // The layer panel runs stats.error through translateFeedError(); do the same.
      const shown = translateFeedError(deriveAisFeedError(payload, 0));
      assert.equal(shown, spanish, `status ${payload.status}`);
    }
  } finally {
    setLocale('en');
  }
});

// [payload, English data, the UI-language text the chip shows]
const CASES = [
  [
    { status: 'auth-failed' },
    'API key rejected — check AISSTREAM_API_KEY',
    () => t('API key rejected — check AISSTREAM_API_KEY'),
  ],
  [
    { status: 'stale', silentForMs: 90000 },
    'feed silent 90s — no AIS data',
    () => t('feed silent {seconds}s — no AIS data', { seconds: 90 }),
  ],
  [
    { status: 'stale' },
    'feed silent — no AIS data',
    () => t('feed silent — no AIS data'),
  ],
  [
    { status: 'down', reconnectAttempt: 3 },
    'feed down — retrying slowly (attempt 3)',
    () => t('feed down — retrying slowly (attempt {attempt})', { attempt: 3 }),
  ],
  [
    { status: 'down' },
    'feed down — retrying slowly',
    () => t('feed down — retrying slowly'),
  ],
  [
    { status: 'reconnecting', reconnectAttempt: 2 },
    'reconnecting to feed… (attempt 2)',
    () => t('reconnecting to feed… (attempt {attempt})', { attempt: 2 }),
  ],
  [
    { status: 'reconnecting' },
    'reconnecting to feed…',
    () => t('reconnecting to feed…'),
  ],
  [
    { status: 'live', lastMessageAt: 5 },
    'awaiting usable AIS positions…',
    () => t('awaiting usable AIS positions…'),
  ],
  [
    { status: 'live', lastMessageAt: null },
    'awaiting first AIS message…',
    () => t('awaiting first AIS message…'),
  ],
  [
    { status: 'missing-key' },
    'AISSTREAM_API_KEY not set',
    () => t('AISSTREAM_API_KEY not set'),
  ],
  [{ status: 'closed' }, 'feed disconnected', () => t('feed disconnected')],
  [
    { status: 'weird-state', error: 'something specific' },
    'feed unavailable (something specific)',
    () => `${t('feed unavailable')} (something specific)`,
  ],
];

for (const locale of ['es', 'ru', 'zh-CN']) {
  test(`${locale}: AIS feed errors are English data, shown translated`, () => {
    setLocale(locale);
    try {
      for (const [payload, english, shown] of CASES) {
        const data = deriveAisFeedError(payload, 0);
        assert.equal(data, english, `${payload.status}: data stays English`);
        const presented = translateFeedError(data);
        assert.equal(presented, shown(), `${payload.status}: shown text`);
        assert.notEqual(presented, english, `${payload.status}: untranslated`);
      }
      // A snapshot with no status and no usable row still says why, in English.
      const { error } = classifyAisFeedSnapshot({ rows: [] });
      assert.equal(error, 'awaiting usable AIS positions…');
      assert.equal(
        translateFeedError(error),
        t('awaiting usable AIS positions…'),
      );
    } finally {
      setLocale('en');
    }
  });
}
