import { nextTick } from 'vue';
import { useOmnibarStore } from '../ui/stores/omnibar.js';
import { applicationPinia } from '../ui/vueRuntime.js';
import {
  bindAssistantPanelLayout,
  createAssistantPanelPlacement,
} from './panelLayout.js';
import { bindChatControl } from './chatControl.js';
import { bindOutlineOutcomes } from './outlineOutcomes.js';
import { bindVoiceMiniPreview } from './voiceMiniPreview.js';
import { createVoiceControl, voiceStatusLabel } from './control.js';
import { createVoiceSession, isStoppable } from './session.js';
import { VoiceCardControls } from './voiceCard.js';
import { PointerReticle } from './pointerReticle.js';
import { VOICE_PROVIDERS } from './providerCapabilities.js';
import { onLocaleChange, t, translateKnown } from '../i18n/index.js';
import { preloadPlaceNames } from '../ui/placeNames.js';

/**
 * Actions whose success selects an entity on the map, and the identity each
 * result names it by.
 */
const SELECTION_ACTIONS = new Map([
  [
    'select_nearest_aircraft',
    (result) => ({
      layerId: result.layerId,
      id: result.aircraft?.id,
      label: result.label || result.aircraft?.callsign,
    }),
  ],
  [
    'track_entity',
    (result) => ({
      layerId: result.layerId,
      id: result.id,
      label: result.label,
      lat: result.latitude,
      lon: result.longitude,
    }),
  ],
]);

function createDefaultReticle(pointer) {
  const element = pointer?.element;
  if (!element?.ownerDocument) return null;
  return new PointerReticle({
    rectOf: () => element.getBoundingClientRect?.() || null,
  });
}

