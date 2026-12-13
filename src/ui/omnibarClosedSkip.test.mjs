// src/ui/omnibarClosedSkip.test.mjs — a closed/blurred Omnibar must not re-run
// entityCard.search when layerRevision ticks (e.g., Radio volume slider), and
// must recompute immediately when refocused (HAL-1941 P1-1).
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { useEntityCardStore } from './stores/entityCard.js';
import Omnibar from './views/panels/Omnibar.vue';

const settle = async () => {
  await nextTick();
  await nextTick();
};

test('closed Omnibar skips entityCard.search on layerRevision ticks and recomputes when reopened', async (t) => {
  document.body.replaceChildren();
  const pinia = createPinia();
  const entityCard = useEntityCardStore(pinia);
  let searchCalls = 0;
  entityCard.search = (query) => {
    searchCalls += 1;
    return [
      {
        key: `fires:${query}`,
        layerId: 'fires',
        layerName: 'Fires',
        icon: 'fire',
        title: `Fire ${query}`,
        identity: { layerId: 'fires', id: '1', label: `Fire ${query}` },
      },
    ];
  };

  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp(Omnibar).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    document.body.replaceChildren();
  });

  const input = host.querySelector('input');
  assert.ok(input, 'Omnibar renders its search input');

  // Focus and type a query so the Omnibar has non-empty query text.
  input.dispatchEvent(new FocusEvent('focus'));
  input.value = 'fire';
  input.dispatchEvent(new Event('input'));
  await settle();
  const callsWhileOpen = searchCalls;
  assert.ok(callsWhileOpen >= 1, 'focused Omnibar searches entities');

  // Blur (close) the Omnibar with query text still present.
  input.dispatchEvent(new FocusEvent('blur'));
  await settle();
  const callsAfterBlur = searchCalls;

  // Simulate repeated Radio volume slider ticks bumping layerRevision.
  for (let i = 0; i < 6; i += 1) {
    entityCard.layerRevision += 1;
    await settle();
  }
  assert.equal(
    searchCalls,
    callsAfterBlur,
    'closed Omnibar must not run entityCard.search on layerRevision ticks',
  );

  // Reopening the Omnibar immediately recomputes search results.
  input.dispatchEvent(new FocusEvent('focus'));
  await settle();
  assert.ok(
    searchCalls > callsAfterBlur,
    'reopening the Omnibar recomputes entityCard.search',
  );
});
