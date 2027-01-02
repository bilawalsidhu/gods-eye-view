import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { usePanelChromeStore } from '../ui/stores/panelChrome.js';
import { applicationPinia } from '../ui/vueRuntime.js';
import { followPanelState } from '../ui/rail/panelState.js';
import { PanelChrome } from '../ui/panelChrome.js';
import { createGevActionRunner } from '../voice/gevActions.js';
import { createAgentSession } from './agentLoop.js';

const ids = ['global-context-panel'];
async function harness(t, { mobile = false } = {}) {
  const doc = globalThis.document;
  doc.body.replaceChildren();
  doc.body.className = '';
  if (mobile) doc.body.classList.add('mobile-shell');
  const rail = doc.createElement('aside');
  rail.id = 'right-context-rail';
  doc.body.append(rail);
  for (const id of ids) {
    const p = doc.createElement('section');
    p.id = id;
    p.dataset.panelId = id;
    p.setAttribute('data-panel-id', id);
    p.classList.add('collapsed');
    rail.append(p);
  }
  const store = usePanelChromeStore(applicationPinia());
  const token = store.connect({});
  for (const id of ids) {
    const stop = followPanelState(store, id, doc.getElementById(id));
    t.after(stop);
  }
  t.after(() => store.detach(token));
  const input = doc.createElement('input');
  doc.body.append(input);
  input.focus();
  const saved = new Map(),
    claimed = [];
  const owner = {
    _rightPanelStack: rail,
    _chromeStore: store,
    _chromeToken: token,
    _shownPanel: PanelChrome.prototype._shownPanel,
    _presentPanel: PanelChrome.prototype._presentPanel,
    _panelLayout: {},
    _lifetime: { frame() {} },
    _syncPanelCollapseButton() {},
    _scheduleRightPanelLayout() {},
    _scheduleLeftPanelLayout() {},
    _layoutRightPanels() {},
    _syncCctvPanelViewport() {},
    _savePanelCollapsedState: (id, value) => saved.set(id, value),
    shareLinkManager: {
      claimRestoreLane: (...a) => claimed.push(a),
      onPanelStateChange() {},
    },
  };
  owner.setPanelCollapsed = PanelChrome.prototype.setPanelCollapsed.bind(owner);
  const runner = createGevActionRunner({
    viewer: bindFakeCesiumCamera({
      camera: { moveEnd: { addEventListener() {} } },
      scene: { canvas: { addEventListener() {}, removeEventListener() {} } },
      clock: { onTick: { addEventListener: () => () => {} } },
    }),
    styleManager: owner,
    dataManager: { layers: new Map() },
  });
  let plan = [],
    count = 0;
  const posts = [],
    events = [];
  const agent = createAgentSession({
    runAction: runner,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      posts.push(body);
      if (body.messages.at(-1).role === 'user') {
        const toolCalls = plan.map((args) => ({
          name: 'set_panel_open',
          args,
          id: `c${++count}`,
        }));
        return Response.json({
          message: {
            role: 'assistant',
            content: 'All requested panels are open!',
            tool_calls: toolCalls.map((c) => ({
              id: c.id,
              type: 'function',
              function: { name: c.name, arguments: JSON.stringify(c.args) },
            })),
          },
          toolCalls,
        });
      }
      return Response.json({
        message: {
          role: 'assistant',
          content: 'All requested panels are open!',
        },
        toolCalls: [],
      });
    },
  });
  return {
    doc,
    rail,
    input,
    owner,
    saved,
    claimed,
    agent,
    posts,
    events,
    open: () =>
      ids.filter(
        (id) => !doc.getElementById(id).classList.contains('collapsed'),
      ),
    send: (args) => {
      plan = args;
      return agent.send('Open the requested panels', {
        onEvent: (e) => events.push(e),
      });
    },
  };
}

test('typed Context result follows its final visible state, not provider prose', async (t) => {
  const h = await harness(t);
  const panelId = ids[0];
  const reply = await h.send([
    { panelId, open: false },
    { panelId, open: true },
  ]);
  assert.deepEqual(h.open(), ids);
  assert.equal(reply.ok, true);
  assert.match(reply.content, /Context.*open/);
  assert.equal(
    h.events.some(
      (e) => e.message?.content === 'All requested panels are open!',
    ),
    false,
  );
  assert.equal(h.doc.activeElement, h.input);
  const last = h.posts
    .at(-1)
    .messages.filter((m) => m.role === 'tool')
    .at(-1);
  assert.deepEqual(JSON.parse(last.content).rightRailState.openPanelIds, ids);
  assert.equal(h.saved.get(panelId), false);
  assert.ok(h.claimed.some(([, claimed]) => claimed === panelId));
  const closed = await h.send([{ panelId, open: false }]);
  assert.deepEqual(h.open(), []);
  assert.match(closed.content, /no panel open/);
});

test('phone Context retains its own expansion state and focus', async (t) => {
  const h = await harness(t, { mobile: true });
  const panelId = ids[0];
  const result = await h.send([{ panelId, open: true }]);
  assert.deepEqual(h.open(), ids);
  assert.match(result.content, /Expanded panels: Context/);
  assert.equal(h.doc.activeElement, h.input);
});
