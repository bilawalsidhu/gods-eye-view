<script>
import { computed, ref, watch } from 'vue';
import { getLocale } from '../../../i18n/index.js';
import { ownerMark, preloadOwnerFlags, shownOwnerMark } from '../../ownerFlag.js';

export function useShownOwnerMark(owner, subject = () => '') {
  const mark = computed(() => ownerMark(owner(), { locale: getLocale() }));
  const flagsReady = ref(null);
  watch(
    () => mark.value?.kind === 'flag' ? `${mark.value.code}:${subject()}` : null,
    async (key) => {
      if (key && !flagsReady.value) flagsReady.value = await preloadOwnerFlags();
    },
    { immediate: true },
  );
  return computed(() => shownOwnerMark(mark.value, {
    ready: flagsReady.value === true,
    failed: flagsReady.value === false,
  }));
}
</script>

<script setup>
defineProps({
  mark: { type: Object, default: null },
  pictureClass: { type: String, default: '' },
  badgeClass: { type: String, default: '' },
  badgeAsImage: { type: Boolean, default: true },
});
</script>

<template>
  <span v-if="mark" :class="mark.kind === 'flag' ? pictureClass : badgeClass"
    :style="mark.style" :role="mark.kind === 'flag' || badgeAsImage ? 'img' : undefined"
    :aria-label="mark.kind === 'flag' || badgeAsImage ? mark.title || mark.label : undefined"
    :title="mark.title || mark.label">{{ mark.kind === 'badge' ? mark.label : '' }}</span>
</template>
