import assert from 'node:assert/strict';
import { createTestVoiceUi } from '../testSupport/voiceUi.mjs';
import test from 'node:test';
import { GevRealtimeController } from './realtimeController.js';
import { RealtimeInput } from './realtimeInput.js';
import { RealtimeViewport } from './realtimeViewport.js';
import { resolveVoiceModel } from './voiceCost.js';

function installGlobals(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value,
    });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    });
  }
}

function browser(t) {
  const peers = [];
  const streams = [];
  class Peer {
    constructor() {
      this.connectionState = 'connected';
      peers.push(this);
    }
    addTrack() {}
    createDataChannel() {
      this.channel = {
        readyState: 'open',
        handlers: new Map(),
        sent: [],
        addEventListener(type, handler) {
          this.handlers.set(type, handler);
        },
        send(message) {
          this.sent.push(JSON.parse(message));
        },
        close() {
          this.readyState = 'closed';
        },
      };
      return this.channel;
    }
    async createOffer() {
      return { sdp: 'offer' };
    }
    async setLocalDescription(offer) {
      this.localDescription = offer;
    }
    async setRemoteDescription() {}
    close() {
      this.connectionState = 'closed';
    }
  }
  installGlobals(t, {
    window: { RTCPeerConnection: Peer },
    RTCPeerConnection: Peer,
    document: {
      querySelectorAll: () => [],
      body: { appendChild() {} },
      createElement: () => ({ dataset: {}, style: {}, remove() {} }),
    },
    navigator: {
      mediaDevices: {
        async getUserMedia() {
          const track = {
            stops: 0,
            stop() {
              this.stops++;
            },
          };
          const stream = {
            getTracks: () => [track],
            getAudioTracks: () => [track],
            track,
          };
          streams.push(stream);
          return stream;
        },
      },
    },
  });
  return { peers, streams, Peer };
}

test('retained peer and channel callbacks cannot act after stop or enter a replacement session', async (t) => {
  const { peers, streams } = browser(t);
  const actions = [];
  const remote = () => {
    const track = {
      stops: 0,
      readyState: 'live',
      stop() {
        this.stops++;
        this.readyState = 'ended';
      },
    };
    return { getTracks: () => [track], track };
  };
  const controller = new GevRealtimeController({
    runner: async (name) => {
      actions.push(name);
      return { ok: true };
    },
    backend: {
      async requestToken() {
        return { token: 'synthetic', model: resolveVoiceModel('mini').id };
      },
      async negotiate() {
        return 'answer';
      },
    },
    debugSink: null,
    ui: createTestVoiceUi(),
  });
  await controller.start();
  const old = peers[0];
  old.channel.handlers.get('open')();
  assert.equal(controller.status, 'listening');
  const oldAudio = controller.audioEl;
  const oldRemote = remote();
  old.ontrack({ streams: [oldRemote] });
  const message = {
    data: JSON.stringify({
      type: 'response.function_call_arguments.done',
      name: 'get_entity_context',
      call_id: 'stale',
      arguments: '{}',
    }),
  };
  controller.stop();
  assert.equal(
    oldRemote.track.stops,
    1,
    'Stop releases its owned remote track',
  );
  assert.equal(oldRemote.track.readyState, 'ended');
  assert.equal(oldAudio.srcObject, null);
  assert.doesNotThrow(() => old.ontrack({ streams: [{}] }));
  await old.channel.handlers.get('message')(message);
  await controller.start();
  const current = peers[1];
  current.channel.handlers.get('open')();
  const audio = controller.audioEl;
  const incoming = remote();
  current.ontrack({ streams: [incoming] });
  old.channel.readyState = 'open'; // Model an already queued callback from the old transport.
  old.channel.handlers.get('open')();
  await old.channel.handlers.get('message')(message);
  old.ontrack({ streams: [oldRemote] });
  old.onicecandidateerror({ errorText: 'stale error' });
  assert.equal(controller.status, 'listening');
  assert.equal(controller.pc, current);
  assert.equal(controller.audioEl, audio);
  assert.equal(
    audio.srcObject,
    incoming,
    'a stale track cannot replace the current remote stream',
  );
  assert.equal(
    incoming.track.stops,
    0,
    'a stale callback cannot stop the current remote track',
  );
  assert.deepEqual(actions, []);
  controller.stop();
  controller.stop();
  assert.equal(audio.srcObject, null);
  assert.deepEqual(
    [oldRemote, incoming].map((s) => s.track.stops),
    [1, 1],
    'repeated Stop does not restop remote tracks',
  );
  assert.equal(incoming.track.readyState, 'ended');
  assert.deepEqual(
    streams.map((s) => s.track.stops),
    [1, 1],
  );
});

