// The AIS degradation chip reads in the UI language.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../i18n/index.js';
import { translateFeedError } from '../ui/statusText.js';
import aisLiveVesselsLayer from './aisLiveVessels.js';

const { deriveAisFeedError } = aisLiveVesselsLayer.testing.parts.queries;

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
