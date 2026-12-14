// src/ui/views/panels/RecentImageryRunPanel.test.mjs — Recent Imagery's run
// in Context ▸ Runs: the readout moves into its host, which holds nothing
// else (the readout folds its hint and details under its own Details).
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import RecentImageryRunPanel from './RecentImageryRunPanel.vue';

test('the run hosts the readout and nothing else: Details is the readout’s own', async (t) => {
  document.body.replaceChildren();
  const app = createApp(RecentImageryRunPanel, {
    run: { runId: 'r1', liveOn: true, status: 'succeeded' },
  });
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  await nextTick();
  const section = document.querySelector('.run-imagery');
  assert.deepEqual(
    [...section.children].map((node) => node.className),
    ['view-context__imagery-host'],
  );
});
