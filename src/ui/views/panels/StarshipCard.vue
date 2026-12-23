<script setup>
import { computed } from 'vue';
import { formatNumber, t } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';

// The live Starship card (src/starship/live.js): mission clock, the ship's
// altitude, speed and position, the phase, the next planned event, the
// booster's broadcast reading, every engine lit or dark, and Go to, Follow
// and Hide. `state` is the layer's reactive state, `actions` its commands.
const props = defineProps({
  state: { type: Object, required: true },
  actions: { type: Object, required: true },
});

/** `T+HH:MM:SS`, days first past one. */
function missionClock(seconds) {
  if (!Number.isFinite(seconds)) return '--:--:--';
  const sign = seconds < 0 ? '-' : '+';
  let s = Math.floor(Math.abs(seconds));
  const d = Math.floor(s / 86400);
  s -= d * 86400;
  const hh = String(Math.floor(s / 3600)).padStart(2, '0');
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `T${sign}${d ? `${d}d ` : ''}${hh}:${mm}:${ss}`;
}

/** `HH:MM:SS` from now. */
const countdownText = (seconds) => missionClock(seconds).slice(2);

const km = (value, digits = 1) =>
  Number.isFinite(value)
    ? t('{value} km', {
        value: formatNumber(value, { maximumFractionDigits: digits }),
      })
    : '—';
const kmh = (value) =>
  Number.isFinite(value)
    ? t('{kmh} km/h ({mph} mph)', {
        kmh: formatNumber(value, { maximumFractionDigits: 0 }),
        mph: formatNumber(value / 1.609344, { maximumFractionDigits: 0 }),
      })
    : '—';

const s = computed(() => props.state);
const status = computed(() => {
  const value = s.value.status;
  if (value === 'live') return t('Live');
  if (value === 'simulated') return t('Simulated');
  if (value?.stale) return t('Signal {seconds} s old', { seconds: value.stale });
  return '';
});
const position = computed(() => {
  const p = s.value.position;
  if (!p) return t('Not in the position feed');
  const text = `${p.lat.toFixed(2)}°, ${p.lon.toFixed(2)}°`;
  return p.simulated ? t('{position} (simulated)', { position: text }) : text;
});
const next = computed(() =>
  s.value.next
    ? t('{event} in {time} (planned)', {
        event: t(s.value.next.label),
        time: countdownText(s.value.next.inS),
      })
    : '—',
);
const booster = computed(() =>
  s.value.booster
    ? `${km(s.value.booster.altitudeKm)}, ${kmh(s.value.booster.speedKmh)}`
    : '—',
);
const last = computed(() =>
  s.value.last?.label
    ? t('Last: {event} at {time} (from the webcast)', {
        event: t(s.value.last.label),
        time: missionClock(s.value.last.met),
      })
    : '',
);
const chipText = computed(() => {
  const chip = s.value.chip;
  if (!chip) return '';
  const name = chip.name || t('Starship');
  return chip.kind === 'countdown'
    ? t('{name} launches in {time}', { name, time: countdownText(chip.inS) })
    : t('Show {name}', { name });
});
const engines = (bits) => (bits ? [...bits].map((c) => c === '1') : null);
</script>

