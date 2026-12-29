import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPinia } from 'pinia';
import { createVoiceControl } from '../control.js';
import { useVoiceStore } from '../../ui/stores/voice.js';
import {
  createContextCardOpener,
  useEntityCardStore,
} from '../../ui/stores/entityCard.js';
import { applicationPinia } from '../../ui/vueRuntime.js';
import { createGevActionRunner } from '../gevActions.js';
import { createVoiceCommands as bind } from '../sessionCommands.js';
import { createVoiceCommands as compose } from '../commands.js';
import { createProviderCommands } from '../providerCommands.js';
import { attachVoiceResult } from '../speech.js';
import { createVoicePanelHost } from './host.js';
import { createTestVoiceUi } from '../../testSupport/voiceUi.mjs';
import { mountVoiceView } from '../../testSupport/voiceView.mjs';
import {
  ASSISTANT_SHEET_MEDIA_QUERY,
  MOBILE_SHELL_MEDIA_QUERY,
} from '../../ui/panelRailGeometry.js';

const $ = (selector) => globalThis.document.querySelector(selector);
const exists = (selector) => $(selector) !== null;
const active = () => globalThis.document.activeElement?.id ?? null;
const key = (node, name) =>
  node.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: name,
      bubbles: true,
      cancelable: true,
    }),
  );

