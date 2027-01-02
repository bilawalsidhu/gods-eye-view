<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { formatNumber, msg, t } from '../../../i18n/index.js';
import { prefersReducedMotion } from '../../../reducedMotion.js';
import { answerSlots } from '../../answerSlots.js';
import { vOwnedValue } from '../../rail/ownedValue.js';
import { useVoiceStore } from '../../stores/voice.js';
import { ASSISTANT_NAME } from '../../../voice/control.js';
import ChatResultCard from './ChatResultCard.vue';
import PanelLayoutButtons from './PanelLayoutButtons.vue';
import UiPanelHeader from '../../kit/UiPanelHeader.vue';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiCollapseButton from '../../kit/UiCollapseButton.vue';
import UiCloseButton from '../../kit/UiCloseButton.vue';
import UiEmpty from '../../kit/UiEmpty.vue';
import UiSelect from '../../kit/UiSelect.js';

// The typed chat in the command dock, as its owner (src/voice/chatControl.js)
// writes the voice control presenter. Messages arrive apart from the view, so
// a reply revealed frame by frame renders only this list.
const props = defineProps({ view: { type: Object, required: true } });
const store = useVoiceStore();
const { controls, chat: messages } = storeToRefs(store);
const emit = (name, ...args) => controls.value?.emit(name, ...args);
const list = ref(null);
const layerChoice = ref('');
// An application's line under each reply (answerSlots). A list, so that no
// footer leaves no node in the markup; it sits on the line of the tag before
// it, as a line break there would add a whitespace node.
const footersFor = (message) =>
  message.role === 'assistant' && answerSlots.replyFooter
    ? [answerSlots.replyFooter]
    : [];

// What the draft carries: its attachments and a map item it refers to.
const attachedCount = computed(
  () =>
    props.view.chat.attachments.length +
    (props.view.chat.draftReferenceName ? 1 : 0),
);

// The browser cuts a longer paste at the box's limit without a word, so near it
// the box counts what it holds.
const MESSAGE_MAX = 4000;
const written = ref(0);
watch(
  () => props.view.chat.draftRevision,
  () => (written.value = props.view.chat.draft?.length ?? 0),
  { immediate: true },
);
const onInput = ({ target }) => {
  written.value = target.value.length;
  emit('chat-input', target.value);
};

// Keep the newest message in view as the conversation grows, while the
// reader is at the bottom: one who scrolled up to read stays there until
// they send. The position is read on scroll, not on every reveal frame.
let stuck = true;
const onListScroll = () => {
  const el = list.value;
  if (el) stuck = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
};
// A send is a new newest user message. The log is capped, so a full one
// does not grow as it takes a message: compare ids, not lengths.
const lastSent = (list) => list?.findLast((entry) => entry.role === 'user')?.id;
watch(messages, (next, previous) => {
  const sent =
    next.at(-1)?.role === 'user' && lastSent(next) !== lastSent(previous);
  if (!stuck && !sent) return;
  void nextTick(() => {
    if (list.value) list.value.scrollTop = list.value.scrollHeight;
  });
});

