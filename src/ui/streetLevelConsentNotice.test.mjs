// src/ui/streetLevelConsentNotice.test.mjs — the Street View notice an
// embedded page shows over the globe while Google waits for the viewer's
// permission (StreetLevelConsentNotice.vue), over happy-dom.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { useStreetLevelStore } from './stores/streetLevel.js';
import StreetLevelConsentNotice from './views/panels/StreetLevelConsentNotice.vue';
import {
  configureExternalMedia,
  externalMediaAllowed,
} from '../privacy/externalMedia.js';
import { fakeExternalMediaHost } from '../testSupport/fakeExternalMediaHost.mjs';

const settle = async () => {
  await nextTick();
  await nextTick();
};

function fixture(t) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(StreetLevelConsentNotice).use(pinia);
  app.mount(host);
  t.after(() => app.unmount());
  const store = useStreetLevelStore(pinia);
  const publish = async (view) => {
    store.publish(view);
    await settle();
  };
  return { $: (id) => document.getElementById(id), publish };
}

test('the Street View notice shows while Google waits and Load allows it', async (t) => {
  t.after(configureExternalMedia(fakeExternalMediaHost().policy));
  const { $, publish } = fixture(t);
  await publish({ consent: { provider: 'google', text: '', always: true } });
  const notice = document.querySelector(
    '.sl-embed-consent .external-media-notice',
  );
  assert.ok(notice, 'the notice shows');
  assert.equal(notice.dataset.provider, 'google');
  assert.equal(
    notice.querySelector('p').textContent,
    'Street View is from Google. Loading it lets Google set cookies.',
  );
  assert.ok($('sl-embed-consent-always'));
  $('sl-embed-consent-load').click();
  await settle();
  assert.equal(externalMediaAllowed('google'), true);
  await publish({ consent: null });
  assert.ok(!document.querySelector('.sl-embed-consent'), 'the notice goes');
});

test('a host that cannot remember gets Load alone on the Street View notice', async (t) => {
  t.after(configureExternalMedia({ allowed: () => false }));
  const { $, publish } = fixture(t);
  await publish({ consent: { provider: 'google', text: '', always: false } });
  assert.ok($('sl-embed-consent-load'));
  // A failing assert.equal on an element would print happy-dom's whole tree.
  assert.ok(!$('sl-embed-consent-always'), 'no Always allow');
});
