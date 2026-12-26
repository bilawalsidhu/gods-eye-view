import { supportedVoiceProviders } from './providerCapabilities.js';
import { browserStorage } from '../browserStorage.js';

const STORAGE_KEY = 'gev.voice.provider';

export function readVoiceProvider(
  storage,
  supported = ['openai', 'gemini'],
  defaultProvider,
) {
  let saved;
  try {
    saved = (storage ?? browserStorage())?.getItem(STORAGE_KEY);
  } catch {
    /* Storage is optional. */
  }
  if (supported.includes(saved)) return saved;
  if (supported.includes(defaultProvider)) return defaultProvider;
  return supported.includes('openai') ? 'openai' : supported[0];
}

/** Keep one public controller identity while replacing each provider's lifetime. */
export function createProviderCommands(options, { bind, factories, storage }) {
  const supportedProviders = supportedVoiceProviders(
    options.supportedProviders ?? Object.keys(factories),
    factories,
  );
  window.__gevVoiceCommands?.stop?.({ removeUi: true });
  let provider = readVoiceProvider(
    storage,
    supportedProviders,
    options.defaultProvider,
  );
  let current;
  let disposed = false;
  const lifetime = new AbortController();
  let mountGeneration = 0;
  let voiceEnabled = false;
  const stored = () => storage ?? browserStorage();
  const stop = (settings = {}) => {
    if (disposed) return;
    voiceEnabled = false;
    if (settings.removeUi) {
      disposed = true;
      options.signal?.removeEventListener('abort', destroy);
    }
    try {
      current?.session.stop(settings);
    } finally {
      if (settings.removeUi) {
        lifetime.abort();
        options.runner.dispose?.();
      }
    }
  };
  const destroy = () => stop({ removeUi: true });
  const selectProvider = (next) => {
    if (disposed || !supportedProviders.includes(next) || next === provider)
      return false;
    const resume = voiceEnabled && current.session.isActive();
    // Carry the input mode, never a held key, microphone or conversation.
    const pushToTalk = Boolean(
      current.session.adapter.getStartOptions?.().pushToTalk,
    );
    const textOnly = Boolean(
      current.session.adapter.getStartOptions?.().textOnly,
    );
    // Settings opened from chat stay chat's Settings.
    const presentation = current.chatPresentation?.() ?? null;
    const generation = ++mountGeneration;
    voiceEnabled = false;
    current.session.destroy();
    // Disposal suppresses the retired adapter's idle event. Clear the shared
    // conversation explicitly before the new mount can use these owners.
    if (disposed || generation !== mountGeneration) return false;
    options.pointer?.clear();
    options.referents?.clear();
    options.runner.resetConversation?.();
    if (disposed || generation !== mountGeneration) return false;
    provider = next;
    try {
      stored()?.setItem(STORAGE_KEY, provider);
    } catch {
      /* Storage is optional. */
    }
    mount(presentation);
    if (resume && !disposed && provider === next)
      void current.session.start({
        pushToTalk,
        ...(textOnly ? { textOnly } : {}),
      });
    // The new control renders first; focus stays on the provider choice.
    void current.ui?.focus?.(['provider'], { anyVisibility: true });
    return true;
  };

  const handleSessionEvent = (event) => {
    if (event?.type === 'state' && event.state === 'connecting')
      voiceEnabled = true;
    if (event?.type === 'state' && ['idle', 'error'].includes(event.state)) {
      voiceEnabled = false;
    }
    // The host still observes the mounted provider's neutral session events.
    options.onSessionEvent?.(event);
  };

  const sendTextCommand = (text) => {
    if (disposed) return false;
    return current.session.sendText(text);
  };

  const api = {
    // The shared action surface is independent of an active voice connection.
    runner: options.runner,
    supportedProviders,
    signal: lifetime.signal,
    get provider() {
      return provider;
    },
    get session() {
      return current?.session;
    },
    get status() {
      return current?.status ?? current?.session.state ?? 'idle';
    },
    get state() {
      return current?.session.state ?? 'idle';
    },
    get disposed() {
      return disposed;
    },
    start: (settings) => !disposed && current.session.start(settings),
    stop,
    destroy,
    isActive: () => !disposed && current.session.isActive(),
    sendTextCommand,
    sendText: sendTextCommand,
    notifyMapEvent: (event) => !disposed && current.session.sendMapEvent(event),
  };
  // Existing diagnostic and controller accessors continue to reflect the active provider.
  const facade = new Proxy(api, {
    get(target, name, receiver) {
      if (Reflect.has(target, name)) return Reflect.get(target, name, receiver);
      const value = current?.[name];
      return typeof value === 'function' ? value.bind(current) : value;
    },
  });
  function mount(presentation = null) {
    voiceEnabled = false;
    const generation = ++mountGeneration;
    current = bind({
      ...options,
      signal: lifetime.signal,
      resetExisting: false,
      disposeRunner: false,
      provider,
      supportedProviders,
      onProviderChange: selectProvider,
      onSessionEvent: (event) => {
        if (!disposed && generation === mountGeneration)
          handleSessionEvent(event);
      },
      createSession: factories[provider],
      presentation,
    });
    window.__gevVoiceCommands = facade;
  }
  mount();
  options.signal?.addEventListener('abort', destroy, { once: true });
  if (options.signal?.aborted) destroy();
  return facade;
}
