// src/ui/views/panels/RecentImageryRunPanel.test.mjs — Recent Imagery's run
// in Context ▸ Runs: the readout moves into its host; the hint and details
// fold under one button at the foot.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import RecentImageryRunPanel from './RecentImageryRunPanel.vue';

test('the hint and details fold under Details, at the foot of the run', async (t) => {
  document.body.replaceChildren();
  const app = createApp(RecentImageryRunPanel, {
    run: { runId: 'r1', liveOn: true, status: 'succeeded' },
  });
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  await nextTick();
  const section = document.querySelector('.run-imagery');
  const fold = section.lastElementChild;
  assert.equal(fold.classList.contains('view-context__imagery-more'), true);
  assert.equal(fold.textContent.trim().startsWith('Details'), true);
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  fold.click();
  await nextTick();
  assert.equal(section.classList.contains('is-open'), true);
});
