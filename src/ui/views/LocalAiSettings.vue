<script setup>
import { computed, onUnmounted, ref, watch } from 'vue';
import UiSelect from '../kit/UiSelect.js';
import UiButton from '../kit/UiButton.vue';
import {
  formatModelBytes,
  selectedLocalModels,
} from '../../voice/localModelCache.js';
import {
  cancelLocalDownload,
  deleteLocalDownload,
  localDownloadState,
  refreshLocalDownload,
  startLocalDownload,
  subscribeLocalDownloads,
} from '../../voice/localDownloads.js';
import { t } from '../../i18n/index.js';

const props = defineProps({
  settings: { type: Object, required: true },
  edits: { type: Object, required: true },
  setField: { type: Function, required: true },
});
const value = (name) => props.edits[name] ?? props.settings[name].value;
const local = computed(() => value('GEV_AI_PROVIDER') === 'local');
const profile = computed(() => value('LOCAL_AI_PROFILE'));
const language = computed(() => value('LOCAL_AI_LANGUAGE'));
const models = computed(() =>
  local.value
    ? selectedLocalModels({
        profile: profile.value,
        language: language.value,
      })
    : [],
);
const revision = ref(0);
onUnmounted(subscribeLocalDownloads(() => revision.value++));
watch(
  models,
  (list) => {
    for (const model of list) void refreshLocalDownload(model);
  },
  { immediate: true },
);

function cardFor(model) {
  const state = localDownloadState(model);
  const busy = state.status === 'downloading';
  const ready = state.status === 'ready';
  const failed = state.status === 'error';
  const checking = state.status === 'checking';
  const label = busy
    ? t('CANCEL')
    : ready
      ? t('DOWNLOADED ✓')
      : failed
        ? t('RETRY DOWNLOAD')
        : t('DOWNLOAD');
  const status = busy
    ? `${Math.min(100, Math.floor((state.loaded / state.total) * 100))}% · ${formatModelBytes(state.loaded)} / ${formatModelBytes(state.total)}`
    : (state.error && t(state.error)) ||
      (ready
        ? t('Saved in this browser')
        : checking
          ? t('Checking browser cache…')
          : state.loaded
            ? t('{size} · partially downloaded', {
                size: formatModelBytes(state.total),
              })
            : formatModelBytes(state.total));

  const kind = {
    chat: t('AI MODEL'),
    recognition: t('SPEECH RECOGNITION'),
    speech: t('VOICE'),
  }[model.kind];
  return { model, kind, state, busy, ready, checking, label, status };
}
const cards = computed(() => {
  // Download progress lives outside Vue and survives closing the dialog.
  void revision.value;
  return models.value.map(cardFor);
});
const choices = computed(() =>
  [
    [
      'GEV_AI_PROVIDER',
      t('AI provider'),
      [
        ['openai', 'OpenAI'],
        ['local', t('Local — no API key')],
      ],
    ],
    [
      'LOCAL_AI_PROFILE',
      t('Local profile'),
      [
        ['low', 'low · Bonsai 1.7B / Whisper tiny'],
        ['balance', 'balance · Bonsai 4B / Whisper base'],
        ['max', 'max · Bonsai 8B / Whisper small'],
      ],
    ],
    [
      'LOCAL_AI_LANGUAGE',
      t('Voice language'),
      [
        ['ru', 'Русский · Piper Irina'],
        ['en', 'English · Piper Lessac'],
      ],
    ],
  ].slice(0, local.value ? 3 : 1),
);
</script>

<template>
  <div class="key-setup-ai">
    <label v-for="[name, label, options] in choices" :key="name">
      {{ label }}
      <UiSelect
        :data-ai-setting="name"
        :model-value="value(name)"
        :disabled="settings[name].external"
        :title="
          settings[name].external ? t('Configured externally') : undefined
        "
        @update:model-value="setField(name, $event)"
      >
        <option v-for="[id, text] in options" :key="id" :value="id">{{
          text
        }}</option>
      </UiSelect>
    </label>
    <template v-if="local">
      <div class="local-models">
        <div
          v-for="card in cards"
          :key="card.model.id"
          class="local-model"
          :data-local-model="card.model.id"
          :data-state="card.state.status"
        >
          <span class="local-model-kind">{{ card.kind }}</span>
          <strong>{{ card.model.title }}</strong>
          <span class="local-model-status" role="status">{{
            card.status
          }}</span>
          <progress
            v-if="card.busy"
            :max="card.state.total"
            :value="card.state.loaded"
            :aria-label="
              t('{model} download progress', { model: card.model.title })
            "
          ></progress>
          <div class="local-model-actions">
            <UiButton
              class="local-model-download"
              :disabled="card.ready || card.checking"
              :label="
                card.busy || card.ready
                  ? card.label
                  : t('Download {model}', { model: card.model.title })
              "
              @click="
                card.busy
                  ? cancelLocalDownload(card.model)
                  : startLocalDownload(card.model)
              "
              >{{ card.label }}</UiButton
            >
            <UiButton
              v-if="!card.busy && (card.ready || card.state.loaded)"
              class="key-setup-remove"
              :label="
                t('Remove {model} from browser cache', {
                  model: card.model.title,
                })
              "
              @click="deleteLocalDownload(card.model)"
              >{{ t('REMOVE FROM CACHE') }}</UiButton
            >
          </div>
        </div>
      </div>
      <p class="key-setup-unlocks">{{
        t(
          'Download once, then run in this browser. Bonsai uses WebGPU; speech stays on your device. Chrome or Edge with hardware acceleration required. Save settings after choosing your profile.',
        )
      }}</p>
      <label>
        {{ t('Search MCP URL (optional)') }}
        <input
          type="url"
          data-ai-setting="LOCAL_AI_MCP_URL"
          :value="value('LOCAL_AI_MCP_URL')"
          :disabled="settings.LOCAL_AI_MCP_URL.external"
          @input="setField('LOCAL_AI_MCP_URL', $event.target.value)"
        />
      </label>
      <p class="key-setup-unlocks">{{
        t('Only web search sends queries to this optional MCP server.')
      }}</p>
    </template>
  </div>
</template>
