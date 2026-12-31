<script setup>
import { computed } from 'vue';
import { t } from '../../../i18n/index.js';
import { answerSlots } from '../../answerSlots.js';
import { ASSISTANT_NAME } from '../../../voice/control.js';
import UiChip from '../../kit/UiChip.vue';
import UiCloseButton from '../../kit/UiCloseButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import VoiceResultRows from './VoiceResultRows.vue';

// Captions, plan and result, as VoiceCardControls (src/voice/voiceCard.js)
// presents them. Captions update silently; the polite live region carries
// final replies and result titles only.
// An application's body for the result's `kind` (answerSlots) replaces the
// title, chips, lines and notes; the rows stay. Its footer is drawn under
// the result with the turn's tool results.
const props = defineProps({ card: { type: Object, required: true } });
const Body = computed(() => answerSlots.cardBodies[props.card.result.kind] ?? null);
// A list, so that no footer leaves no node in the markup; it sits on the line
// of the tag before it, as a line break there would add a whitespace node.
const footers = computed(() => (answerSlots.replyFooter ? [answerSlots.replyFooter] : []));
const emit = defineEmits(['dismiss']);
// A plan step's mark, by its state.
const STEP_ICONS = {
  pending: 'check_box_outline_blank',
  running: 'pending',
  done: 'check',
  failed: 'close',
  cancelled: 'close',
};
const stepMark = (status) => STEP_ICONS[status] ?? STEP_ICONS.pending;
</script>

<template>
  <section id="gev-voice-card" class="gev-voice-card ui-scroll" :hidden="!card.visible" :data-busy="card.busy == null ? undefined : String(card.busy)" :aria-label="t('Voice assistant')">
        <div class="gev-voice-card-header">
          <span class="gev-voice-card-kicker">{{ t('VOICE') }}</span>
          <span id="gev-voice-card-phase" class="gev-voice-card-phase">{{ card.phase }}</span>
          <UiCloseButton id="gev-voice-card-dismiss" class="gev-voice-card-dismiss" :label="t('Dismiss voice card')" @click="emit('dismiss')" />
        </div>
        <p id="gev-voice-card-user" class="gev-voice-card-caption" data-role="user" :hidden="!card.user.visible"><span id="gev-voice-card-user-who" class="gev-voice-card-who">{{ card.user.label }}</span><span id="gev-voice-card-user-text" class="gev-voice-card-text" dir="auto">{{ card.user.text }}</span></p>
        <p id="gev-voice-card-pointer" class="gev-voice-card-pointer" :hidden="!card.pointer.visible"><span id="gev-voice-card-pointer-kind" class="gev-voice-card-who">{{ card.pointer.kind }}</span><span class="gev-voice-card-sr">: </span><span id="gev-voice-card-pointer-text" class="gev-voice-card-pointer-label"><bdi>{{ card.pointer.text }}</bdi></span></p>
        <p id="gev-voice-card-assistant" class="gev-voice-card-caption" data-role="assistant" :hidden="!card.assistant.visible"><span class="gev-voice-card-who">{{ ASSISTANT_NAME }}</span><span id="gev-voice-card-assistant-text" class="gev-voice-card-text" dir="auto">{{ card.assistant.text }}</span></p>
        <ol id="gev-voice-card-plan" class="gev-voice-card-plan" :aria-label="t('Plan')" :hidden="card.steps.length === 0"><li v-for="(step, index) in card.steps" :key="step.key ?? index" class="gev-voice-card-step" :data-status="step.status">
          <UiIcon class="gev-voice-card-step-mark" :name="stepMark(step.status)" :size="null" /><span class="gev-voice-card-step-label">{{ step.label }}</span><span class="gev-voice-card-sr">{{ step.statusText ? `, ${step.statusText}` : '' }}</span><span v-if="step.detail" class="gev-voice-card-step-detail">{{ step.detail }}</span></li></ol>
        <div id="gev-voice-card-result" class="gev-voice-card-result" :hidden="!card.result.visible">
          <component :is="Body" v-if="Body" :card="card.result" surface="voice" />
          <template v-else>
          <div id="gev-voice-card-result-title" class="gev-voice-card-result-title" :dir="card.result.dir">{{ card.result.title }}</div>
          <div id="gev-voice-card-chips" class="gev-voice-card-chips" :hidden="card.result.chips.length === 0"><UiChip v-for="(chip, index) in card.result.chips" :key="index" class="gev-voice-card-chip" :dir="card.result.dir" :data-tone="card.result.chipTones?.[index] ?? chip">{{ chip }}</UiChip></div>
          <ul id="gev-voice-card-lines" class="gev-voice-card-lines"><li v-for="(line, index) in card.result.lines" :key="index" :dir="card.result.dir">{{ line }}</li></ul>
          </template>
          <VoiceResultRows :result="card.result" list-id="gev-voice-card-referents" />
          <details v-if="!Body" id="gev-voice-card-notes" class="gev-voice-card-notes" :hidden="card.result.notes.length === 0">
            <summary>{{ t('NOTES & SOURCES') }}</summary>
            <ul id="gev-voice-card-note-list" class="gev-voice-card-lines"><li v-for="(note, index) in card.result.notes" :key="index" :dir="card.result.dir">{{ note }}</li></ul>
          </details>
        </div><component :is="footer" v-for="footer in footers" :key="'footer'" :results="card.turnResults ?? []" surface="voice" />
        <div id="gev-voice-card-live" class="gev-voice-card-sr" aria-live="polite" aria-atomic="true">{{ card.announce }}</div>
      </section>
</template>