// A shorter chat (Shrink, a panel opened above it) keeps it in view too.
watch(list, (el, _, onCleanup) => {
  if (!el || typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(() => {
    if (stuck && messages.value?.length) el.scrollTop = el.scrollHeight;
  });
  observer.observe(el);
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });

// Arrow keys only move the layer choice (a closed select changes on each
// press on Windows and Linux); the Attach button or Enter attaches it.
function attachLayer() {
  const value = layerChoice.value;
  layerChoice.value = '';
  if (value) emit('chat-layer', value);
}

// Until the first message, the input suggests one question at a time. It
// keeps turning while focused, as opening chat focuses it; text typed over it
// hides it. With reduced motion the first one stays.
const EXAMPLE_MS = 6000;
const EXAMPLES = [
  msg("What's flying over London right now?"),
  msg('Where are the biggest fires today?'),
  msg('Show ships near Rotterdam'),
  msg('Any strong earthquakes this week?'),
  msg('Take me to Tokyo'),
];
// The minimized bar is too narrow for them.
const suggestsExamples = () =>
  props.view.chat.empty && !props.view.chat.minimized;
const example = ref(0);
let exampleTimer;
const stopExamples = () => clearInterval(exampleTimer);
watch(
  () => props.view.chat.open && suggestsExamples(),
  (suggesting) => {
    stopExamples();
    if (!suggesting || prefersReducedMotion()) return;
    exampleTimer = setInterval(() => {
      example.value = (example.value + 1) % EXAMPLES.length;
    }, EXAMPLE_MS);
  },
  { immediate: true },
);
onBeforeUnmount(stopExamples);
const placeholder = () =>
  suggestsExamples()
    ? t('Try “{example}”', { example: t(EXAMPLES[example.value]) })
    : t('Ask GEV anything about the map…');

const quickPrompts = () => [t('Fly to Tokyo'), t('Show live flights')];

// Render **bold** inline emphasis safely without v-html; plain text and
// unmatched markers pass through verbatim.
function inlineRuns(value) {
  const text = typeof value === 'string' ? value : '';
  if (!text.includes('**')) return [{ text, bold: false }];
  const runs = [];
  const pattern = /\*\*([^\n*]+?)\*\*/g;
  let last = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last)
      runs.push({ text: text.slice(last, match.index), bold: false });
    runs.push({ text: match[1], bold: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last), bold: false });
  return runs.length ? runs : [{ text, bold: false }];
}
</script>

