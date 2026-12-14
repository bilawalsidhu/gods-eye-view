<script setup>
import { sentenceCase, t } from '../../../i18n/index.js';
import UiChip from '../../kit/UiChip.vue';
import VoiceResultRows from './VoiceResultRows.vue';

// One tool result under the chat reply it belongs to, as the turn's tool
// gave it (formatResultCardView in src/voice/voiceCardPresentation.js): the
// counted title, its chips, lines and ranked rows. Kept with the message, so
// an older reply's rows still open the items they listed.
defineProps({ result: { type: Object, required: true } });
</script>

<template>
  <section class="gev-chat-result" :data-coverage="result.coverageStatus || undefined" :data-tool="result.tool || undefined">
    <div class="gev-chat-result-title">{{ result.title }}</div>
    <div class="gev-chat-result-chips" :hidden="!result.chips?.length"><UiChip v-for="(chip, index) in result.chips" :key="index" :data-tone="result.chipTones?.[index] ?? chip">{{ result.chipTones?.[index] ? sentenceCase(chip) : chip }}</UiChip></div>
    <ul class="gev-chat-result-lines" :hidden="!result.lines?.length"><li v-for="(line, index) in result.lines" :key="index">{{ line }}</li></ul>
    <VoiceResultRows :result="result" />
    <details class="gev-chat-result-notes" :hidden="!result.notes?.length">
      <summary>{{ t('NOTES & SOURCES') }}</summary>
      <ul class="gev-chat-result-lines"><li v-for="(note, index) in result.notes" :key="index">{{ note }}</li></ul>
    </details>
  </section>
</template>