test('an offer resolved after restart cannot change the replacement peer description', async (t) => {
  const { peers, Peer } = browser(t);
  let finishOldOffer;
  const originalOffer = Peer.prototype.createOffer;
  Peer.prototype.createOffer = function () {
    if (peers.indexOf(this) === 0)
      return new Promise((resolve) => {
        finishOldOffer = resolve;
      });
    return originalOffer.call(this);
  };
  const controller = new GevRealtimeController({
    runner: async () => ({ ok: true }),
    backend: {
      async requestToken() {
        return { token: 'synthetic', model: resolveVoiceModel('mini').id };
      },
      async negotiate() {
        return 'answer';
      },
    },
    debugSink: null,
    ui: createTestVoiceUi(),
  });
  const firstStart = controller.start();
  while (!finishOldOffer) await new Promise((resolve) => setImmediate(resolve));
  controller.stop();
  await controller.start();
  const current = peers[1];
  finishOldOffer({ sdp: 'superseded offer' });
  await firstStart;
  assert.equal(controller.pc, current);
  assert.equal(current.localDescription.sdp, 'offer');
  assert.equal(peers[0].localDescription, undefined);
  controller.stop();
});

const localContext = {
  action: 'get_entity_context',
  scene: { basemap: { viewScale: 'local' } },
};

test('a late viewport capture cannot publish into a replacement or reset conversation', async () => {
  for (const reset of [false, true]) {
    let channel = { readyState: 'open' };
    let finish;
    const sent = [];
    const owner = new RealtimeViewport({
      readChannel: () => channel,
      capture: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
      operations: {
        sendRealtimeEvent(message) {
          sent.push(message);
          return true;
        },
      },
    });
    const pending = owner.sendVisualContextIfUseful(localContext);
    if (reset) owner.reset();
    else channel = { readyState: 'open' };
    finish('data:image/jpeg;base64,abc');
    assert.equal(await pending, false);
    assert.deepEqual(sent, []);
    assert.equal(owner.lastViewportItemId, null);
  }
});

test('a current viewport capture retains one image and replaces it through the protocol', async () => {
  const channel = { readyState: 'open' };
  const sent = [];
  const owner = new RealtimeViewport({
    readChannel: () => channel,
    capture: async () => 'data:image/jpeg;base64,abc',
    operations: {
      sendRealtimeEvent(message) {
        sent.push(message);
        return true;
      },
    },
  });
  assert.equal(await owner.sendVisualContextIfUseful(localContext), true);
  const first = owner.lastViewportItemId;
  assert.equal(await owner.sendVisualContextIfUseful(localContext), true);
  assert.equal(sent[1].type, 'conversation.item.delete');
  assert.equal(sent[1].item_id, first);
  assert.equal(sent[2].item.id, owner.lastViewportItemId);
  owner.reset();
  assert.equal(owner.lastViewportItemId, null);
  assert.equal(owner.pendingViewportDeletes.size, 0);
});