<template>
  <section id="gev-chat-panel" :hidden="!props.view.chat.open" :data-minimized="props.view.chat.minimized ? 'true' : undefined" :data-floating="props.view.placement?.floating ? 'true' : undefined" :data-dragging="props.view.placement?.dragging ? 'true' : undefined" :aria-label="t('AI chat')">
    <UiPanelHeader tag="header" class="gev-chat-header" :title="t('GEV CHAT')">
      <template #actions>
        <UiButton variant="icon" id="gev-chat-recent-button" :aria-label="t('Recent')" :title="t('Recent')" aria-controls="gev-chat-recent-list" :aria-expanded="String(props.view.chat.recentOpen)" @click="emit('chat-recent-toggle')" @keydown="emit('chat-recent-keydown', $event)"><UiIcon name="history" :size="16" /></UiButton>
        <UiButton v-if="props.view.panel" variant="icon" id="gev-voice-settings-button" :aria-label="t('Settings')" :title="t('Settings')" aria-controls="gev-voice-panel" :aria-expanded="String(props.view.voicePanel.settingsExpanded)" @click="emit('settings-button')"><UiIcon name="settings" :size="16" /></UiButton>
        <UiButton v-if="props.view.placement?.expandable" variant="icon" id="gev-chat-expand" :pressed="Boolean(props.view.placement.expanded)" :aria-label="t('Expand chat to a full-height column')" :title="props.view.placement.expanded ? t('Shrink') : t('Expand')" @click="emit('panel-expand')"><UiIcon :name="props.view.placement.expanded ? 'close_fullscreen' : 'open_in_full'" :size="16" /></UiButton>
      </template>
      <template #collapse><PanelLayoutButtons :floating="props.view.placement?.floating" @dock="emit('panel-dock')" :minimized="props.view.chat.minimized" @minimize="emit('chat-minimize')" /></template>
      <template #close><UiCloseButton id="gev-chat-close" :label="t('Close chat')" :title="t('Close chat')" @click="emit('chat-close')" /></template>
    </UiPanelHeader>
    <div id="gev-chat-recent-list" role="group" :aria-label="t('Recent')" :hidden="!props.view.chat.recentOpen" @keydown="emit('chat-recent-keydown', $event)">
      <UiButton v-for="question in props.view.chat.recent" :key="question" :title="question" @click="emit('chat-recent-pick', question)">{{ question }}</UiButton>
      <UiEmpty v-if="!props.view.chat.recent.length" :title="t('No recent questions')" />
    </div>
    <div id="gev-chat-messages" ref="list" role="log" :aria-label="t('Conversation')" aria-live="polite" :aria-busy="props.view.chat.busy || props.view.chat.revealing ? 'true' : undefined" @scroll.passive="onListScroll">
      <div id="gev-chat-empty" :hidden="!props.view.chat.empty">
        <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><ellipse cx="12" cy="12" rx="4" ry="10"></ellipse><path d="M2 12h20"></path></svg>
        <h3>{{ t('Explore with a question') }}</h3>
        <p>{{ t('Find a place, explore live data, or change your view.') }}</p>
        <UiButton v-for="prompt in quickPrompts()" :key="prompt" :hidden="!props.view.chat.quickChecked" @click="emit('chat-prompt', prompt)">{{ prompt }}</UiButton>
      </div>
      <div v-for="message in messages" :key="message.id" class="gev-chat-message" :data-role="message.role">
        <small>{{ message.role === 'user' ? t('YOU') : ASSISTANT_NAME }}</small><span v-if="message.text || message.attachments?.length || !message.results?.length"><template v-if="message.role === 'assistant'"><template v-for="(run, index) in inlineRuns(message.text)" :key="index"><strong v-if="run.bold">{{ run.text }}</strong><template v-else>{{ run.text }}</template></template></template><template v-else>{{ message.text }}</template><span v-for="(name, index) in message.attachments ?? []" :key="index" class="gev-chat-message-attachment"><UiIcon name="attach_file" :size="12" />{{ name }}</span></span>
        <div v-if="message.results?.length" class="gev-chat-results"><ChatResultCard v-for="(result, index) in message.results" :key="result.callId ?? index" :result="result" /></div><component :is="footer" v-for="footer in footersFor(message)" :key="'footer'" class="gev-chat-reply-footer" :results="message.toolResults ?? []" surface="chat" />
      </div>
    </div>
    <p id="gev-chat-status" role="status">{{ props.view.chat.status }}</p>
    <!-- Stays under the status for the whole conversation. -->
    <p v-if="props.view.chat.authNote" id="gev-chat-auth-note">{{ props.view.chat.authNote }}</p>
    <div id="gev-chat-attachments" :aria-label="t('Attachments')" :hidden="!props.view.chat.attachments.length && !props.view.chat.draftReferenceName">
      <component :is="answerSlots.attachmentsNote" v-if="answerSlots.attachmentsNote && attachedCount" class="gev-chat-attachments-note" :count="attachedCount" />
      <span v-if="props.view.chat.draftReferenceName" class="chat-map-reference">{{ props.view.chat.draftReferenceName }}</span>
      <UiButton v-for="item in props.view.chat.attachments" :key="item.key" :disabled="props.view.chat.locked" :aria-label="`${t('Remove attachment')}: ${item.name}`" @click="emit('chat-attachment-remove', item.key)"><UiIcon v-if="item.icon" :name="item.icon" :size="null" />{{ item.name }} <UiIcon name="close" :size="12" /></UiButton>
    </div>
    <div id="gev-chat-attach-menu" :hidden="!props.view.chat.attachMenuOpen" @keydown="emit('chat-attach-keydown', $event)">
      <label for="gev-chat-layer">{{ t('Attach a map layer') }}</label>
      <div id="gev-chat-layer-row">
        <UiSelect id="gev-chat-layer" v-model="layerChoice" :disabled="props.view.chat.locked" @keydown.enter.prevent="attachLayer()">
          <option value="">{{ t('Choose a layer…') }}</option>
          <option v-for="layer in props.view.chat.layers" :key="layer.value" :value="layer.value">{{ layer.label }}</option>
        </UiSelect>
        <UiButton id="gev-chat-layer-attach" :disabled="props.view.chat.locked || !layerChoice" @click="attachLayer()">{{ t('Attach layer') }}</UiButton>
      </div>
      <UiButton id="gev-chat-file-button" :disabled="props.view.chat.locked" @click="emit('chat-file-button')">{{ t('Attach a file') }}</UiButton>
      <p>{{ t('TXT, Markdown, CSV, JSON or GeoJSON · up to 10 KB in total. Attachments are sent to your AI provider with your message.') }}</p>
      <input id="gev-chat-file" type="file" accept=".txt,.md,.csv,.json,.geojson" multiple hidden @change="emit('chat-files', $event.target)" />
    </div>
    <aside id="gev-chat-mini-reply" :hidden="!props.view.chat.miniReply" :aria-label="t('Latest AI response')">
      <header><span class="gev-chat-mini-title"><span class="gev-chat-drag-grip" aria-hidden="true"><svg viewBox="0 0 10 14" width="10" height="14" fill="currentColor"><circle cx="3" cy="3" r="1.1"></circle><circle cx="7" cy="3" r="1.1"></circle><circle cx="3" cy="7" r="1.1"></circle><circle cx="7" cy="7" r="1.1"></circle><circle cx="3" cy="11" r="1.1"></circle><circle cx="7" cy="11" r="1.1"></circle></svg></span><span translate="no">{{ ASSISTANT_NAME }}</span></span><UiButton id="gev-chat-expand-reply" :aria-label="t('Expand conversation')" :title="t('Expand conversation')" @click="emit('chat-restore')"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M14 4h6v6m0-6-7 7M10 20H4v-6m0 6 7-7"></path></svg></UiButton></header>
      <p id="gev-chat-mini-text" aria-live="polite"><template v-for="(run, index) in inlineRuns(props.view.chat.miniReply)" :key="index"><strong v-if="run.bold">{{ run.text }}</strong><template v-else>{{ run.text }}</template></template></p>
    </aside>
    <div id="gev-chat-suggestions" :aria-label="t('Command suggestions')" :hidden="!props.view.chat.suggestions.length">
      <div v-for="group in props.view.chat.suggestions" :key="group.label">
        <small>{{ group.label }}</small>
        <UiButton v-for="command in group.items" :key="command" :title="command" @click="emit('chat-suggestion', command)">{{ command }}</UiButton>
      </div>
    </div>
    <form id="gev-chat-form" @submit.prevent="emit('chat-submit')">
      <span class="gev-chat-drag-grip" aria-hidden="true"><svg viewBox="0 0 10 14" width="10" height="14" fill="currentColor"><circle cx="3" cy="3" r="1.1"></circle><circle cx="7" cy="3" r="1.1"></circle><circle cx="3" cy="7" r="1.1"></circle><circle cx="7" cy="7" r="1.1"></circle><circle cx="3" cy="11" r="1.1"></circle><circle cx="7" cy="11" r="1.1"></circle></svg></span>
      <UiCollapseButton id="gev-chat-restore" :expanded="!props.view.chat.minimized" controls="gev-chat-messages" :label="t('Expand chat')" @click="emit('chat-restore')" />
      <UiButton id="gev-chat-attach" :disabled="props.view.chat.busy" :aria-label="t('Add attachment')" :aria-expanded="String(props.view.chat.attachMenuOpen)" aria-controls="gev-chat-attach-menu" @click="emit('chat-attach-toggle')" @keydown="emit('chat-attach-keydown', $event)"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m8 12 6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l9-9"></path></svg></UiButton>
      <textarea id="gev-chat-input" v-owned-value="{ text: props.view.chat.draft, revision: props.view.chat.draftRevision }" :rows="props.view.chat.rows" :maxlength="MESSAGE_MAX" :aria-label="t('Message GEV')" :placeholder="placeholder()" @input="onInput" @keydown="emit('chat-keydown', $event)"></textarea>
      <output v-if="written >= MESSAGE_MAX * 0.9" id="gev-chat-length" for="gev-chat-input" :data-full="String(written >= MESSAGE_MAX)">{{ formatNumber(written) }} / {{ formatNumber(MESSAGE_MAX) }}</output>
      <UiButton variant="primary" id="gev-chat-send" :type="props.view.chat.busy ? 'button' : 'submit'" :disabled="props.view.chat.sendDisabled" :data-busy="String(props.view.chat.busy)" :aria-label="props.view.chat.busy ? t('Stop reply') : t('Send message')" :title="props.view.chat.busy ? t('Stop reply') : t('Send message')" @click="props.view.chat.busy && emit('chat-stop')"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path class="gev-chat-enter-icon" d="M19 5v8H5m5-5-5 5 5 5"></path><rect class="gev-chat-stop-icon" x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none"></rect></svg></UiButton>
    </form>
  </section>
</template>
