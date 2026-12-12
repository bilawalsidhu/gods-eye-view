// The traffic "SIMULATED — <reason>" text is English data in `error` (what
// voice, the analyst and the HUD summary read) and reads in the UI language
// in the loading label and in the Layers panel (translateFeedError).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale, t, translateKnown } from '../../i18n/index.js';
import { translateFeedError } from '../../ui/statusText.js';
import { createModel } from './model.js';

const { trafficFeedPresentation } = createModel({
  state: {},
  services: {},
  parts: {},
  source: {},
});

for (const locale of ['es', 'ru', 'zh-CN']) {
  test(`${locale}: traffic "SIMULATED — <reason>" is English data, shown translated`, () => {
    setLocale(locale);
    try {
      for (const reason of [
        'TomTom daily budget reached',
        'TomTom key unavailable',
        'TomTom upstream unreachable',
        'TomTom flow unavailable',
      ]) {
        const degraded = trafficFeedPresentation({
          liveMode: true,
          flowError: reason,
        });
        const shown = t('SIMULATED — {reason}', {
          reason: translateKnown(reason),
        });
        assert.equal(degraded.error, `SIMULATED — ${reason}`);
        assert.equal(degraded.loadingLabel, shown);
        assert.equal(translateFeedError(degraded.error), shown);
        assert.ok(!shown.startsWith('SIMULATED'), `still English: ${shown}`);
      }
    } finally {
      setLocale('en');
    }
  });
}
