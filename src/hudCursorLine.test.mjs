// The Intel HUD's cursor line: the ground point under the mouse.
import './testSupport/stubMgrs.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hudReadouts } from './testSupport/hudReadouts.mjs';
import { fakeCameraPort } from './testSupport/fakeCameraPort.mjs';

const { IntelHUD } = await import('./hud.js');
const { CURSOR_LINE_BLANK } = await import('./hudCursor.js');

test('the cursor line shows the point under the mouse, and keeps its width without one', () => {
  const views = [];
  const { elements, publish } = hudReadouts();
  const hud = new IntelHUD(
    {},
    {
      publish: (view) => {
        views.push(view);
        publish(view);
      },
      camera: fakeCameraPort().port,
    },
  );
  const line = () => elements.get('hud-cursor').textContent;
  try {
    assert.equal(
      line(),
      CURSOR_LINE_BLANK,
      'before the mouse is over the ground',
    );
    assert.equal(views.at(-1).cursorOn, false);
    hud.setCursor({ lat: 30.262134, lon: -97.748006 });
    assert.equal(line(), 'CURSOR 30.26213, -97.74801\u00a0\u00a0');
    assert.equal(views.at(-1).cursorOn, true);
    assert.equal(line().length, CURSOR_LINE_BLANK.length);
    hud.setCursor(null);
    assert.equal(line(), CURSOR_LINE_BLANK);
    assert.equal(views.at(-1).cursorOn, false);
  } finally {
    hud.destroy();
  }
});
