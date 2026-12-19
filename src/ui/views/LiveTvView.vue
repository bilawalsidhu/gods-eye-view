<script setup>
import { computed } from 'vue';
import { storeToRefs } from 'pinia';
import { t } from '../../i18n/index.js';
import { useLiveTvStore } from '../stores/liveTv.js';
import UiButton from '../kit/UiButton.vue';
import UiCloseButton from '../kit/UiCloseButton.vue';
import UiIcon from '../kit/UiIcon.vue';

const store = useLiveTvStore();
const { view } = storeToRefs(store);
const countryName = computed(
  () => view.value?.countries?.find((row) => row.code === view.value.countryCode)?.name || '',
);

function act(name, ...args) {
  return store.act(name, ...args);
}

function point(event) {
  return { x: event.clientX, y: event.clientY };
}

function beginMove(event) {
  if (event.button !== 0 || event.target.closest('button')) return;
  event.currentTarget.setPointerCapture?.(event.pointerId);
  act('move-start', point(event));
}

function beginResize(edge, event) {
  if (event.button !== 0) return;
  event.currentTarget.setPointerCapture?.(event.pointerId);
  act('resize-start', edge, point(event));
}

function move(event) {
  act('pointermove', point(event));
}

function endPointer() {
  act('pointerend');
}

const categoryTitle = (value) =>
  value === 'all' ? t('All') : value.charAt(0).toUpperCase() + value.slice(1);
</script>