function controlledClock() {
  let now = 0,
    next = 0;
  const tasks = new Map();
  return {
    now: () => now,
    setTimer(fn, ms) {
      const id = ++next;
      tasks.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimer: (id) => tasks.delete(id),
    advance(ms) {
      now += ms;
      for (const [id, task] of [...tasks])
        if (task.at <= now && tasks.delete(id)) task.fn();
    },
  };
}

// The custom inactivity minutes, then the select's Custom choice.
function chooseCustomTimeout(ui, minutes) {
  ui.update('preferences', { timeoutMinutes: minutes });
  ui.emit('timeout-select', 'custom');
}

function factory(instances, { stopError = null, native = false } = {}) {
  return (hooks) => {
    const input = {
      pushToTalkKeyHeld: false,
      setMicrophoneEnabled() {},
      releasePushToTalkKey() {
        this.pushToTalkKeyHeld = false;
      },
      resetSession() {},
    };
    const controller = native
      ? {
          input,
          _input: input,
          _turns: { observeSpeech() {} },
          status: 'idle',
          dc: null,
          sendTextCommand(text) {
            if (!text) return false;
            hooks.emit({
              type: 'pointer',
              pointer: { kind: 'here', label: 'Typed target' },
            });
          },
          createAudio(options) {
            this.audioCallbacks = options;
            return {
              pending: false,
              play() {},
              clearPlayback() {},
              close() {},
            };
          },
          handleMessage() {},
          userActivityOpen: false,
          pendingTools: 0,
          isActive: () => true,
        }
      : {};
    const adapter = {
      controller,
      capabilities: { pushToTalk: true },
      starts: 0,
      stops: 0,
      bindControls() {},
      start() {
        this.starts++;
        if (native) {
          hooks.emit({ type: 'state', state: 'connecting' });
          controller.audio = controller.createAudio({ pushToTalk: false });
          hooks.emit({ type: 'state', state: 'connecting' });
          // Native open-mic startup marks presentation pending before speech.
          controller.userTurnPending = true;
        }
        hooks.emit({ type: 'state', state: 'listening' });
      },
      stop() {
        this.stops++;
        if (stopError) throw stopError;
      },
      sendText: () => false,
      sendMapEvent() {},
      getStartOptions: () => ({ pushToTalk: false }),
      hooks,
      input,
    };
    instances.push(adapter);
    return adapter;
  };
}
// With `view`, the real VoiceControl renders the control from its store.
function mounted(t, options = {}) {
  const view = options.view ? mountVoiceView(t) : null;
  const pinia = view?.pinia ?? createPinia();
  const clock = controlledClock();
  const host = createVoicePanelHost({
    storage: options.storage ?? null,
    clock,
    readCockpitState: options.readCockpitState,
  });
  const instances = [];
  const commands = bind({
    runner: options.runner ?? (async () => ({ ok: true })),
    dataManager: { layers: new Map() },
    annotations: options.annotations ?? null,
    createSession: factory(instances, options),
    createControl: (control) => createTestVoiceUi({ ...control, pinia }),
    panelHost: host,
    styleManager: options.styleManager ?? null,
    contextCard: createContextCardOpener(applicationPinia()),
    nativePanelProvider: options.native
      ? (options.nativeProvider ?? 'gemini')
      : null,
  });
  t.after(() => {
    try {
      commands.session.destroy();
    } catch {}
    host.destroy();
  });
  return {
    clock,
    host,
    instances,
    commands,
    ui: commands.ui,
    settle: view?.settle,
  };
}

test('actual control default remains opt-out; panel markup has unique controlled panes and an outside alert', async (t) => {
  const view = mountVoiceView(t);
  const store = useVoiceStore(view.pinia);
  const baseline = createVoiceControl({ store });
  t.after(() => baseline.remove());
  assert.equal(baseline.panel, false);
  await view.settle();
  assert.equal(exists('#gev-voice-control'), true);
  assert.equal(exists('#gev-voice-panel'), false);
  const ui = createVoiceControl({ panel: true, store });
  t.after(() => ui.remove());
  await view.settle();
  const panel = $('#gev-voice-panel');
  assert.equal(panel !== null, true);
  assert.equal(
    $('#gev-voice-settings-button').getAttribute('aria-controls'),
    panel.id,
  );
  for (const [tab, pane] of [
    ['#gev-voice-preview-tab', 'gev-voice-preview-panel'],
    ['#gev-voice-settings-tab', 'gev-voice-settings-panel'],
  ]) {
    assert.equal($(tab).getAttribute('aria-controls'), pane);
    assert.equal(exists(`#${pane}`), true);
  }
  assert.equal(
    $('#gev-voice-preview-panel').contains($('#gev-voice-card')),
    true,
  );
  const tray = $('#gev-voice-control .gev-voice-error-tray');
  assert.equal(tray !== null, true);
  assert.equal(panel.contains(tray), false);
  assert.equal(
    $('#gev-voice-control').querySelectorAll('#gev-voice-card').length,
    1,
  );
});

test('actual binder/card has launcher toggle, Settings tab toggle, focus and disabled Preview', async (t) => {
  const { ui, commands, settle } = mounted(t, { view: true });
  await settle();
  $('#gev-voice-settings-button').click();
  assert.equal(commands.voicePanel.snapshot().settingsOpen, true);
  $('#gev-voice-settings-button').click();
  assert.equal(commands.voicePanel.snapshot().panelOpen, false);
  await settle();
  $('#gev-voice-settings-tab').click();
  key($('#gev-voice-settings-tab'), 'End');
  assert.equal(commands.voicePanel.snapshot().settingsOpen, true);
  // Preview has no visible tab, so the Settings tab toggles back to it.
  $('#gev-voice-settings-tab').click();
  assert.equal(commands.voicePanel.snapshot().view, 'preview');
  commands.voicePanel.select('preview');
  commands.voiceCard.handle({
    type: 'transcript',
    role: 'assistant',
    final: true,
    text: 'A visible reply',
  });
  await settle();
  const dismiss = $('#gev-voice-card-dismiss');
  dismiss.focus();
  dismiss.click();
  await settle();
  assert.equal(ui.state.card.visible, false);
  assert.equal($('#gev-voice-card').hidden, true);
  assert.equal(commands.voicePanel.snapshot().panelOpen, true);
  assert.equal(active(), 'gev-voice-preview-tab');
  key(globalThis.document.activeElement, 'Escape');
  assert.equal(commands.voicePanel.snapshot().panelOpen, false);
  commands.voicePanel.select('settings');
  ui.emit('preview-change', false);
  commands.voicePanel.select('preview');
  commands.voiceCard.handle({
    type: 'transcript',
    role: 'assistant',
    final: true,
    text: 'A hidden reply',
  });
  assert.equal(ui.state.card.visible, false);
  assert.equal(ui.state.previewEmpty.text, 'Preview is off.');
  await settle();
  $('#gev-voice-preview-tab').focus();
  key(globalThis.document.activeElement, 'Escape');
  await settle();
  assert.equal(active(), 'gev-chat-button');
  commands.voiceCard.handle({
    type: 'transcript',
    role: 'assistant',
    final: true,
    text: 'Later reply',
  });
  assert.equal(commands.voicePanel.snapshot().panelOpen, false);
});

test('actual facade remount keeps failed-save live preferences/view and manual close, with no restore writes or focus theft', async (t) => {
  const view = mountVoiceView(t);
  const writes = [];
  const storage = {
    getItem: () => null,
    setItem(key, value) {
      writes.push([key, value]);
      throw Error('blocked');
    },
  };
  const host = createVoicePanelHost({ storage });
  const instances = [];
  const commands = createProviderCommands(
    {
      runner: async () => ({}),
      dataManager: { layers: new Map() },
      supportedProviders: ['openai', 'gemini'],
    },
    {
      bind: (options) =>
        bind({
          ...options,
          panelHost: host,
          createControl: (control) =>
            createTestVoiceUi({ ...control, pinia: view.pinia }),
        }),
      factories: { openai: factory(instances), gemini: factory(instances) },
      storage,
    },
  );
  t.after(() => {
    commands.destroy();
    host.destroy();
  });
  const old = commands.ui;
  commands.voicePanel.select('settings');
  old.emit('preview-change', false);
  chooseCustomTimeout(old, '7');
  const preferenceWrites = () =>
    writes.filter(([key]) => key.startsWith('godsEyeView.voice.')).length;
  assert.equal(preferenceWrites(), 2);
  await view.settle();
  const oldRoot = $('#gev-voice-control');
  old.emit('provider-change', 'gemini');
  assert.equal(commands.ui !== old, true);
  await view.settle();
  assert.equal(oldRoot.isConnected, false);
  assert.equal(commands.voicePanel.snapshot().settingsOpen, true);
  assert.deepEqual(commands.getVoicePreferences(), {
    previewEnabled: false,
    minutes: 7,
    previewPersisted: false,
    timeoutPersisted: false,
  });
  assert.equal(commands.ui.state.preferences.previewChecked, false);
  assert.equal(
    $('#gev-voice-preview-enabled').getAttribute('aria-pressed'),
    'false',
  );
  assert.match(commands.ui.state.preferences.timeoutNote, /could not be saved/);
  assert.equal(preferenceWrites(), 2);
  assert.equal(active(), 'gev-voice-provider');
  commands.ui.emit('preview-change', true);
  commands.voicePanel.close();
  await commands.start();
  const retired = instances[1];
  commands.ui.emit('provider-change', 'openai');
  await commands.start();
  assert.equal(commands.session.isActive(), true);
  retired.hooks.emit({
    type: 'transcript',
    role: 'assistant',
    text: 'Retired output',
    final: true,
  });
  const emit = instances[2].hooks.emit;
  emit({
    type: 'transcript',
    role: 'assistant',
    text: 'Current output after remount',
    final: true,
  });
  assert.equal(commands.voicePanel.snapshot().panelOpen, false);
  emit({ type: 'interruption', reason: 'user-speech' });
  emit({
    type: 'transcript',
    role: 'assistant',
    text: 'Reply after genuine input',
    final: true,
  });
  assert.equal(commands.voicePanel.snapshot().previewVisible, true);
});

test('explicit successful mic Stop closes; failed Stop idle and startup error do not', async (t) => {
  const good = mounted(t);
  await good.commands.session.start();
  good.commands.voicePanel.select('settings');
  good.ui.emit('button');
  assert.equal(good.commands.voicePanel.snapshot().panelOpen, false);
  const error = Error('stop failed');
  const bad = mounted(t, { stopError: error });
  await bad.commands.session.start();
  bad.commands.voicePanel.select('settings');
  assert.throws(
    () => bad.ui.emit('button'),
    (value) => value === error,
  );
  assert.equal(bad.commands.session.state, 'idle');
  assert.equal(bad.commands.voicePanel.snapshot().settingsOpen, true);
  bad.instances[0].hooks.emit({
    type: 'state',
    state: 'error',
    detail: 'startup failed',
  });
  assert.equal(bad.commands.voicePanel.snapshot().settingsOpen, true);
});

test('reentrant manual choice/new start during Stop cannot close the successor choice', async (t) => {
  const f = mounted(t);
  await f.commands.session.start();
  f.commands.voicePanel.select('settings');
  const unsubscribe = f.commands.session.subscribe((event) => {
    if (event.type === 'state' && event.state === 'idle')
      f.commands.voicePanel.select('preview');
  });
  f.ui.emit('button');
  assert.equal(f.commands.voicePanel.snapshot().panelOpen, true);
  assert.equal(f.commands.voicePanel.snapshot().view, 'preview');
  unsubscribe();
});

test('integrated inactivity rechecks held PTT at expiry, then normal stop closes on later quiet expiry', async (t) => {
  const f = mounted(t, { native: true });
  await f.commands.session.start();
  f.commands.voicePanel.select('settings');
  chooseCustomTimeout(f.ui, '1');
  f.instances[0].input.pushToTalkKeyHeld = true;
  f.clock.advance(60000);
  assert.equal(f.instances[0].stops, 0);
  f.instances[0].input.releasePushToTalkKey();
  f.clock.advance(60000);
  assert.equal(f.instances[0].stops, 1);
  assert.equal(f.commands.voicePanel.snapshot().panelOpen, false);
});

test('None cancels integrated app timer and unknown custom hosts never guess expiry', async (t) => {
  const native = mounted(t, { native: true });
  await native.commands.session.start();
  native.ui.emit('timeout-select', '0');
  native.clock.advance(600000);
  assert.equal(native.instances[0].stops, 0);
  assert.equal(native.commands.getVoicePreferences().minutes, 0);
  const unknown = mounted(t);
  await unknown.commands.session.start();
  unknown.clock.advance(600000);
  assert.equal(unknown.instances[0].stops, 0);
  assert.match(unknown.ui.state.preferences.timeoutStatus, /unavailable/);
});

test('transient native OpenAI response activity does not announce connection unavailability', async (t) => {
  const f = mounted(t, { native: true, nativeProvider: 'openai' });
  await f.commands.session.start();
  chooseCustomTimeout(f.ui, '1');
  f.instances[0].controller._turns.observeSpeech({ type: 'response.created' });
  assert.equal(f.ui.state.preferences.timeoutStatus, '');
  f.clock.advance(60000);
  assert.equal(f.instances[0].stops, 0, 'unknown output still prevents expiry');
  f.instances[0].controller._turns.observeSpeech({
    type: 'output_audio_buffer.cleared',
  });
  f.clock.advance(60000);
  assert.equal(f.instances[0].stops, 1, 'known quiet output permits expiry');
});

test('native factory with custom controller remains uninstrumented despite panel opt-in', (t) => {
  let inspected = 0;
  const commands = compose({
    panel: true,
    panelStorage: null,
    runner: async () => ({}),
    dataManager: { layers: new Map() },
    createController: (options) => ({
      ui: options.ui,
      get _turns() {
        inspected++;
        throw Error('custom internal getter');
      },
      start() {},
      stop() {},
      sendTextCommand() {},
      notifyMapEvent() {},
      syncCostUi() {},
      bindPushToTalkShortcut() {},
      toggleVoiceTier() {},
    }),
  });
  t.after(() => commands.session.destroy());
  assert.equal(inspected, 0);
  assert.equal(commands.getVoicePanelState().activity.known, false);
  assert.equal(inspected, 0);
});

test('native connecting phases retain output observation; idle starts before first speech and waits for drain', async (t) => {
  const f = mounted(t, { native: true });
  await f.commands.session.start();
  const adapter = f.instances[0];
  const controller = adapter.controller;
  assert.equal(
    f.commands.getVoicePanelState().inactivity.eligible,
    true,
    'open microphone presentation-pending is not admitted speech',
  );
  controller.audio.pending = true;
  controller.handleMessage({});
  f.clock.advance(300000);
  assert.equal(adapter.stops, 0);
  assert.equal(f.commands.getVoicePanelState().activity.outputBusy, true);
  controller.audio.pending = false;
  controller.audioCallbacks.onDrain();
  f.clock.advance(300000);
  assert.equal(adapter.stops, 1);
});

test('a failed typed turn keeps follow-up memory; a stop or voice error clears it', async (t) => {
  let resets = 0;
  const runner = async () => ({ ok: true });
  runner.resetConversation = () => resets++;
  const f = mounted(t, { runner });
  const adapter = f.instances[0];
  adapter.getStartOptions = () => ({ textOnly: true });
  await f.commands.session.start({ textOnly: true });
  adapter.hooks.emit({ type: 'state', state: 'error', detail: 'Busy' });
  assert.equal(resets, 0, 'the typed conversation continues');
  f.commands.session.stop();
  assert.equal(resets, 1);
  adapter.getStartOptions = () => ({});
  await f.commands.session.start();
  adapter.hooks.emit({ type: 'state', state: 'error', detail: 'Lost' });
  assert.equal(resets, 2);
});

test('the voice inactivity timeout never ends a typed chat session', async (t) => {
  const f = mounted(t, { native: true });
  const adapter = f.instances[0];
  adapter.getStartOptions = () => ({ textOnly: true });
  await f.commands.session.start({ textOnly: true });
  adapter.controller.handleMessage({});
  f.clock.advance(600000);
  assert.equal(adapter.stops, 0);
  assert.equal(f.commands.session.isActive(), true);
  // A quiet voice session started afterwards still times out.
  f.commands.session.stop();
  const stops = adapter.stops;
  adapter.getStartOptions = () => ({});
  await f.commands.session.start();
  adapter.controller.handleMessage({});
  f.clock.advance(600000);
  assert.equal(adapter.stops, stops + 1);
});

async function directActions(
  t,
  {
    storage = null,
    delayExit = false,
    exposePanel = true,
    typed = false,
    view = false,
  } = {},
) {
  let f, releaseExit;
  const state = { active: true, exits: 0, visual: [] };
  const styleManager = {
    getCockpitState: () => ({ active: state.active }),
    controlCockpit(action) {
      assert.equal(action, 'exit');
      state.exits++;
      state.active = false;
      const result = { ok: true, state: { active: false } };
      return delayExit
        ? new Promise((resolve) => {
            releaseExit = () => resolve(result);
          })
        : result;
    },
    setPanelCollapsed(...args) {
      state.visual.push(args);
    },
  };
  const runner = createGevActionRunner({
    viewer: {
      clock: { onTick: { addEventListener: () => () => {} } },
      canvas: { addEventListener() {}, removeEventListener() {} },
      scene: { canvas: { addEventListener() {}, removeEventListener() {} } },
      camera: { moveEnd: { addEventListener() {} } },
    },
    styleManager,
    dataManager: { layers: new Map(), getAll: () => [] },
    readVoicePanelOperation: () =>
      exposePanel ? f?.commands.captureVoicePanelOperation() : undefined,
  });
  f = mounted(t, { native: true, runner, storage, view });
  // A typed chat session starts from chat's first send instead.
  if (typed) {
    const adapter = f.instances[0];
    adapter.getStartOptions = () => ({ textOnly: true });
    adapter.sendText = () => true;
  } else await f.commands.session.start();
  return {
    ...f,
    runner,
    state,
    run: f.instances[0].hooks.runAction,
    releaseExit: () => releaseExit(),
  };
}

test('actual runner applies exact timeout directly and reports live-unsaved truth, invalid/cancelled attempts stay inert', async (t) => {
  const f = await directActions(t);
  const result = await f.run('set_voice_inactivity_timeout', { minutes: 7 });
  assert.equal(result.applied, true);
  assert.equal(result.persisted, false);
  assert.equal(result.minutes, 7);
  assert.match(result.say, /could not be saved/);
  assert.equal(f.commands.getVoicePreferences().minutes, 7);
  const invalid = await f.run('set_voice_inactivity_timeout', { minutes: 7.5 });
  assert.equal(invalid.applied, false);
  assert.equal(f.commands.getVoicePreferences().minutes, 7);
  const abort = new AbortController();
  abort.abort();
  const cancelled = await f.runner(
    'set_voice_inactivity_timeout',
    { minutes: 2 },
    { signal: abort.signal },
  );
  assert.equal(cancelled.cancelled, true);
  assert.equal(f.commands.getVoicePreferences().minutes, 7);
  const operation = f.commands.captureVoicePanelOperation();
  f.commands.session.stop();
  assert.equal(operation.setMinutes(2).cancelled, true);
});

test('named voice settings exits Cockpit directly; Preview stays disabled and visual presets stay separate from Scenes', async (t) => {
  const f = await directActions(t);
  const result = await f.run('set_panel_open', {
    panelId: 'voice-settings',
    open: true,
  });
  assert.equal(f.state.exits, 1);
  assert.equal(result.settingsOpen, true);
  f.ui.emit('preview-change', false);
  const preview = await f.run('set_panel_open', {
    panelId: 'voice control',
    open: true,
  });
  assert.equal(preview.view, 'preview');
  assert.equal(preview.previewEnabled, false);
  assert.equal(f.commands.getVoicePreferences().previewEnabled, false);
  for (const panelId of [
    'visual styles',
    'visual preset',
    'visual presets',
    'scenes',
  ])
    await f.run('set_panel_open', { panelId, open: true });
  assert.equal(f.state.exits, 1);
  assert.deepEqual(
    f.state.visual.map(([id]) => id),
    ['pp-toggles', 'pp-toggles', 'pp-toggles', 'scene-panel'],
  );
  await assert.rejects(
    () => f.run('set_panel_open', { panelId: 'settings', open: true }),
    /Unknown panel: settings/,
  );
  assert.equal(
    f.state.visual.length,
    4,
    'an unnamed settings target never guesses a panel',
  );
});

for (const minimized of [false, true])
  test(`an explicit voice panel request from ${minimized ? 'minimized ' : ''}typed chat shows the panel and keeps the chat`, async (t) => {
    const f = await directActions(t, { typed: true });
    const adapter = f.instances[0];
    f.ui.emit('chat-button');
    f.ui.emit('chat-input', 'Fly to Tokyo');
    f.ui.emit('chat-submit');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(f.ui.state.chat.busy, true, 'the typed turn is running');
    if (minimized) f.ui.emit('chat-minimize');
    assert.equal(f.ui.state.root.chatOpen, true);
    for (const [panelId, view] of [
      ['voice-settings', 'settings'],
      ['voice-preview', 'preview'],
    ]) {
      const result = await f.run('set_panel_open', { panelId, open: true });
      assert.equal(result.ok, true);
      // `[data-chat-open='true'] .gev-voice-panel` is display:none.
      assert.equal(f.ui.state.root.chatOpen, false, panelId);
      assert.equal(f.ui.state.chat.open, false);
      assert.equal(f.ui.state.voicePanel.hidden, false);
      assert.equal(f.ui.state.voicePanel.view, view);
    }
    assert.equal(adapter.stops, 0, 'the typed session continues');
    assert.equal(f.commands.session.isActive(), true);
    assert.equal(f.ui.state.chat.busy, true, 'the turn is not cancelled');
    adapter.hooks.emit({
      type: 'transcript',
      role: 'assistant',
      text: 'Flying to Tokyo.',
      final: true,
      itemId: 'reply',
    });
    adapter.hooks.emit({ type: 'completion', status: 'completed' });
    assert.equal(f.ui.state.chat.busy, false);
    f.ui.emit('chat-button');
    assert.equal(f.ui.state.root.chatOpen, true);
    assert.equal(f.ui.state.voicePanel.hidden, true);
    assert.deepEqual(
      f.ui.chatMessages.map(({ role }) => role),
      ['user', 'assistant'],
      'reopened chat shows the whole conversation',
    );
    assert.equal(f.ui.chatMessages[0].text, 'Fly to Tokyo');
    assert.equal(adapter.stops, 0);
  });

for (const [panelId, target] of [
  ['voice-settings', 'gev-voice-settings-tab'],
  ['voice-preview', 'gev-voice-preview-tab'],
])
  test(`${panelId} asked for from the chat composer takes focus with it`, async (t) => {
    const f = await directActions(t, { typed: true, view: true });
    await f.settle();
    $('#gev-chat-button').click();
    await f.commands.session.start({ textOnly: true });
    await f.settle();
    $('#gev-chat-input').focus();
    assert.equal(active(), 'gev-chat-input');
    const result = await f.run('set_panel_open', { panelId, open: true });
    assert.equal(result.ok, true);
    await f.settle();
    assert.equal($('#gev-chat-panel').hidden, true);
    assert.equal(active(), target);
    assert.equal(f.ui.visible('voicePanel'), true);
  });

test('a voice panel asked for from chat leaves unrelated focus alone', async (t) => {
  const f = await directActions(t, { typed: true, view: true });
  await f.settle();
  $('#gev-chat-button').click();
  await f.commands.session.start({ textOnly: true });
  await f.settle();
  const elsewhere = globalThis.document.body.appendChild(
    globalThis.document.createElement('button'),
  );
  elsewhere.id = 'elsewhere';
  t.after(() => elsewhere.remove());
  elsewhere.focus();
  await f.run('set_panel_open', { panelId: 'voice-settings', open: true });
  await f.settle();
  assert.equal($('#gev-chat-panel').hidden, true);
  assert.equal(active(), 'elsewhere');
});

test('canonical exit reveals requested voice UI; newer manual choice or Stop defeats pending reveal', async (t) => {
  const f = await directActions(t, { delayExit: true });
  const pending = f.run('control_cockpit', {
    action: 'exit',
    voicePanel: 'settings',
  });
  f.commands.voicePanel.select('preview');
  f.releaseExit();
  const result = await pending;
  assert.equal(result.cancelled, true);
  assert.equal(f.state.active, false);
  assert.equal(result.exit.ok, true);
  assert.equal(result.cockpitExited, true);
  assert.match(result.say, /Cockpit exited/);
  assert.equal(f.commands.voicePanel.snapshot().view, 'preview');
  f.state.active = true;
  const alias = f.run('control_cockpit', {
    action: 'leave cockpit',
    voicePanel: 'settings',
  });
  f.releaseExit();
  assert.equal((await alias).settingsOpen, true);
  f.commands.voicePanel.select('preview');
  f.state.active = true;
  const stopped = f.run('control_cockpit', {
    action: 'quit cockpit',
    voicePanel: 'settings',
  });
  f.commands.session.stop();
  f.releaseExit();
  await assert.rejects(stopped, { name: 'AbortError' });
  assert.equal(f.commands.voicePanel.snapshot().view, 'preview');
});

test('unavailable host refuses direct voice operations before Cockpit or preference effects', async (t) => {
  const f = await directActions(t, { exposePanel: false });
  const timeout = await f.run('set_voice_inactivity_timeout', { minutes: 1 });
  assert.equal(timeout.unavailable, true);
  assert.equal(timeout.applied, false);
  const panel = await f.run('set_panel_open', {
    panelId: 'voice-settings',
    open: true,
  });
  assert.equal(panel.unavailable, true);
  assert.equal(f.state.exits, 0);
  assert.equal(f.commands.getVoicePreferences().minutes, 5);
});

test('voice timeout change preserves a pending voice reveal', async (t) => {
  const f = await directActions(t, { delayExit: true });
  const pending = f.run('control_cockpit', {
    action: 'exit',
    voicePanel: 'settings',
  });
  const timeout = await f.run('set_voice_inactivity_timeout', { minutes: 0 });
  assert.equal(timeout.minutes, 0);
  assert.equal(timeout.applied, true);
  f.releaseExit();
  const result = await pending;
  assert.equal(result.settingsOpen, true);
  assert.equal(f.commands.getVoicePreferences().minutes, 0);
});

test('active provider output reveals Preview after done; manual choice wins until genuine input, replays change nothing', async (t) => {
  const f = mounted(t, { native: true, nativeProvider: 'openai', view: true });
  await f.commands.session.start();
  const emit = f.instances[0].hooks.emit;
  const reply = (text, responseId = 'r1', extra = {}) =>
    emit({
      type: 'transcript',
      role: 'assistant',
      text,
      responseId,
      final: true,
      ...extra,
    });
  emit({ type: 'completion', responseId: 'r1' });
  reply('Late answer');
  assert.equal(f.commands.voicePanel.snapshot().panelOpen, true);
  const shown = f.commands.voiceCard.state;
  reply('Late answer');
  reply('Late', 'r1', { final: false });
  assert.equal(f.commands.voiceCard.state, shown);
  // The panel's card keeps its reply; it has no idle deadline.
  assert.equal(f.commands.voiceCard.hideTimer, null);
  assert.equal(f.commands.voiceCard.state.assistant, 'Late answer');
  f.commands.voicePanel.close();
  emit({
    type: 'transcript',
    role: 'user',
    text: 'advisory caption',
    final: false,
  });
  f.commands.voiceCard.handle({ type: 'dismiss' });
  const advisory = f.commands.voiceCard.state.user;
  emit({
    type: 'interruption',
    reason: 'user-speech',
    preserveAdvisoryCaption: true,
  });
  assert.equal(f.commands.voiceCard.state.dismissed, true);
  assert.equal(f.commands.voiceCard.state.user, advisory);
  reply('Older reply', 'r2');
  assert.equal(f.commands.voicePanel.snapshot().panelOpen, false);
  emit({ type: 'interruption', reason: 'user-speech' });
  reply('A reply with no newest-request attribution', 'older-id');
  assert.equal(f.commands.voicePanel.snapshot().panelOpen, true);
  f.commands.voicePanel.select('settings');
  reply('Another reply', 'r3');
  assert.equal(f.commands.voicePanel.snapshot().settingsOpen, true);
  f.commands.voicePanel.close();
  f.commands.voiceCard.handle({ type: 'dismiss' });
  f.commands.sendTextCommand('Show the typed target');
  reply('Typed reply', 'typed-id');
  assert.equal(f.commands.voicePanel.snapshot().previewVisible, true);
  assert.equal(f.commands.voiceCard.state.dismissed, false);
  assert.equal(f.commands.voiceCard.state.pointer.label, 'Typed target');
  f.commands.session.stop();
  reply('Stopped stale output', 'r4');
  assert.equal(f.commands.voiceCard.state.assistant, null);
  f.commands.session.destroy();
  reply('Disposed stale output', 'r5');
  assert.equal(f.commands.voicePanel.snapshot().panelOpen, false);
});

test('Preview off and actual Cockpit state suppress automatic presentation without enabling preference', async (t) => {
  let cockpit = false;
  const f = mounted(t, {
    native: true,
    view: true,
    readCockpitState: () => ({ active: cockpit }),
  });
  await f.commands.session.start();
  const emit = f.instances[0].hooks.emit;
  const reply = (text) =>
    emit({ type: 'transcript', role: 'assistant', text, final: true });
  reply('Visible');
  await f.settle();
  $('#gev-voice-preview-tab').focus();
  cockpit = true;
  window.dispatchEvent(new Event('gev:cockpit-mode-changed'));
  assert.equal(f.ui.state.voicePanel.hidden, true);
  await f.settle();
  assert.equal(active(), 'gev-chat-button');
  f.commands.voicePanel.select('settings', { focus: true });
  await f.settle();
  assert.equal(active(), 'gev-voice-settings-tab');
  f.commands.voicePanel.select('preview', { focus: true });
  await f.settle();
  assert.equal(active(), 'gev-chat-button');
  const outside = document.createElement('button');
  outside.id = 'unrelated';
  document.body.appendChild(outside);
  outside.focus();
  window.dispatchEvent(new Event('gev:cockpit-mode-changed'));
  await f.settle();
  assert.equal(active(), 'unrelated');
  assert.equal(f.commands.voicePanel.snapshot().previewVisible, false);
  reply('Suppressed in Cockpit');
  assert.equal(f.ui.state.voicePanel.hidden, true);
  f.commands.voicePanel.close();
  cockpit = false;
  window.dispatchEvent(new Event('gev:cockpit-mode-changed'));
  assert.equal(f.ui.state.voicePanel.hidden, true);
  f.ui.emit('preview-change', false);
  emit({ type: 'interruption', reason: 'user-speech' });
  reply('Preference stays off');
  assert.equal(f.ui.state.voicePanel.hidden, true);
  assert.equal(f.commands.getVoicePreferences().previewEnabled, false);
});

test('Provider Settings uses its ready dialog handlers and refuses unavailable or cancelled requests', async (t) => {
  const f = await directActions(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const request = (open, options) =>
    f.run('set_panel_open', { panelId: 'provider-settings', open }, options);
  assert.equal((await request(true)).unavailable, true);
  const doc = globalThis.document;
  // The setup owner needs only its dialog element; the view is not mounted,
  // so the published dialog state stands in for it.
  const panel = doc.createElement('aside');
  panel.id = 'key-setup';
  doc.body.append(panel);
  const dialog = () => settings.view?.dialog;
  let frames = 0;
  const previousFrame = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (callback) => {
    frames++;
    callback();
  };
  t.after(() => {
    if (previousFrame === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = previousFrame;
  });
  const { initKeySetup } = await import('../../keySetup.js');
  const { useProviderSettingsStore } =
    await import('../../ui/stores/providerSettings.js');
  const { applicationPinia } = await import('../../ui/vueRuntime.js');
  const settings = useProviderSettingsStore(applicationPinia());
  let finishStatus;
  const pending = initKeySetup({
    documentRef: doc,
    fetchImpl: () =>
      new Promise((resolve) => {
        finishStatus = resolve;
      }),
  });
  assert.equal(
    (await request(true)).unavailable,
    true,
    'initializing is not ready',
  );
  finishStatus({
    ok: true,
    json: async () => ({ keys: [], setCount: 0, total: 1 }),
  });
  const setup = await pending;
  t.after(() => setup.destroy());
  doc.body.classList.add('cockpit-mode');
  assert.equal((await request(true)).unavailable, true);
  assert.equal(
    dialog().hidden,
    true,
    'a concealed view cannot schedule a later surprise reveal',
  );
  doc.body.classList.remove('cockpit-mode');
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(() => request(true, { signal: abort.signal }), {
    name: 'AbortError',
  });
  assert.equal(dialog().hidden, true);
  assert.equal((await request(true)).ok, true);
  assert.equal(dialog().hidden, false);
  assert.equal(dialog().visible, true);
  assert.equal((await request(true)).ok, true);
  assert.equal(frames, 1, 'repeated open reuses the dialog');
  assert.equal((await request(false)).ok, true);
  assert.equal(dialog().visible, false);
  t.mock.timers.tick(400);
  assert.equal(dialog().hidden, true);
  assert.equal((await request(false)).ok, true);
  assert.equal(
    f.state.visual.length,
    0,
    'provider setup never opens a visual or scene panel',
  );
});

// Typed chat, rendered by the real VoiceControl.
const typedChat = (f) => {
  f.instances[0].getStartOptions = () => ({ textOnly: true });
  f.instances[0].sendText = () => true;
};
const type = (text) => {
  const input = $('#gev-chat-input');
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

test('the chat button opens, minimizes and closes chat', async (t) => {
  const f = mounted(t, { view: true });
  await f.settle();
  $('#gev-chat-button').click();
  await f.settle();
  assert.equal($('#gev-chat-panel').hidden, false);
  assert.equal($('#gev-voice-control').dataset.assistantMode, 'chat');
  assert.equal(active(), 'gev-chat-input');
  $('#gev-chat-button').click();
  await f.settle();
  assert.equal($('#gev-chat-panel').dataset.minimized, 'true');
  $('#gev-chat-restore').click();
  await f.settle();
  assert.equal($('#gev-chat-panel').dataset.minimized, undefined);
  $('#gev-chat-close').click();
  await f.settle();
  assert.equal($('#gev-chat-panel').hidden, true);
  assert.equal($('#gev-voice-control').dataset.assistantMode, 'idle');
});

test('a typed message sends, shows the reply and is recalled with Up', async (t) => {
  const f = mounted(t, { view: true });
  typedChat(f);
  const reduce = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: true });
  t.after(() => (globalThis.matchMedia = reduce));
  await f.settle();
  $('#gev-chat-button').click();
  await f.settle();
  type('Fly to Tokyo');
  $('#gev-chat-form').dispatchEvent(new Event('submit', { cancelable: true }));
  await f.commands.session.start({ textOnly: true });
  for (let i = 0; i < 5; i++) await f.settle();
  const messages = () =>
    [...globalThis.document.querySelectorAll('.gev-chat-message')].map(
      (row) => `${row.dataset.role}:${row.querySelector('span').textContent}`,
    );
  assert.deepEqual(messages(), ['user:Fly to Tokyo']);
  assert.equal($('#gev-chat-input').value, '');
  f.instances[0].hooks.emit({
    type: 'transcript',
    role: 'assistant',
    text: 'Flying to Tokyo.',
    final: true,
  });
  await f.settle();
  assert.deepEqual(messages(), [
    'user:Fly to Tokyo',
    'assistant:Flying to Tokyo.',
  ]);
  assert.equal(f.ui.state.voicePanel.hidden, true);
  key($('#gev-chat-input'), 'ArrowUp');
  await f.settle();
  assert.equal($('#gev-chat-input').value, 'Fly to Tokyo');
});

test('chat Settings keep chat context until the panel closes', async (t) => {
  const f = mounted(t, { view: true });
  await f.settle();
  $('#gev-chat-button').click();
  await f.settle();
  $('#gev-voice-settings-button').click();
  await f.settle();
  assert.equal(f.ui.state.voicePanel.context, 'chat');
  assert.equal($('#gev-chat-panel').hidden, true);
  assert.equal($('#gev-voice-control').dataset.assistantMode, 'chat');
  assert.equal(active(), 'gev-chat-back');
  key($('#gev-chat-back'), 'Escape');
  await f.settle();
  assert.equal(f.ui.state.voicePanel.context, null);
  assert.equal($('#gev-chat-panel').hidden, false);
  $('#gev-voice-settings-button').click();
  await f.settle();
  $('#gev-chat-back').click();
  await f.settle();
  assert.equal($('#gev-chat-panel').hidden, false);
  assert.equal(f.ui.state.chat.backVisible, false);
});

// Shown once neither the element nor an ancestor is hidden by the page's
// chat stylesheet or a hidden attribute.
function shown(selector) {
  for (let node = $(selector); node?.nodeType === 1; node = node.parentElement)
    if (node.hidden || globalThis.getComputedStyle(node).display === 'none')
      return false;
  return true;
}

test('with Preview off, chat Settings reach the voice preferences', async (t) => {
  const style = globalThis.document.createElement('style');
  style.textContent = readFileSync(
    new URL('../../ui/styles/ai-chat.css', import.meta.url),
    'utf8',
  );
  globalThis.document.head.append(style);
  t.after(() => style.remove());
  const f = mounted(t, { view: true });
  // The control renders into the command dock, as the page does.
  globalThis.document.body.firstElementChild.id = 'command-dock';
  f.ui.emit('preview-change', false);
  f.commands.voicePanel.close();
  await f.settle();
  $('#gev-chat-button').click();
  await f.settle();
  $('#gev-voice-settings-button').click();
  await f.settle();
  assert.equal(f.ui.state.voicePanel.context, 'chat');
  for (const selector of [
    '#gev-settings-chat',
    '#gev-settings-voice',
    '#gev-voice-preview-enabled',
    '#gev-voice-timeout-select',
  ])
    assert.equal(shown(selector), true, selector);
  // Chat's frame keeps the voice tabs and dock layout buttons away.
  assert.equal(shown('.gev-voice-panel-tabs'), false);
  // The preference is the kit toggle: it reads OFF, and a press turns it on.
  const preview = $('#gev-voice-preview-enabled');
  assert.equal(preview.textContent, 'OFF');
  preview.click();
  assert.equal(f.commands.getVoicePreferences().previewEnabled, true);
  const timeout = $('#gev-voice-timeout-select');
  timeout.value = '10';
  timeout.dispatchEvent(new Event('change', { bubbles: true }));
  assert.equal(f.commands.getVoicePreferences().minutes, 10);
  f.ui.update('tier', { hidden: false });
  await f.settle();
  assert.equal(shown('#gev-voice-tier'), true);
  let tiers = 0;
  t.after(f.ui.on('tier', () => tiers++));
  $('#gev-voice-tier').click();
  assert.equal(tiers, 1);
  assert.equal(f.ui.state.voicePanel.context, 'chat', 'still chat Settings');
});

test('chat Settings keep only the quick commands preference', async (t) => {
  const f = mounted(t, { view: true });
  await f.settle();
  for (const id of [
    'typewriter',
    'text-color',
    'text-size',
    'autocomplete',
    'recent',
  ])
    assert.equal(exists(`#gev-chat-${id}`), false);
  assert.equal(exists('#gev-panel-default-position'), false);
  assert.equal(exists('#gev-chat-quick'), true);
});

test('voice Settings step back to Preview with Back and Escape', async (t) => {
  const f = mounted(t, { view: true });
  await f.settle();
  f.commands.voicePanel.select('settings', { focus: true });
  await f.settle();
  assert.equal(active(), 'gev-voice-settings-tab');
  $('#gev-voice-back').click();
  await f.settle();
  assert.equal(f.commands.voicePanel.snapshot().view, 'preview');
  f.commands.voicePanel.select('settings');
  key($('#gev-voice-panel'), 'Escape');
  await f.settle();
  assert.equal(f.commands.voicePanel.snapshot().view, 'preview');
  assert.equal(f.commands.voicePanel.snapshot().panelOpen, true);
  key($('#gev-voice-panel'), 'Escape');
  assert.equal(f.commands.voicePanel.snapshot().panelOpen, false);
});

test('Escape does not minimize chat', async (t) => {
  const f = mounted(t, { view: true });
  await f.settle();
  $('#gev-chat-button').click();
  await f.settle();
  key($('#gev-chat-input'), 'Escape');
  await f.settle();
  assert.equal($('#gev-chat-panel').dataset.minimized, undefined);
  assert.equal($('#gev-chat-panel').hidden, false);
});

test('a saved right-dock preference leaves chat and voice floating and able to minimize', async (t) => {
  const key = 'gev.panel.docked';
  const previous = globalThis.localStorage.getItem(key);
  globalThis.localStorage.setItem(key, 'true');
  t.after(() => {
    if (previous === null) globalThis.localStorage.removeItem(key);
    else globalThis.localStorage.setItem(key, previous);
  });
  const f = mounted(t, { view: true });
  await f.settle();
  for (const mode of ['chat', 'voice']) {
    if (mode === 'chat') $('#gev-chat-button').click();
    else f.commands.voicePanel.select('preview');
    await f.settle();
    const panel = $(`#gev-${mode}-panel`);
    assert.equal(panel.checkVisibility(), true);
    assert.equal(panel.style.top, 'auto');
    assert.equal(globalThis.document.body.dataset.assistantDocked, undefined);
    assert.equal(panel.querySelector('[data-layout-dock]'), null);

    panel.querySelector('[data-layout-minimize]').click();
    await f.settle();
    assert.equal(panel.dataset.minimized, 'true');
    const expand =
      mode === 'chat'
        ? $('#gev-chat-restore')
        : panel.querySelector('[data-layout-minimize]');
    expand.click();
    await f.settle();
    assert.equal(panel.dataset.minimized, undefined);
    assert.equal(panel.style.top, 'auto');

    if (mode === 'chat') $('#gev-chat-button').click();
  }
});

test('opening chat or closing the voice panel clears a stale voice error', async (t) => {
  for (const leave of ['chat', 'close']) {
    const f = mounted(t, { view: true });
    await f.commands.session.start();
    f.commands.voicePanel.select('preview');
    f.instances[0].hooks.emit({
      type: 'state',
      state: 'error',
      detail: 'Lost',
    });
    await f.settle();
    assert.equal($('#gev-voice-control').dataset.status, 'error');
    assert.equal(f.commands.session.isActive(), false);
    if (leave === 'chat') $('#gev-chat-button').click();
    else $('#gev-voice-settings-close').click();
    await f.settle();
    assert.equal(f.commands.session.state, 'idle', leave);
    assert.notEqual($('#gev-voice-control').dataset.status, 'error', leave);
  }
});

test('switching AI Provider from chat Settings keeps chat Settings on the new mount', async (t) => {
  const view = mountVoiceView(t);
  const host = createVoicePanelHost({ storage: null });
  const instances = [];
  const commands = createProviderCommands(
    {
      runner: async () => ({}),
      dataManager: { layers: new Map() },
      supportedProviders: ['openai', 'gemini'],
    },
    {
      bind: (options) =>
        bind({
          ...options,
          panelHost: host,
          createControl: (control) =>
            createTestVoiceUi({ ...control, pinia: view.pinia }),
        }),
      factories: { openai: factory(instances), gemini: factory(instances) },
      storage: null,
    },
  );
  t.after(() => {
    commands.destroy();
    host.destroy();
  });
  await view.settle();
  $('#gev-chat-button').click();
  await view.settle();
  $('#gev-chat-panel').getBoundingClientRect = () => ({
    width: 320,
    height: 480,
  });
  $('#gev-voice-settings-button').click();
  await view.settle();
  const old = commands.ui;
  assert.equal(old.state.voicePanel.context, 'chat');
  old.emit('provider-change', 'gemini');
  await view.settle();
  const { ui } = commands;
  assert.notEqual(ui, old);
  assert.equal(ui.state.voicePanel.context, 'chat');
  assert.equal(ui.state.voicePanel.frameWidth, 320);
  assert.equal(ui.state.voicePanel.frameHeight, 480);
  assert.equal(ui.state.chat.backVisible, true);
  assert.equal(ui.state.root.assistantMode, 'chat');
  assert.equal($('#gev-chat-back').hidden, false);
  assert.equal(active(), 'gev-voice-provider');
});

test('the voice panel close turns voice off', async (t) => {
  const f = mounted(t, { view: true });
  await f.commands.session.start();
  f.commands.voicePanel.select('preview');
  await f.settle();
  $('#gev-voice-settings-close').click();
  assert.equal(f.commands.session.isActive(), false);
  assert.equal(f.commands.voicePanel.snapshot().panelOpen, false);
});

test('closing chat Settings ends a typed session', async (t) => {
  const f = mounted(t, { view: true });
  typedChat(f);
  await f.settle();
  $('#gev-chat-button').click();
  await f.commands.session.start({ textOnly: true });
  await f.settle();
  $('#gev-voice-settings-button').click();
  await f.settle();
  $('#gev-voice-settings-close').click();
  await f.settle();
  assert.equal(f.commands.session.isActive(), false);
  assert.equal($('#gev-chat-panel').hidden, true);
});

test('opening chat stops a live voice session', async (t) => {
  const f = mounted(t, { view: true });
  await f.commands.session.start();
  await f.settle();
  assert.equal(f.commands.session.isActive(), true);
  $('#gev-chat-button').click();
  await f.settle();
  assert.equal(f.commands.session.isActive(), false);
  assert.equal($('#gev-chat-panel').hidden, false);
});

test('the mic button closes chat and minimize collapses voice to a bar', async (t) => {
  const f = mounted(t, { view: true });
  await f.settle();
  $('#gev-chat-button').click();
  await f.settle();
  $('#gev-voice-button').click();
  await f.settle();
  assert.equal($('#gev-chat-panel').hidden, true);
  assert.equal(f.commands.session.isActive(), true);
  f.commands.voicePanel.select('preview');
  await f.settle();
  $('#gev-voice-panel [data-layout-minimize]').click();
  await f.settle();
  assert.equal($('#gev-voice-panel').dataset.minimized, 'true');
  f.commands.voicePanel.select('preview');
  await f.settle();
  assert.equal($('#gev-voice-panel').dataset.minimized, undefined);
});

test('teardown inside sendText prevents appending the submitted message', async (t) => {
  const f = mounted(t, { view: true });
  f.instances[0].getStartOptions = () => ({ textOnly: true });
  f.instances[0].sendText = () => {
    f.commands.session.destroy();
    return true;
  };
  await f.settle();
  $('#gev-chat-button').click();
  await f.settle();
  type('Hello');
  $('#gev-chat-form').dispatchEvent(new Event('submit', { cancelable: true }));
  await f.commands.session.start({ textOnly: true });
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(
    globalThis.document.querySelectorAll('.gev-chat-message').length,
    0,
  );
});

// What the selection actions report, as the real runner does.
const selectionRunner = async (name) =>
  name === 'select_nearest_aircraft'
    ? {
        ok: true,
        action: name,
        layerId: 'flights',
        label: 'UAL12',
        aircraft: { id: 'a1b2c3', callsign: 'UAL12' },
      }
    : name === 'track_entity'
      ? {
          ok: true,
          action: name,
          layerId: 'military',
          kind: 'aircraft',
          id: 'ae01ce',
          label: 'RCH401',
          latitude: 42.3,
          longitude: -71,
        }
      : { ok: true };
// The Context panel's entity card, cleared for each test.
function contextCard(t) {
  const store = useEntityCardStore(applicationPinia());
  store.clear();
  t.after(() => store.clear());
  return store;
}

test('a voice selection opens its Context card, keeps the floating voice panel open with its reply', async (t) => {
  const context = contextCard(t);
  const f = mounted(t, { view: true, runner: selectionRunner });
  await f.settle();
  await f.commands.session.start();
  f.commands.voicePanel.select('preview');
  await f.settle();
  const panel = $('#gev-voice-panel');
  assert.equal(panel.style.top, 'auto');
  const { emit, runAction } = f.instances[0].hooks;
  // A failed selection selects nothing, so the panel stays.
  emit({
    type: 'action-result',
    name: 'track_entity',
    result: { ok: false, error: 'Nothing matched' },
  });
  await f.settle();
  assert.equal(panel.dataset.minimized, undefined);
  assert.equal(context.card, null);
  await runAction('select_nearest_aircraft', { location: 'Boston' });
  // Context shows the aircraft, as after a click on it.
  assert.equal(context.card.layerId, 'flights');
  assert.equal(context.card.key, 'flights:a1b2c3');
  emit({
    type: 'transcript',
    role: 'assistant',
    text: 'The nearest aircraft is UAL12.',
    final: true,
    responseId: 'r1',
  });
  await f.settle();
  assert.equal(panel.dataset.minimized, undefined);
  panel.querySelector('[data-layout-minimize]').click();
  await f.settle();
  assert.equal(panel.dataset.minimized, 'true');
  assert.equal(
    $('#gev-voice-mini-assistant').textContent,
    'The nearest aircraft is UAL12.',
  );
  // The reply is not retired on a timer: expanding the bar shows it.
  assert.equal(f.commands.voiceCard.hideTimer, null);
  f.commands.voicePanel.select('preview');
  await f.settle();
  assert.equal(panel.dataset.minimized, undefined);
  assert.equal(f.commands.voicePanel.snapshot().previewVisible, true);
  assert.equal($('#gev-voice-preview-empty').hidden, true);
  assert.equal(
    f.commands.voiceCard.snapshot().assistant.text,
    'The nearest aircraft is UAL12.',
  );
  // The next turn replaces it.
  emit({ type: 'interruption', reason: 'user-speech' });
  assert.equal(f.commands.voiceCard.state.assistant, null);
});

test('a voice selection leaves a voice panel above the dock as it is', async (t) => {
  const context = contextCard(t);
  const f = mounted(t, { view: true, runner: selectionRunner });
  await f.settle();
  await f.commands.session.start();
  f.commands.voicePanel.select('preview');
  await f.settle();
  assert.equal($('#gev-voice-panel').style.top, 'auto');
  await f.instances[0].hooks.runAction('track_entity', { query: 'RCH401' });
  await f.settle();
  assert.equal(context.card.key, 'military:ae01ce');
  assert.equal($('#gev-voice-panel').dataset.minimized, undefined);
});

test('a voice selection in Cockpit leaves the hidden Context card alone', async (t) => {
  const context = contextCard(t);
  const f = mounted(t, { view: true, runner: selectionRunner });
  await f.settle();
  await f.commands.session.start();
  globalThis.document.body.classList.add('cockpit-mode');
  t.after(() => globalThis.document.body.classList.remove('cockpit-mode'));
  await f.instances[0].hooks.runAction('track_entity', { query: 'RCH401' });
  assert.equal(context.card, null);
});

test('a typed chat selection opens its Context card and keeps the floating chat open', async (t) => {
  const context = contextCard(t);
  const f = mounted(t, { view: true, runner: selectionRunner });
  typedChat(f);
  await f.settle();
  $('#gev-chat-button').click();
  await f.settle();
  assert.equal($('#gev-chat-panel').style.top, 'auto');
  await f.commands.session.start({ textOnly: true });
  await f.instances[0].hooks.runAction('track_entity', { query: 'RCH401' });
  await f.settle();
  assert.equal(context.card.key, 'military:ae01ce');
  assert.equal($('#gev-chat-panel').dataset.minimized, undefined);
  assert.equal(f.ui.state.chat.open, true);
});

test('the voice panel keeps the last reply until the next turn starts', async (t) => {
  const f = mounted(t, { view: true });
  await f.settle();
  await f.commands.session.start();
  f.commands.voicePanel.select('preview');
  const { emit } = f.instances[0].hooks;
  emit({
    type: 'transcript',
    role: 'assistant',
    text: 'Tracking UAL12.',
    final: true,
    responseId: 'r1',
  });
  await f.settle();
  // Only the card floating on a control without the panel hides when idle.
  assert.equal(f.commands.voiceCard.hideTimer, null);
  assert.equal(f.commands.voicePanel.snapshot().previewVisible, true);
  assert.equal($('#gev-voice-preview-empty').hidden, true);
  emit({ type: 'interruption', reason: 'user-speech' });
  emit({
    type: 'transcript',
    role: 'assistant',
    text: 'Now following DAL4.',
    final: true,
    responseId: 'r2',
  });
  assert.equal(f.commands.voiceCard.state.assistant, 'Now following DAL4.');
});

test('a voice selection in Cockpit, as Cockpit reports it, leaves the Context card alone', async (t) => {
  const context = contextCard(t);
  let cockpit = true;
  const f = mounted(t, {
    view: true,
    runner: selectionRunner,
    styleManager: { getCockpitState: () => ({ active: cockpit }) },
  });
  await f.settle();
  await f.commands.session.start();
  // Cockpit's own state decides, not the page's classes.
  assert.equal(
    globalThis.document.body.classList.contains('cockpit-mode'),
    false,
  );
  await f.instances[0].hooks.runAction('track_entity', { query: 'RCH401' });
  assert.equal(context.card, null);
  cockpit = false;
  await f.instances[0].hooks.runAction('track_entity', { query: 'RCH401' });
  assert.equal(context.card.key, 'military:ae01ce');
});

test('a slow voice selection never replaces a card clicked since it was asked', async (t) => {
  const context = contextCard(t);
  let finish;
  const f = mounted(t, {
    view: true,
    runner: (name) =>
      name === 'track_entity'
        ? new Promise((resolve) => {
            finish = () => resolve(selectionRunner(name));
          })
        : selectionRunner(name),
  });
  await f.settle();
  await f.commands.session.start();
  const pending = f.instances[0].hooks.runAction('track_entity', {
    query: 'RCH401',
  });
  await Promise.resolve();
  // The person clicks another aircraft while the lookup runs.
  context.select({ layerId: 'flights', id: 'click1', label: 'CLICKED' });
  const clicked = context.card.key;
  finish();
  await pending;
  assert.equal(context.card.key, clicked);
  // A selection with no newer pick still opens its card.
  await f.instances[0].hooks.runAction('select_nearest_aircraft', {
    location: 'Boston',
  });
  assert.equal(context.card.key, 'flights:a1b2c3');
});

test('a chat error read in the open chat never covers it, nor what is opened next', async (t) => {
  // command-dock-trays.css shows the tray on [data-status='error']:not(.error-dismissed).
  const trayShows = () => {
    const root = $('#gev-voice-control');
    return (
      root.dataset.status === 'error' &&
      !root.classList.contains('error-dismissed')
    );
  };
  for (const [button, open] of [
    ['[data-layout-minimize]', true],
    ['#gev-voice-settings-button', true],
    [null, false],
  ])
    await t.test(button ?? 'the chat is closed', async (t) => {
      const f = await directActions(t, { typed: true, view: true });
      await f.settle();
      const toggleChat = () => $('#gev-chat-button').click();
      toggleChat();
      const fail = async () => {
        f.ui.emit('chat-input', 'Fly to Tokyo');
        f.ui.emit('chat-submit');
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (!open) toggleChat();
        f.instances[0].hooks.emit({
          type: 'state',
          state: 'error',
          detail: 'The provider account is out of credit.',
        });
        await f.settle();
      };
      await fail();
      assert.equal(trayShows(), !open);
      if (!open) return;
      assert.match($('#gev-chat-status').textContent, /out of credit/);
      $(button).click();
      await f.settle();
      assert.equal(trayShows(), false);
    });
});

test('outline outcomes reach the voice card and the chat card that list the marks', async (t) => {
  const board = new Map();
  let tellOutline;
  let tellChange;
  const { ui, commands, instances } = mounted(t, {
    annotations: {
      list: () => [...board.values()],
      onOutlineEvent(listener) {
        tellOutline = listener;
        return () => {};
      },
      onChange(listener) {
        tellChange = listener;
        return () => {};
      },
    },
  });
  await commands.session.start();
  const [adapter] = instances;
  const sent = [];
  adapter.sendMapEvent = (event) => sent.push(event);
  const places = { a1: 'Presidio', a2: 'Barajas', a3: 'Alcatraz' };
  for (const id of ['a1', 'a2']) board.set(id, { id, pendingOutline: true });
  // This trace ended before the results that call it pending arrive.
  board.set('a3', { id: 'a3', pendingOutline: false, ring: null });
  const mark = (callId) => {
    const call = { callId, name: 'annotate_map' };
    adapter.hooks.emit({ type: 'action-call', ...call, arguments: {} });
    adapter.hooks.emit({
      type: 'action-result',
      ...call,
      result: attachVoiceResult('annotate_map', {
        ok: true,
        outlinePending: true,
        items: Object.entries(places).map(([id, label]) => ({
          ok: true,
          id,
          label,
          outlinePending: true,
        })),
      }),
    });
  };
  mark('spoken');
  adapter.getStartOptions = () => ({ textOnly: true });
  mark('typed');
  adapter.hooks.emit({ type: 'completion', status: 'completed' });
  // The spoken turn's card, then the typed turn's.
  const notes = () => [
    ui.state.card.result.notes,
    ui.chatMessages.at(-1).results[0].notes,
  ];
  const both = (...lines) => [lines, lines];
  assert.deepEqual(
    notes(),
    both('Tracing outlines', 'No outline: Alcatraz'),
    'both cards hold a result before its marks are read from the board',
  );
  board.delete('a1');
  tellChange();
  board.set('a2', { id: 'a2', pendingOutline: false, ring: null });
  tellOutline({ id: 'a2', status: 'failed' });
  assert.deepEqual(notes(), both('No outline: Barajas, Alcatraz'));
  assert.deepEqual(
    sent,
    [{ type: 'map_annotation_outline', id: 'a2', status: 'failed' }],
    'the model hears only what the engine reports',
  );
});

function phoneViewport(t, width, height, phone) {
  const view = globalThis.document.defaultView;
  for (const [key, value] of [
    ['innerWidth', width],
    ['innerHeight', height],
  ]) {
    const descriptor = Object.getOwnPropertyDescriptor(view, key);
    Object.defineProperty(view, key, { configurable: true, value });
    t.after(() =>
      descriptor
        ? Object.defineProperty(view, key, descriptor)
        : delete view[key],
    );
  }
  t.mock.method(view, 'matchMedia', (query) => ({
    matches:
      phone &&
      (query === MOBILE_SHELL_MEDIA_QUERY ||
        query === ASSISTANT_SHEET_MEDIA_QUERY),
  }));
}

const box = (left, top, width, height) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
});

