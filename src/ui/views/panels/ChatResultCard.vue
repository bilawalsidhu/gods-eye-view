<script setup>
import { computed } from 'vue';
import { sentenceCase, t } from '../../../i18n/index.js';
import { answerSlots } from '../../answerSlots.js';
import UiChip from '../../kit/UiChip.vue';
import VoiceResultRows from './VoiceResultRows.vue';

// One tool result under the chat reply it belongs to, as the turn's tool
// gave it (formatResultCardView in src/voice/voiceCardPresentation.js): the
// counted title, its chips, lines and ranked rows. Kept with the message, so
// an older reply's rows still open the items they listed. Its text stays in
// the language it was made in, so `dir` is that language's direction, not the
// page's; a note worded again later has its own (`noteDirs`).
// An application's body for the result's `kind` (answerSlots) replaces the
// title, chips, lines and notes; the numbered rows stay.
const props = defineProps({ result: { type: Object, required: true } });
const Body = computed(() => answerSlots.cardBodies[props.result.kind] ?? null);
</script>

<template>
  <section class="gev-chat-result" :data-coverage="result.coverageStatus || undefined" :data-tool="result.tool || undefined">
    <component :is="Body" v-if="Body" :card="result" surface="chat" />
    <template v-else>
    <div class="gev-chat-result-title" :dir="result.dir">{{ result.title }}</div>
    <div class="gev-chat-result-chips" :hidden="!result.chips?.length"><UiChip v-for="(chip, index) in result.chips" :key="index" class="gev-voice-card-chip" :dir="result.dir" :data-tone="result.chipTones?.[index] ?? chip">{{ result.chipTones?.[index] ? sentenceCase(chip) : chip }}</UiChip></div>
    <ul class="gev-chat-result-lines" :hidden="!result.lines?.length"><li v-for="(line, index) in result.lines" :key="index" :dir="result.dir">{{ line }}</li></ul>
    </template>
    <VoiceResultRows :result="result" />
    <details v-if="!Body" class="gev-chat-result-notes" :hidden="!result.notes?.length">
      <summary>{{ t('NOTES & SOURCES') }}</summary>
      <ul class="gev-chat-result-lines"><li v-for="(note, index) in result.notes" :key="index" :dir="result.noteDirs?.[index]">{{ note }}</li></ul>
    </details>
  </section>
</template>