<template>
  <section
    id="gev-live-tv-panel"
    v-if="view"
    v-show="view.open"
    class="live-tv"
    :class="{ 'live-tv--collapsed': view.collapsed, 'live-tv--resizing': view.resizing }"
    :style="view.style"
    :aria-label="t('Live TV player')"
    role="region"
  >
    <header
      class="live-tv__header"
      @pointerdown="beginMove"
      @pointermove="move"
      @pointerup="endPointer"
      @pointercancel="endPointer"
    >
      <div class="live-tv__heading">
        <strong>{{ t('LIVE TV') }}</strong>
        <span>{{ countryName || t('GLOBAL BROADCASTS') }}</span>
      </div>
      <nav class="live-tv__window-actions" :aria-label="t('Player window controls')">
        <UiButton :aria-label="view.collapsed ? t('Expand Live TV') : t('Minimize Live TV')" @pointerdown.stop @click="act('minimize')">
          {{ view.collapsed ? '+' : '-' }}
        </UiButton>
        <UiButton :aria-label="t('Dock or reset Live TV player')" @pointerdown.stop @click="act('dock')">
          {{ t('DOCK') }}
        </UiButton>
        <UiCloseButton :label="t('Close Live TV')" @pointerdown.stop @click="act('close')" />
      </nav>
    </header>

    <div v-show="!view.collapsed" class="live-tv__body">
      <div class="live-tv__screen">
        <video id="gev-live-tv-video" playsinline preload="none" />
        <div v-if="view.playbackState !== 'playing'" class="live-tv__screen-empty" role="status">
          <span v-if="view.loading">{{ t('Loading channel directory…') }}</span>
          <span v-else-if="view.playbackState === 'error'">{{ view.playbackError }}</span>
          <span v-else>{{ t('Select a channel to tune in') }}</span>
        </div>
        <span v-if="view.playbackState === 'playing'" class="live-tv__live-indicator">
          <i></i>{{ t('LIVE') }}
        </span>
        <span v-if="view.currentChannel" class="live-tv__telemetry">
          {{ view.currentChannel.name }} · {{ view.currentChannel.countryCode }}
        </span>
      </div>

      <div class="live-tv__controls" :aria-label="t('Playback controls')">
        <UiButton :aria-label="view.playbackState === 'playing' ? t('Pause Live TV') : t('Play Live TV')" :disabled="!view.currentChannel" @click="act('play-pause')">
          <UiIcon :name="view.playbackState === 'playing' ? 'pause' : 'play_arrow'" :size="null" />
        </UiButton>
        <UiButton :aria-label="t('Previous TV channel')" :disabled="!view.channels.length" @click="act('previous')">
          <UiIcon name="skip_previous" :size="null" />
        </UiButton>
        <UiButton :aria-label="t('Next TV channel')" :disabled="!view.channels.length" @click="act('next')">
          <UiIcon name="skip_next" :size="null" />
        </UiButton>
        <UiButton :aria-label="view.muted ? t('Unmute Live TV') : t('Mute Live TV')" @click="act('mute')">
          <UiIcon :name="view.muted ? 'volume_off' : 'volume_up'" :size="null" />
        </UiButton>
        <label class="live-tv__volume" :aria-label="t('Volume')">
          <input type="range" min="0" max="1" step="0.05" :value="view.volume" @input="act('volume', Number($event.target.value))" />
        </label>
        <UiButton :aria-label="t('Picture-in-Picture')" @click="act('pip')">
          <UiIcon name="picture_in_picture_alt" :size="null" />
        </UiButton>
        <UiButton :aria-label="t('Fullscreen')" @click="act('fullscreen')">
          <UiIcon name="open_in_full" :size="null" />
        </UiButton>
      </div>

      <p class="live-tv__privacy">{{ t('Streams connect directly to broadcasters, who can see your IP address.') }}</p>
      <p v-if="view.error || view.panelError" class="live-tv__error" role="alert">
        {{ view.panelError || view.error }}
      </p>
      <UiButton v-if="view.playbackState === 'error'" class="live-tv__next-working" @click="act('next-working')">
        {{ t('Next Working Channel') }}
      </UiButton>

      <div class="live-tv__browser">
        <div class="live-tv__filters">
          <label>
            <span>{{ t('Country') }}</span>
            <select :value="view.countryCode" @change="act('set-country', $event.target.value)">
              <option v-for="country in view.countries" :key="country.code" :value="country.code">
                {{ country.name }} ({{ country.count }})
              </option>
            </select>
          </label>
          <label class="live-tv__search">
            <span>{{ t('Search channels') }}</span>
            <input type="search" :value="view.query" :placeholder="t('Name or network')" @input="act('search', $event.target.value)" />
          </label>
        </div>
        <div class="live-tv__categories" :aria-label="t('Channel categories')">
          <button
            v-for="item in ['all', ...view.categories]"
            :key="item"
            type="button"
            :aria-pressed="view.category === item"
            @click="act('category', item)"
          >
            {{ categoryTitle(item) }}
          </button>
        </div>
        <div class="live-tv__channel-list" role="list" :aria-label="t('TV channels')">
          <button
            v-for="channel in view.channels"
            :key="channel.id"
            class="live-tv__channel"
            type="button"
            role="listitem"
            :aria-pressed="view.currentChannel?.id === channel.id"
            @click="act('play-channel', channel.id)"
          >
            <img v-if="channel.logo" :src="channel.logo" alt="" loading="lazy" referrerpolicy="no-referrer" />
            <span class="live-tv__channel-name">
              <strong>{{ channel.name }}</strong>
              <small>{{ channel.categories[0] || channel.network || channel.countryCode }}</small>
            </span>
            <span class="live-tv__quality" :title="channel.streams[0]?.labels.join(', ')">
              {{ channel.streams[0]?.geoBlocked ? t('GEO-BLOCKED') : channel.streams[0]?.quality || t('HLS') }}
            </span>
          </button>
          <p v-if="!view.channels.length" class="live-tv__empty">{{ t('No channels match these filters.') }}</p>
        </div>
      </div>
      <span class="live-tv__count">{{ view.totalChannels }} {{ t('channels') }} · {{ view.countries.length }} {{ t('countries') }}</span>
    </div>

    <button
      v-for="edge in ['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw']"
      :key="edge"
      class="live-tv__resize-handle"
      :class="`live-tv__resize-handle--${edge}`"
      type="button"
      :aria-label="t('Resize Live TV player')"
      @pointerdown.stop.prevent="beginResize(edge, $event)"
      @pointermove="move"
      @pointerup="endPointer"
      @pointercancel="endPointer"
    ></button>
  </section>
</template>