/** Bind common controls to a supplied voice-session adapter. */
export function createVoiceCommands({
  runner,
  dataManager,
  annotations = null,
  createSession,
  createController,
  createTextSession,
  createChatSettings,
  backend,
  signal,
  debugSink,
  createControl = createVoiceControl,
  resetExisting = true,
  disposeRunner = true,
  provider,
  supportedProviders,
  onProviderChange,
  onSessionEvent,
  canStartVoice,
  createCard = (options) => new VoiceCardControls(options),
  // Cockpit's own state; Context stays hidden while it runs.
  styleManager = null,
  // Opens a selection's card in the Context panel, as a click does
  // (`createContextCardOpener` in src/ui/stores/entityCard.js); the app
  // hands it in. Without one, selections open no card.
  contextCard = null,
  pointer = null,
  referents = null,
  createReticle = createDefaultReticle,
  panelHost = null,
  nativePanelProvider = null,
  // Chat's Settings, carried across a provider switch.
  presentation = null,
}) {
  if (resetExisting) window.__gevVoiceCommands?.stop?.({ removeUi: true });
  const ui = createControl(panelHost ? { panel: true } : {});
  let actionObserver;
  let panelMount;
  let chat;
  let session;
  const chatSettings =
    panelHost && !createTextSession && createChatSettings
      ? createChatSettings({
          ui,
          voiceProvider: nativePanelProvider || provider,
          invalidate: () => {
            session?.stop();
            chat?.reset();
          },
        })
      : null;
  session = createVoiceSession({
    runner,
    canStart: (options) => options?.textOnly || canStartVoice?.() !== false,
    signal,
    createAdapter: (hooks) => {
      if (panelHost) actionObserver = panelHost.observeActions(hooks);
      return createSession({
        ...hooks,
        ...(actionObserver ? { runAction: actionObserver.runAction } : {}),
        runner,
        ui,
        dataManager,
        backend,
        debugSink,
        createController,
        ...(createTextSession
          ? { createTextSession }
          : chatSettings
            ? {
                createTextSession: (options) =>
                  chatSettings.createTextSession({
                    ...options,
                    provider: nativePanelProvider || provider,
                  }),
              }
            : {}),
        pointer,
        radioLayer: dataManager?.layers?.get('radio')?.module || null,
      });
    },
  });
  const adapter = session.adapter;
  const capabilities = adapter.capabilities || {};
  // Result cards name countries and seas in the UI language.
  void preloadPlaceNames();
  const offLocale = onLocaleChange(() => void preloadPlaceNames());
  const offProvider = onProviderChange
    ? ui.on('provider-change', (value) => onProviderChange(value))
    : null;
  if (onProviderChange) {
    ui.update('provider', {
      ...(supportedProviders && {
        options: supportedProviders.map((name) => ({
          value: name,
          label: VOICE_PROVIDERS[name].label,
        })),
      }),
      value: provider,
      title: () =>
        [
          t('Changing provider reconnects voice if it is on.'),
          capabilities.advisoryLimit,
        ]
          .filter(Boolean)
          .join(' '),
    });
    ui.update('root', { provider });
  }
  const hasProviderChoice = Boolean(
    onProviderChange && supportedProviders?.length > 1,
  );
  ui.update('provider', { hidden: !hasProviderChoice });
  ui.update('root', { providerChoice: String(hasProviderChoice) });
  ui.update('tier', { hidden: !capabilities.costControls });
  ui.update('cost', { hidden: !capabilities.costControls });
  if (!capabilities.pushToTalk) {
    ui.update('button', { label: () => t('Toggle voice control') });
    ui.update('help', { text: () => t('Activate to toggle voice') });
  }
  // Retain the existing controller's inspection surface for browser tools.
  const controls = adapter.controller || session;
  controls.session = session;
  controls.ui = ui;
  const updateStatus = session.subscribe((event) => {
    if (event.type !== 'state') return;
    ui.update('root', {
      status: event.state,
      ...(event.state === 'error' && { errorDismissed: false }),
    });
    // States are machine values; only the label is translated.
    ui.update('status', { text: () => voiceStatusLabel(event.state) });
    // The portable session reports 'Voice off' in English: show the idle
    // label instead. Other details are provider messages; one that keeps its
    // English catalog text is worded again in the current language.
    const idle = event.state === 'idle';
    const source = event.sourceDetail ?? event.detail;
    const detail = () =>
      source === 'Voice off'
        ? ''
        : event.sourceDetail
          ? event.sourceParams
            ? t(event.sourceDetail, event.sourceParams)
            : translateKnown(event.sourceDetail)
          : event.detail;
    ui.update('detail', {
      text: () => detail() || (idle ? t('Voice off') : t('Voice active')),
    });
    // A typed chat session is not the microphone.
    ui.update('button', {
      pressed: session.isActive() && !adapter.getStartOptions?.().textOnly,
    });
    ui.update('error', {
      text: () =>
        event.state === 'error'
          ? detail() || t('Voice could not be started.')
          : '',
      // "Check microphone permission" is wrong advice for a missing key.
      hint: () => !(event.state === 'error' && event.missingKey === true),
    });
  });
  // Captions, plan and result card nested in the control; it only reads
  // provider-neutral session events. In the voice panel the card is the
  // Preview's content, so the last reply stays until the next turn replaces
  // it; only the card floating on the control hides when idle.
  const card = createCard({
    ui,
    ...(panelHost
      ? { onRender: () => panelMount?.panel.sync(), idleMs: null }
      : {}),
  });
  panelMount = panelHost?.mount({
    ui,
    card,
    session,
    observer: actionObserver,
    nativeProvider: nativePanelProvider,
  });
  // Typed chat turns belong to the chat panel, not the voice card or panel.
  const voicePresentation = (handle) => (event) => {
    if (event.type !== 'state' && adapter.getStartOptions?.().textOnly) return;
    handle(event);
  };
  const updatePanel = panelMount
    ? session.subscribe(voicePresentation(panelMount.handle))
    : null;
  const updateCard =
    card && !panelMount
      ? session.subscribe(voicePresentation((event) => card.handle(event)))
      : null;
  controls.voiceCard = card;
  if (panelMount) {
    controls.voicePanel = panelMount.panel;
    // An explicit, successful show hands the frame from chat to the voice
    // panel, which chat's open state hides. Closing chat keeps its typed
    // session, running turn and messages; reopening chat restores them.
    // Focus held in chat (its composer, or chat Settings' Back) would be
    // left on a hidden control, so it moves to the panel's view, as the
    // panel's own tabs do; focus anywhere else stays where it is.
    controls.captureVoicePanelOperation = () => {
      const operation = panelMount.captureOperation();
      return {
        ...operation,
        show(view, open = true) {
          const focused = globalThis.document?.activeElement;
          const inChat =
            Boolean(focused) &&
            (ui.element('chatPanel')?.contains?.(focused) ||
              focused === ui.element('chatBack'));
          const result = operation.show(view, open);
          if (!open || !result.ok) return result;
          chat?.close();
          if (inChat)
            void ui.focus(
              result.view === 'settings'
                ? ['settingsTab', 'voiceBack', 'settingsClose']
                : ['previewTab', 'settingsTab', 'settingsClose'],
            );
          return result;
        },
      };
    };
    controls.getVoicePanelState = panelMount.snapshot;
    controls.getVoicePreferences = panelHost.snapshot;
  }
  // Point-and-ask: the reticle follows turn events; pointer and referents are
  // session-scoped, so a session that ends forgets both.
  const reticle = pointer ? createReticle(pointer) : null;
  const updatePointer = session.subscribe((event) => {
    reticle?.handle(event);
    // A failed typed turn ends only that reply; its conversation continues.
    if (
      event.type === 'state' &&
      (event.state === 'idle' ||
        (event.state === 'error' && !adapter.getStartOptions?.().textOnly))
    ) {
      pointer?.clear();
      referents?.clear();
      // Conversation memory ("those", "the last answer") ends with the
      // session; area handles live for the page.
      runner.resetConversation?.();
    }
  });
  controls.pointer = pointer;
  controls.referents = referents;
  // Forward last: a host observer may synchronously replace or stop this mount.
  const forwardEvents = onSessionEvent
    ? session.subscribe(onSessionEvent)
    : null;
  // Voice and chat share one spot: docked, or where the person dragged either
  // of them until chat is next opened.
  const placement = panelMount ? createAssistantPanelPlacement({ ui }) : null;
  chat = panelMount
    ? bindChatControl({
        ui,
        session,
        dataManager,
        onOpen: () => panelMount?.panel.close(),
        onFreshOpen: () => placement?.reset(),
        placement,
      })
    : null;
  // After the card and chat, which hold a result before its outlines settle.
  const offOutlines = bindOutlineOutcomes({
    annotations,
    session,
    onOutcome: (outcome) => {
      card?.outline(outcome);
      chat?.outline(outcome);
    },
    onEvent: (event) =>
      session.sendMapEvent({ type: 'map_annotation_outline', ...event }),
  });
  chat?.restorePresentation(presentation);
  controls.chatPresentation = () => chat?.presentation() ?? null;
  function minimizeVoicePanel() {
    const panel = ui.element('voicePanel');
    const holdsFocus = panel?.contains?.(globalThis.document?.activeElement);
    ui.update('voicePanel', { minimized: true });
    // Keep focus on the bar's expand button, not the mic (Space there would
    // end voice), without a keyboard ring.
    if (holdsFocus)
      void nextTick(() =>
        panel
          ?.querySelector?.('[data-layout-minimize]')
          ?.focus?.({ focusVisible: false }),
      );
  }
  const layouts = panelMount
    ? [
        bindAssistantPanelLayout({
          ui,
          name: 'chatPanel',
          placement,
          handle:
            '.gev-chat-header, #gev-chat-mini-reply > header, #gev-chat-panel[data-minimized="true"] #gev-chat-form',
        }),
        bindAssistantPanelLayout({
          ui,
          name: 'voicePanel',
          placement,
          handle: '.gev-voice-panel-header',
        }),
        () => placement.destroy(),
        ui.on('voice-minimize', () => {
          if (ui.state.voicePanel.minimized)
            ui.update('voicePanel', { minimized: false });
          else minimizeVoicePanel();
        }),
      ]
    : // The card floating on the control docks at the same corner.
      [bindAssistantPanelLayout({ ui, name: 'card' })];
  // The Context card generation each selection was asked at, by call, so a
  // slow selection never replaces a card picked since.
  const askedAt = new Map();
  const callKey = (event) => event.callId ?? event.name;
  const cockpitActive = () =>
    typeof styleManager?.getCockpitState === 'function'
      ? styleManager.getCockpitState()?.active === true
      : globalThis.document?.body?.classList?.contains('cockpit-mode') === true;
  layouts.push(
    session.subscribe((event) => {
      if (!SELECTION_ACTIONS.has(event.name)) return;
      if (event.type === 'action-call') {
        askedAt.set(callKey(event), contextCard?.generation?.() ?? null);
        return;
      }
      if (event.type !== 'action-result') return;
      const since = askedAt.get(callKey(event)) ?? null;
      askedAt.delete(callKey(event));
      if (event.result?.ok !== true) return;
      contextCard?.show?.(SELECTION_ACTIONS.get(event.name)(event.result), {
        since,
        cockpitActive: cockpitActive(),
      });
    }),
  );
  const unbindMiniPreview = panelMount
    ? bindVoiceMiniPreview({ ui, session })
    : null;
  const startVoice = () => {
    if (panelMount?.panel.snapshot().previewEnabled)
      panelMount.panel.select('preview');
    void session.start({ pushToTalk: false });
  };
  const buttonHandler = () => {
    if (canStartVoice?.() === false || adapter.ignoreButtonClick?.()) return;
    chat?.close();
    if (session.isActive() && adapter.getStartOptions?.().textOnly) {
      session.stop();
      startVoice();
    } else if (session.isActive()) {
      const ticket = panelMount?.stopTicket();
      session.stop();
      panelMount?.closeAfterStop(ticket);
    } else startVoice();
  };
  const offButton = ui.on('button', buttonHandler);
  // The panel's close turns voice off, as chat's close ends the chat. A typed
  // session belongs to chat, which handles its own close.
  const offClose = ui.on('settings-close', () => {
    // A voice error the user closes is over too; stopping returns to idle.
    if (!isStoppable(session) || adapter.getStartOptions?.().textOnly) return;
    const ticket = panelMount?.stopTicket();
    session.stop();
    panelMount?.closeAfterStop(ticket);
  });
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    offLocale();
    offButton();
    offClose();
    offProvider?.();
    for (const off of layouts) off();
    unbindMiniPreview?.();
    chatSettings?.destroy();
    chat?.destroy();
    offOutlines();
    updateStatus();
    updateCard?.();
    updatePanel?.();
    panelMount?.destroy();
    actionObserver?.dispose();
    updatePointer();
    forwardEvents?.();
    reticle?.destroy();
    card?.destroy();
    if (disposeRunner) runner.dispose?.();
    ui.remove();
  };
  session.signal.addEventListener('abort', cleanup, { once: true });
  if (session.disposed) cleanup();
  else adapter.bindControls?.();
  window.__gevVoiceCommands = controls;
  // The omnibar runs the same actions directly, without a model.
  // A session already gone leaves the omnibar without a runner.
  if (!session.disposed) {
    const omnibar = useOmnibarStore(applicationPinia());
    omnibar.connectRunner((name, args, { signal, onArea } = {}) =>
      runner(name, args, { signal, onArea }),
    );
    session.signal.addEventListener(
      'abort',
      () => omnibar.connectRunner(null),
      { once: true },
    );
  }
  return controls;
}
