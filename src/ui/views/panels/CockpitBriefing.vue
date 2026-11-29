<script setup>
import { storeToRefs } from 'pinia';
import { computed, useTemplateRef } from 'vue';
import { t } from '../../../i18n/index.js';
import { createBriefState } from '../../cockpitBriefPages.js';
import { useCockpitStore } from '../../stores/cockpit.js';
import { useLiveStore } from '../../stores/live.js';
import CockpitLivePage from './CockpitLivePage.vue';
import CockpitRoute from './CockpitRoute.vue';
import CockpitSignalList from './CockpitSignalList.vue';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

// The Cockpit briefing card. The Cockpit controller presents its pages,
// cycle toggle, regional news and local conditions; until it does, the card
// shows the state it starts in. The controls keep the controller's
// listeners. The route card, the signal rows and the LIVE page render
// themselves; the LIVE page and its tab are there only while the subject has
// a stream (the live store's view), which the controller is told of. In a
// short window the view's instrument stands on the instrument page, which
// CockpitView moves it into; its tab shows only then.
const { presence, brief } = storeToRefs(useCockpitStore());
const { view: live } = storeToRefs(useLiveStore());
const initial = createBriefState();
const b = computed(() => brief.value ?? initial);
// The card's collapse, which its toggle and data-collapsed show.
const collapsed = computed(() => !!presence.value?.signalCollapsed);
// The instrument page's tab while the card offers it, and the LIVE tab's
// index, which follows it.
const instrumentTab = computed(() => brief.value?.instrumentTab ?? null);
const liveIndex = computed(() => (instrumentTab.value ? 4 : 3));
// Each tab's aria-current, by the page it shows; none before the controller
// presents (Live Signals, shown from the start, aside).
const shownPage = (id) => (brief.value ? String(b.value.pageId === id) : undefined);
// The card's page and the region's answer, as state hooks on the card.
const streamState = computed(() => ({
  'data-brief-page': brief.value?.pageId,
  'data-regional-status': brief.value?.regionalStatus || undefined,
  'data-collapsed': presence.value ? String(collapsed.value) : undefined,
}));
// A departed contact cannot stay selectable. Its row hands focus to the
// shown page's tab, which stays, so keyboard traversal carries on from the
// card's footer instead of the top of the page.
const stream = useTemplateRef('stream');
function leaveSignals() {
  const card = stream.value;
  (
    card?.querySelector(
      `[data-cockpit-brief-index="${b.value.pageIndex}"]:not([hidden])`,
    ) ??
    card?.querySelector('#cockpit-signal-toggle')
  )?.focus({ preventScroll: true });
}
</script>