test('audio meter initialization failure releases its newly acquired AudioContext', (t) => {
  let closes = 0;
  class AudioContext {
    resume() {
      return Promise.resolve();
    }
    createAnalyser() {
      return {};
    }
    createMediaStreamSource() {
      throw new Error('analysis unavailable');
    }
    close() {
      closes++;
      return Promise.resolve();
    }
  }
  installGlobals(t, { window: { AudioContext } });
  const ui = createTestVoiceUi();
  const owner = new RealtimeInput({
    readUi: () => ui,
    readStatus: () => 'listening',
    readStream: () => null,
    operations: {},
  });
  owner.startVoiceVisualizer({});
  assert.equal(closes, 1);
  assert.equal(owner.visualizerAudioContext, null);
  owner.stopVoiceVisualizer();
  assert.equal(closes, 1);
});

test('stopping one audio meter revokes retained frames without stopping another meter', (t) => {
  const frames = [];
  const contexts = [];
  class AudioContext {
    constructor() {
      this.reads = 0;
      this.closes = 0;
      contexts.push(this);
    }
    resume() {
      return Promise.resolve();
    }
    createAnalyser() {
      return {
        frequencyBinCount: 32,
        getByteFrequencyData: (data) => {
          this.reads++;
          data.fill(30);
        },
      };
    }
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    close() {
      this.closes++;
      return Promise.resolve();
    }
  }
  installGlobals(t, {
    window: { AudioContext },
    requestAnimationFrame: (callback) => {
      frames.push(callback);
      return frames.length;
    },
    cancelAnimationFrame() {},
  });
  const create = () => {
    const ui = createTestVoiceUi();
    return new RealtimeInput({
      readUi: () => ui,
      readStatus: () => 'listening',
      readStream: () => null,
      operations: {},
    });
  };
  const first = create();
  const second = create();
  first.startVoiceVisualizer({});
  second.startVoiceVisualizer({});
  first.stopVoiceVisualizer();
  const reads = contexts[0].reads;
  frames[0]();
  assert.equal(contexts[0].reads, reads);
  assert.equal(frames.length, 2, 'a revoked frame cannot rearm itself');
  frames[1]();
  assert.equal(contexts[1].reads, 2);
  assert.equal(
    frames.length,
    3,
    'the other meter retains its own render lifetime',
  );
  second.stopVoiceVisualizer();
  assert.deepEqual(
    contexts.map((c) => c.closes),
    [1, 1],
  );
});

test('voice falls back to local ChatGPT OAuth when the API key is missing', async (t) => {
  const { peers } = browser(t);
  const requests = [];
  const ui = createTestVoiceUi();
  const controller = new GevRealtimeController({
    runner: async () => ({ ok: true }),
    backend: {
      async requestToken({ tier, authMode }) {
        requests.push({ tier, authMode });
        if (authMode === 'oauth') {
          return { token: 'synthetic', model: resolveVoiceModel('mini').id };
        }
        throw Object.assign(new Error('OPENAI_API_KEY is not set'), {
          code: 'API_KEY_MISSING',
        });
      },
      async negotiate() {
        return 'answer';
      },
    },
    debugSink: null,
    ui,
  });
  try {
    await controller.start();
    assert.deepEqual(requests, [
      { tier: 'standard', authMode: 'api-key' },
      { tier: 'standard', authMode: 'oauth' },
    ]);
    assert.equal(controller._cost.sessionCloudVoiceAuth, 'oauth');
    assert.equal(ui.state.cost.text, 'COST UNKNOWN');
    assert.equal(controller.status, 'connecting');
    peers[0].channel.handlers.get('open')();
    assert.equal(controller.status, 'listening');
  } finally {
    controller.stop();
  }
});

