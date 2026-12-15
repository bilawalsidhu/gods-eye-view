import { createLocalSession } from './localSession.js';

/** Select once per page lifetime; settings saves reload the page. Never fall back from Local to cloud. */
export function createConfiguredSession(options) {
  let adapter,
    bound = false,
    generation = 0;
  const ready = fetch('/api/ai/config', {
    signal: options.signal,
    cache: 'no-store',
  }).then(async (response) => {
    if (!response.ok) throw new Error('Could not load AI provider settings');
    const config = await response.json();
    options.signal?.throwIfAborted();
    if (config.provider !== 'local') throw new Error('Invalid AI provider');
    adapter = createLocalSession({ ...options, config });
    if (bound) adapter.bindControls?.();
    return adapter;
  });
  // Report initialization failures on activation; prevent unhandled rejections while idle.
  ready.catch(() => {});
  return {
    capabilities: { costControls: false, pushToTalk: true },
    getStartOptions: () => adapter?.getStartOptions() ?? {},
    async start(settings) {
      const attempt = ++generation;
      const selected = await ready;
      if (attempt !== generation || options.signal?.aborted) return;
      return selected.start(settings);
    },
    stop(settings) {
      generation++;
      adapter?.stop(settings);
    },
    sendText(text) {
      return adapter?.sendText(text);
    },
    sendMapEvent(event) {
      return adapter?.sendMapEvent(event);
    },
    ignoreButtonClick: () => adapter?.ignoreButtonClick?.() || false,
    bindControls() {
      bound = true;
      adapter?.bindControls?.();
    },
  };
}