for (const [width, height, phone, expected] of [
  // Sideways: the dock's width on its centre line, inside both notches.
  [844, 390, true, '560px'],
  // Short but upright: the full-width portrait sheet.
  [390, 500, true, `${390 - 88 - 16}px`],
  // Desktop keeps the panel's own CSS size.
  [1024, 768, false, ''],
]) {
  test(`Voice Settings fits the phone dock and its notches (${width}x${height})`, async (t) => {
    const f = mounted(t, { view: true });
    phoneViewport(t, width, height, phone);
    await f.settle();
    const root = $('#gev-voice-control');
    const panel = $('#gev-voice-panel');
    root.getBoundingClientRect = () =>
      box(width / 2 - 280, height - 160, 560, 56);
    panel.getBoundingClientRect = () => box(0, 0, 352, 166);
    const dock = globalThis.document.body.firstElementChild;
    dock.id = 'command-dock';
    dock.getBoundingClientRect = () =>
      box(width / 2 - 280, height - 160, 560, 56);
    globalThis.document.body.style.setProperty('--mobile-left-inset', '44px');
    globalThis.document.body.style.setProperty('--mobile-right-inset', '44px');
    f.commands.voicePanel.select('settings');
    await f.settle();
    assert.equal(panel.style.width, expected);
    assert.equal(f.commands.getVoicePanelState().settingsOpen, true);
  });
}