test('a missing API key and unavailable ChatGPT OAuth keep the key guidance', async (t) => {
  browser(t);
  const requests = [];
  const ui = createTestVoiceUi();
  const controller = new GevRealtimeController({
    runner: async () => ({ ok: true }),
    backend: {
      async requestToken({ authMode }) {
        requests.push(authMode);
        throw Object.assign(
          new Error(
            authMode === 'oauth'
              ? 'ChatGPT sign-in is unavailable'
              : 'OPENAI_API_KEY is not set',
          ),
          {
            code:
              authMode === 'oauth'
                ? 'CODEX_OAUTH_UNAVAILABLE'
                : 'API_KEY_MISSING',
          },
        );
      },
      async negotiate() {
        assert.fail('unexpected negotiation');
      },
    },
    debugSink: null,
    ui,
  });
  try {
    await controller.start();
    assert.deepEqual(requests, ['api-key', 'oauth']);
    assert.equal(controller.status, 'error');
    assert.equal(
      ui.state.error.text,
      'Needs OPENAI_API_KEY — add it in Provider Settings',
    );
    assert.equal(ui.state.error.hint, false);
  } finally {
    controller.stop();
  }
});

test('a stopped attempt cannot relabel the next session as OAuth after fallback resolves', async (t) => {
  const { peers } = browser(t);
  let releaseOAuth;
  let oauthRequests = 0;
  const controller = new GevRealtimeController({
    runner: async () => ({ ok: true }),
    backend: {
      async requestToken({ authMode }) {
        if (authMode === 'oauth') {
          oauthRequests++;
          if (oauthRequests === 1) {
            return new Promise((resolve) => {
              releaseOAuth = () =>
                resolve({
                  token: 'synthetic',
                  model: resolveVoiceModel('mini').id,
                });
            });
          }
          throw Object.assign(new Error('ChatGPT sign-in is unavailable'), {
            code: 'CODEX_OAUTH_UNAVAILABLE',
          });
        }
        throw Object.assign(new Error('OPENAI_API_KEY is not set'), {
          code: 'API_KEY_MISSING',
        });
      },
      async negotiate() {
        return 'answer';
      },
    },
    debugSink: null,
    ui: createTestVoiceUi(),
  });
  try {
    const first = controller.start();
    while (!releaseOAuth) await new Promise((resolve) => setImmediate(resolve));
    controller.stop();
    releaseOAuth();
    await first;
    assert.equal(controller._cost.sessionCloudVoiceAuth, 'api-key');
    assert.equal(controller.status, 'idle');
    assert.equal(peers.length, 0);
  } finally {
    controller.stop();
  }
});

test('late action or viewport completion cannot resume a stopped or replacement conversation', async (t) => {
  browser(t);
  for (const phase of ['tool', 'tool-error', 'viewport']) {
    for (const restart of [false, true]) {
      let finish;
      const controller = new GevRealtimeController({
        runner:
          phase === 'viewport'
            ? async () => ({ ok: true, ...localContext })
            : () =>
                new Promise((resolve, reject) => {
                  finish =
                    phase === 'tool-error'
                      ? () => reject(new Error('superseded action failed'))
                      : () =>
                          resolve({ ok: true, action: 'get_entity_context' });
                }),
        backend: {
          async requestToken() {
            return { token: 'synthetic', model: resolveVoiceModel('mini').id };
          },
          async negotiate() {
            return 'answer';
          },
        },
        debugSink: null,
        ui: createTestVoiceUi(),
      });
      if (phase === 'viewport')
        controller._viewport.capture = () =>
          new Promise((resolve) => {
            finish = () => resolve('data:image/jpeg;base64,abc');
          });
      await controller.start();
      controller.dc.handlers.get('open')();
      const pending = controller.handleRealtimeEvent({
        data: JSON.stringify({
          type: 'response.function_call_arguments.done',
          name: 'get_entity_context',
          call_id: 'delayed',
          arguments: '{}',
        }),
      });
      while (!finish) await new Promise((resolve) => setImmediate(resolve));
      controller.stop();
      if (restart) {
        await controller.start();
        controller.dc.handlers.get('open')();
      }
      const status = controller.status;
      finish();
      await pending;
      assert.equal(
        controller.status,
        status,
        `${phase}: stopped status stays owned by the new lifetime`,
      );
      assert.deepEqual(
        controller.dc?.sent || [],
        [],
        `${phase}: no old result or response reaches the replacement`,
      );
      assert.equal(controller.pendingResponseInstructions, null);
      controller.stop();
    }
  }
});
