<script setup>
import { computed, shallowRef, watch } from 'vue';
import { t } from '../../../i18n/index.js';
import { describeUfoEncounter } from '../../../layers/ufoEncounters/cards.js';
import UiCloseButton from '../../kit/UiCloseButton.vue';

const props = defineProps({
  encounter: { type: Object, required: true },
});
const emit = defineEmits(['close', 'resize']);

const card = computed(() => describeUfoEncounter(props.encounter));
const loaded = shallowRef(false);
const failed = shallowRef(false);

function onImageLoad() {
  loaded.value = true;
  emit('resize');
}

function onImageError() {
  failed.value = true;
  emit('resize');
}

watch(
  () => [props.encounter?.id, card.value.image],
  () => {
    loaded.value = false;
    failed.value = false;
  },
  { flush: 'sync' },
);
</script>

<template>
  <section
    class="ufo-encounter-card"
    data-ufo-encounter-card
    tabindex="-1"
    :aria-label="card.title"
    @keydown.stop
    @keyup.stop
  >
    <UiCloseButton
      class="ufo-encounter-card__close"
      :label="t('Close encounter card')"
      @click="emit('close')"
    />

    <div v-if="card.image && !failed" class="ufo-encounter-card__media">
      <img
        :src="card.image"
        :alt="card.imageAlt"
        loading="eager"
        decoding="async"
        referrerpolicy="no-referrer"
        :class="{ 'is-loaded': loaded }"
        @load="onImageLoad"
        @error="onImageError"
      />
      <div class="ufo-encounter-card__media-shade" aria-hidden="true" />
      <div class="ufo-encounter-card__badges">
        <span
          class="ufo-encounter-card__era"
          :style="{ '--era-color': card.eraColor }"
        >
          {{ card.eraLabel }}
        </span>
        <span class="ufo-encounter-card__class">
          {{ card.classificationLabel }}
        </span>
      </div>
    </div>

    <div class="ufo-encounter-card__body">
      <p v-if="card.eyebrow" class="ufo-encounter-card__eyebrow">
        {{ card.eyebrow }}
      </p>
      <h2 class="ufo-encounter-card__title">{{ card.title }}</h2>

      <ul v-if="card.bullets.length" class="ufo-encounter-card__bullets">
        <li v-for="(bullet, idx) in card.bullets" :key="idx">
          <span class="ufo-encounter-card__dot" aria-hidden="true" />
          <span>{{ bullet }}</span>
        </li>
      </ul>

      <a
        class="ufo-encounter-card__cta"
        :href="card.url"
        target="_blank"
        rel="noopener noreferrer"
      >
        <span>{{ card.ctaLabel }}</span>
        <span class="ufo-encounter-card__arrow" aria-hidden="true">↗</span>
      </a>

      <p class="ufo-encounter-card__credit">{{ card.sourceLabel }}</p>
    </div>
  </section>
</template>

<style scoped>
/* SidRatnam.com flyout spotlight aesthetic harmonized with God's Eye obsidian glass */
.ufo-encounter-card {
  position: relative;
  box-sizing: border-box;
  width: 100%;
  max-height: inherit;
  overflow: hidden;
  border-radius: 10px;
  border: 1px solid rgba(255, 210, 0, 0.28);
  background: linear-gradient(
    158deg,
    rgba(255, 210, 0, 0.08) 0%,
    rgba(13, 16, 24, 0.97) 44%,
    rgba(9, 12, 19, 0.98) 100%
  );
  backdrop-filter: blur(14px);
  color: #ece7df;
  font-family: var(--font-sans, 'Inter', system-ui, sans-serif);
  box-shadow:
    0 14px 38px rgba(0, 0, 0, 0.58),
    inset 0 1px 0 rgba(255, 210, 0, 0.14);
}
.ufo-encounter-card:focus-visible {
  outline: none !important;
}
.ufo-encounter-card__close {
  position: absolute;
  z-index: 3;
  inset-block-start: 8px;
  inset-inline-end: 8px;
  width: 26px;
  height: 26px;
  border-radius: 6px;
  background: rgba(9, 12, 19, 0.72);
  border: 1px solid rgba(245, 240, 232, 0.16);
  color: #f5f0e8;
  font: 18px/1 var(--font-sans, system-ui, sans-serif);
}
.ufo-encounter-card__close:hover {
  background: rgba(255, 210, 0, 0.16);
  border-color: rgba(255, 210, 0, 0.45);
  color: #ffd200;
}
.ufo-encounter-card__media {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  background: #070a12;
  overflow: hidden;
  border-bottom: 1px solid rgba(245, 240, 232, 0.1);
}
.ufo-encounter-card__media > img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0;
  transition: opacity 0.18s ease;
}
.ufo-encounter-card__media > img.is-loaded {
  opacity: 1;
}
.ufo-encounter-card__media-shade {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    180deg,
    rgba(7, 10, 18, 0.15) 0%,
    transparent 45%,
    rgba(9, 12, 19, 0.88) 100%
  );
  pointer-events: none;
}
.ufo-encounter-card__badges {
  position: absolute;
  inset-block-end: 8px;
  inset-inline-start: 10px;
  inset-inline-end: 10px;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.ufo-encounter-card__era,
.ufo-encounter-card__class {
  font-family: var(--font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  padding: 3px 7px;
  border-radius: 4px;
  line-height: 1.2;
}
.ufo-encounter-card__era {
  background: rgba(9, 12, 19, 0.82);
  border: 1px solid var(--era-color, #ffd200);
  color: var(--era-color, #ffd200);
}
.ufo-encounter-card__class {
  background: rgba(255, 210, 0, 0.14);
  border: 1px solid rgba(255, 210, 0, 0.34);
  color: #ffd200;
}
.ufo-encounter-card__body {
  padding: 13px 14px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ufo-encounter-card__eyebrow {
  margin: 0;
  font-family: var(--font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: #ffd200;
}
.ufo-encounter-card__title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.25;
  color: #ffffff;
  letter-spacing: -0.01em;
}
.ufo-encounter-card__bullets {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ufo-encounter-card__bullets li {
  display: grid;
  grid-template-columns: 8px minmax(0, 1fr);
  gap: 8px;
  align-items: start;
  font-size: 12px;
  line-height: 1.42;
  color: #d8d3ca;
}
.ufo-encounter-card__dot {
  width: 5px;
  height: 5px;
  margin-top: 6px;
  border-radius: 1px;
  background: #ffd200;
  box-shadow: 0 0 6px rgba(255, 210, 0, 0.55);
}
.ufo-encounter-card__cta {
  margin-top: 2px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 11px;
  border-radius: 6px;
  border: 1px solid rgba(255, 210, 0, 0.36);
  background: rgba(255, 210, 0, 0.1);
  color: #ffd200;
  text-decoration: none;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
.ufo-encounter-card__cta:hover,
.ufo-encounter-card__cta:focus-visible {
  background: rgba(255, 210, 0, 0.2);
  border-color: rgba(255, 210, 0, 0.72);
  color: #fff3b0;
}
.ufo-encounter-card__arrow {
  font-size: 13px;
  line-height: 1;
}
.ufo-encounter-card__credit {
  margin: 0;
  font-family: var(--font-mono, 'JetBrains Mono', ui-monospace, monospace);
  font-size: 9.5px;
  letter-spacing: 0.06em;
  color: rgba(216, 211, 202, 0.58);
}
</style>