<template>
  <aside id="cockpit-signal-stream" class="cockpit-signal-window" :aria-label="t('Cockpit briefing carousel')" :hidden="!presence?.active" v-bind="streamState" ref="stream">
    <CockpitRoute />
    <header class="cockpit-card-header cockpit-signal-header">
      <div class="cockpit-brief-heading">
        <span id="cockpit-brief-kicker" class="cockpit-card-kicker cockpit-signal-kicker"><i aria-hidden="true"></i> {{ b.kicker }}</span>
        <strong id="cockpit-brief-subtitle">{{ b.subtitle }}</strong>
      </div>
      <nav class="cockpit-card-actions cockpit-brief-actions" :aria-label="t('Cockpit briefing controls')">
        <UiButton id="cockpit-brief-previous" :aria-label="t('Previous briefing page')" :title="t('Previous briefing page')">
          <UiIcon name="chevron_left" :size="null" />
        </UiButton>
        <span id="cockpit-brief-position" aria-live="polite">{{ b.position }}</span>
        <UiButton id="cockpit-brief-next" :aria-label="t('Next briefing page')" :title="t('Next briefing page')">
          <UiIcon name="chevron_right" :size="null" />
        </UiButton>
        <UiButton id="cockpit-brief-auto" :aria-label="b.autoLabel" :pressed="Boolean(b.autoRotate)" :title="b.autoHelp">{{ b.autoLabel }}</UiButton>
        <UiButton id="cockpit-signal-toggle" :aria-label="collapsed ? t('Expand cockpit briefing panel') : t('Collapse cockpit briefing panel')" :aria-expanded="String(!collapsed)" :title="collapsed ? t('Expand briefing panel') : t('Collapse briefing panel')">
          <UiIcon :name="collapsed ? 'right_panel_open' : 'right_panel_close'" :size="null" />
        </UiButton>
      </nav>
    </header>
    <div class="cockpit-brief-stage">
      <section data-cockpit-brief-page="signals" :aria-label="t('Live signals')" :hidden="b.pageId !== 'signals'">
        <CockpitSignalList :leave="leaveSignals" />
      </section>
      <section data-cockpit-brief-page="news" :aria-label="t('Latest regional news')" :hidden="b.pageId !== 'news'">
        <div id="cockpit-news-status" class="cockpit-brief-status" :hidden="b.news.statusHidden" :data-state="b.news.state ?? undefined">{{ b.news.status }}</div>
        <ol id="cockpit-news-list" class="cockpit-news-list" aria-live="polite"><li v-for="article in b.news.articles" :key="article.key"><a :href="article.url" target="_blank" rel="noopener noreferrer"><strong>{{ article.title }}</strong><span>{{ article.meta }}</span></a></li></ol>
      </section>
      <section data-cockpit-brief-page="local" :aria-label="t('Location-based information')" :hidden="b.pageId !== 'local'">
        <div class="cockpit-local-place">
          <strong id="cockpit-local-place">{{ b.local.place }}</strong>
          <small id="cockpit-local-coordinates">{{ b.local.coordinates }}</small>
        </div>
        <div class="cockpit-local-grid">
          <div><span>{{ t('TEMP') }}</span><strong id="cockpit-local-temperature">{{ b.local.temperature }}</strong><small translate="no">OPEN-METEO</small></div>
          <div><span>{{ t('WIND') }}</span><strong id="cockpit-local-wind">{{ b.local.wind }}</strong><small id="cockpit-local-wind-direction">{{ b.local.windDirection }}</small></div>
          <div><span>{{ t('SKY') }}</span><strong id="cockpit-local-condition">{{ b.local.condition }}</strong><small id="cockpit-local-cloud">{{ b.local.cloud }}</small></div>
          <div><span>{{ t('PRECIP') }}</span><strong id="cockpit-local-precipitation">{{ b.local.precipitation }}</strong><small>{{ t('MM') }}</small></div>
          <!-- The field layers that are on, read where the subject is. -->
          <div v-for="field in b.fields" :key="field.id" class="cockpit-local-field" :class="{ 'cockpit-local-field-stale': field.stale }" :data-layer-id="field.id"><span>{{ field.name }}<em v-if="field.stale" class="cockpit-local-field-tone">{{ t('Stale') }}</em></span><strong>{{ field.value }}</strong><small v-if="field.detail || field.age">{{ [field.detail, field.age].filter(Boolean).join(' · ') }}</small></div>
        </div>
        <a class="cockpit-weather-credit" href="https://open-meteo.com/" target="_blank" rel="noopener">{{ t('Weather data by Open-Meteo.com') }}</a>
      </section>
      <section data-cockpit-brief-page="instrument" :aria-label="instrumentTab?.label" :hidden="b.pageId !== 'instrument'">
        <div id="cockpit-brief-instrument" class="cockpit-brief-instrument"></div>
      </section>
      <section data-cockpit-brief-page="live" :aria-label="t('Live video')" :hidden="b.pageId !== 'live'">
        <CockpitLivePage v-if="live" :shown="b.pageId === 'live' && !collapsed" />
      </section>
    </div>
    <footer class="cockpit-signal-footer">
      <span id="cockpit-brief-source">{{ b.source }}</span>
      <nav class="cockpit-brief-tabs" :aria-label="t('Cockpit briefing pages')">
        <UiButton data-cockpit-brief-index="0" :aria-label="t('Show Live Signals')" :aria-current="String(b.pageIndex === 0)">{{ t('SIG') }}</UiButton>
        <UiButton data-cockpit-brief-index="1" :aria-label="t('Show Regional News')" :aria-current="shownPage('news')">{{ t('NEWS') }}</UiButton>
        <UiButton data-cockpit-brief-index="2" :aria-label="t('Show Local Info')" :aria-current="shownPage('local')">{{ t('LOCAL') }}</UiButton>
        <!-- Always in the markup (the controller binds the tabs once); hidden while the card offers no instrument page or stream. -->
        <UiButton data-cockpit-brief-index="3" data-cockpit-brief-tab="instrument" :hidden="!instrumentTab" :aria-label="instrumentTab?.ariaLabel" :aria-current="shownPage('instrument')">{{ instrumentTab?.label }}</UiButton>
        <UiButton :data-cockpit-brief-index="liveIndex" data-cockpit-brief-tab="live" :hidden="!live" :aria-label="t('Show Live Video')" :aria-current="shownPage('live')">{{ t('LIVE') }}</UiButton>
      </nav>
    </footer>
  </aside>
</template>