<template>
  <section
    v-if="s.show"
    class="starship-card"
    :class="{ 'starship-card--min': s.minimized }"
    :aria-label="t('Starship flight')"
  >
    <header class="starship-card__top">
      <span class="starship-card__name">
        <span class="starship-card__dot" aria-hidden="true"></span>
        {{ s.name || t('Starship') }}
      </span>
      <span class="starship-card__status">{{ status }}</span>
      <UiButton
        class="starship-card__min"
        :label="s.minimized ? t('Expand') : t('Collapse')"
        @click="actions.minimize()"
        >{{ s.minimized ? '+' : '–' }}</UiButton
      >
    </header>
    <div class="starship-card__clock">{{ missionClock(s.clockS) }}</div>
    <dl v-if="!s.minimized" class="starship-card__grid">
      <dt>{{ t('Altitude') }}</dt>
      <dd>{{ km(s.altitudeKm) }}</dd>
      <dt>{{ t('Speed') }}</dt>
      <dd>{{ kmh(s.speedKmh) }}</dd>
      <dt>{{ t('Position') }}</dt>
      <dd>{{ position }}</dd>
      <dt>{{ t('Phase') }}</dt>
      <dd>{{ s.phase ? t(s.phase) : '—' }}</dd>
      <dt>{{ t('Next') }}</dt>
      <dd>{{ next }}</dd>
      <dt>{{ t('Booster') }}</dt>
      <dd>{{ booster }}</dd>
      <template v-if="s.engines">
        <dt>{{ t('Booster engines') }}</dt>
        <dd>
          <span v-if="engines(s.engines.booster)" class="starship-card__engines">
            <i
              v-for="(on, i) in engines(s.engines.booster)"
              :key="i"
              :class="{ on }"
            ></i>
          </span>
          <span v-else class="starship-card__muted">{{ t('Not shown') }}</span>
        </dd>
        <dt>{{ t('Ship engines') }}</dt>
        <dd>
          <span v-if="engines(s.engines.ship)" class="starship-card__engines">
            <i
              v-for="(on, i) in engines(s.engines.ship)"
              :key="i"
              :class="{ on }"
            ></i>
          </span>
          <span v-else class="starship-card__muted">{{ t('Not shown') }}</span>
        </dd>
      </template>
    </dl>
    <p v-if="!s.minimized && last" class="starship-card__last">{{ last }}</p>
    <footer class="starship-card__foot">
      <UiButton variant="action" size="compact" @click="actions.goTo()">{{
        t('Go to')
      }}</UiButton>
      <UiButton
        variant="action"
        size="compact"
        :disabled="!s.canFollow"
        :pressed="s.following"
        @click="actions.follow()"
        >{{ s.following ? t('Unfollow') : t('Follow') }}</UiButton
      >
      <UiButton variant="action" size="compact" @click="actions.hide()">{{
        t('Hide')
      }}</UiButton>
      <span v-if="!s.minimized" class="starship-card__src" translate="no"
        ><a href="https://stardash.live/" target="_blank" rel="noopener"
          >stardash.live</a
        >
        ·
        <a
          href="https://sketchfab.com/3d-models/spacex-starship-block-3-6f6c6f88a3eb4b4d822fdca66733fbb2"
          target="_blank"
          rel="noopener"
          >Clarence365</a
        >,
        <a
          href="https://creativecommons.org/licenses/by/4.0/"
          target="_blank"
          rel="noopener"
          >CC BY 4.0</a
        ></span
      >
    </footer>
  </section>
  <UiButton
    v-else-if="s.chip"
    class="starship-chip"
    variant="action"
    size="compact"
    @click="s.chip.kind === 'show' && actions.show()"
    >{{ chipText }}</UiButton
  >
</template>

<style scoped>
.starship-card {
  position: fixed;
  inset-inline-start: 24px;
  inset-block-end: 118px;
  z-index: 30;
  inline-size: 300px;
  max-inline-size: calc(100vw - 32px);
  box-sizing: border-box;
  padding: 7px 10px;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 11px;
  line-height: 1.35;
  color: #e8f6ff;
  background: rgba(6, 12, 20, 0.82);
  border: 1px solid rgba(255, 138, 31, 0.55);
  border-radius: 6px;
}
.starship-card__top {
  display: flex;
  align-items: center;
  gap: 8px;
}
.starship-card__name {
  flex: 1;
  color: #ff8a1f;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.starship-card__dot {
  display: inline-block;
  inline-size: 7px;
  block-size: 7px;
  margin-inline-end: 6px;
  border-radius: 50%;
  background: #ff3b3b;
}
.starship-card__status,
.starship-card__muted,
.starship-card__grid dt {
  color: rgba(178, 214, 212, 0.7);
}
.starship-card__clock {
  margin: 4px 0 2px;
  font-size: 16px;
  letter-spacing: 0.04em;
}
.starship-card--min .starship-card__clock {
  font-size: 14px;
}
.starship-card__grid {
  display: grid;
  grid-template-columns: auto auto;
  gap: 1px 14px;
  margin: 0;
}
.starship-card__grid dd {
  margin: 0;
}
.starship-card__engines i {
  display: inline-block;
  inline-size: 5px;
  block-size: 5px;
  margin: 0 1px;
  border-radius: 50%;
  background: rgba(178, 214, 212, 0.22);
}
.starship-card__engines i.on {
  background: #ff8a1f;
  box-shadow: 0 0 4px #ff8a1f;
}
.starship-card__last {
  margin: 3px 0 0;
  color: rgba(178, 214, 212, 0.75);
}
.starship-card__foot {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-block-start: 6px;
}
.starship-card__src {
  margin-inline-start: auto;
  font-size: 10px;
  color: rgba(178, 214, 212, 0.55);
}
.starship-card__src a {
  color: inherit;
}
.starship-chip {
  position: fixed;
  inset-inline-start: 24px;
  inset-block-end: 118px;
  z-index: 30;
}
@media (max-width: 700px) {
  .starship-card {
    inset-inline: 16px;
    inline-size: auto;
    inset-block-end: 96px;
  }
}
</style>
