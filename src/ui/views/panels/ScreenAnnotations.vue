<script setup>
import { computed } from 'vue';
import { storeToRefs } from 'pinia';
import { isolate, t, tn } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';
import UiCloseButton from '../../kit/UiCloseButton.vue';
import { useScreenAnnotationsStore } from '../../stores/screenAnnotations.js';
import { useVoiceStore } from '../../stores/voice.js';

// The screen-space annotation board over the page, as the screen annotation
// renderer (src/annotations/screenAnnotationRenderer.js) presents it.
const { board, controls, hud, hudActions } = storeToRefs(
  useScreenAnnotationsStore(),
);
const voice = useVoiceStore();

const showHud = computed(
  () =>
    Boolean(hud.value) &&
    ((hud.value.totalCount ?? 0) > 0 || (hud.value.undoCount ?? 0) > 0),
);
const assistantOpen = computed(() => {
  const v = voice.view;
  if (!v) return false;
  return Boolean(
    v.root?.assistantMode === 'voice' ||
      v.root?.chatOpen ||
      v.chat?.open ||
      v.voicePanel?.hidden === false ||
      v.card?.visible,
  );
});

// Each element goes to the renderer it was rendered for, which measures it.
const vAnnoElement = {
  mounted(el, { value }) {
    controls.value?.attach(value.owner, value.key, value.kind, el);
  },
  beforeUnmount(el, { value }) {
    controls.value?.attach(value.owner, value.key, value.kind, null);
  },
};
// The draw-on stroke reads solid once its dashoffset transition ends.
const onTransitionEnd = (owner, key) => (event) => {
  if (event.propertyName === 'stroke-dashoffset')
    controls.value?.drawn(owner, key);
};
const display = (value) => (value ? { display: value } : undefined);
const drawStyle = (mark, child) =>
  mark.drawn && child.attrs.class?.includes('gev-draw')
    ? { strokeDasharray: 'none', ...display(child.display) }
    : display(child.display);
// Each part of a label keeps its own order in right-to-left text. The name is
// taken off first: a separator inside it is its own ("7 East · 5 West").
const labelText = ({ text, name }) =>
  name && text.startsWith(name)
    ? isolate(name) +
      text
        .slice(name.length)
        .replace(/(?<= [·—] ).+?(?= [·—] |$)/gu, (part) => isolate(part))
    : isolate(text);
const cardStyle = (child) =>
  child.selected ? { stroke: child.fill } : undefined;
</script>

<template>
  <Teleport v-if="board" to="body">
    <div class="gev-screen-whiteboard" :style="board.themeVars">
      <svg
        class="gev-screen-whiteboard-svg"
        preserveAspectRatio="none"
        :viewBox="board.viewBox ?? undefined"
      >
        <defs>
          <marker
            v-for="marker in board.markers"
            :id="`gev-arrow-${marker.key}`"
            :key="marker.key"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6.5"
            markerHeight="6.5"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" :fill="marker.fill" />
          </marker>
        </defs>
        <g
          v-for="mark in board.marks"
          :key="mark.key"
          v-anno-element="{ owner: board.owner, key: mark.key, kind: 'group' }"
          :class="mark.className"
          :opacity="mark.opacity"
          :style="display(mark.display)"
          :onTransitionend="onTransitionEnd(board.owner, mark.key)"
        >
          <template v-for="child in mark.children" :key="child.key">
            <path
              v-if="child.tag === 'path'"
              v-bind="child.attrs"
              :style="drawStyle(mark, child)"
            />
            <circle
              v-else-if="child.tag === 'circle'"
              v-bind="child.attrs"
              :style="display(child.display)"
            />
            <line
              v-else-if="child.tag === 'line'"
              v-bind="child.attrs"
              :style="display(child.display)"
            />
            <g
              v-else-if="child.tag === 'callout'"
              class="gev-anno-callout"
              :class="{
                'is-selected': child.selected,
                'is-transient': child.transient,
              }"
              :transform="child.transform ?? undefined"
            >
              <template v-if="child.bubble">
                <path
                  v-if="child.bubble.path"
                  class="gev-anno-bubble"
                  :d="child.bubble.path"
                  :stroke="child.fill"
                />
                <text
                  v-anno-element="{
                    owner: board.owner,
                    key: mark.key,
                    kind: 'text',
                  }"
                  class="gev-anno-text gev-anno-bubble-text"
                >
                  <tspan class="gev-anno-bubble-name" x="12" y="19">{{
                    isolate(child.bubble.name)
                  }}</tspan>
                  <tspan v-if="child.bubble.fact" x="12" y="36">{{
                    isolate(child.bubble.fact)
                  }}</tspan>
                </text>
              </template>
              <template v-else>
              <rect
                rx="2.5"
                class="gev-anno-card"
                :style="cardStyle(child)"
                v-bind="child.card"
              />
              <circle
                v-if="child.transient"
                class="gev-anno-transient-dot"
                cx="7.5"
                :cy="child.midY"
                r="2.8"
                fill="none"
                :stroke="child.fill"
                stroke-width="1.35"
              />
              <rect
                v-else
                class="gev-anno-accent"
                width="2.5"
                rx="1"
                :fill="child.fill"
                v-bind="child.accent"
              />
              <text
                v-anno-element="{
                  owner: board.owner,
                  key: mark.key,
                  kind: 'text',
                }"
                class="gev-anno-text"
                :x="child.textX"
                y="14.5"
              >
                {{ labelText(child) }}
              </text>
              </template>
            </g>
          </template>
        </g>
      </svg>
    </div>
    <div
      v-if="showHud"
      class="gev-anno-hud-bar"
      :class="{ 'is-assistant-open': assistantOpen }"
      :style="board.themeVars"
      :data-world-overlay-occluder="assistantOpen ? undefined : ''"
      role="status"
      aria-live="polite"
      @mouseenter="hudActions?.pauseUndoTimer?.()"
      @mouseleave="hudActions?.resumeUndoTimer?.()"
      @focusin="hudActions?.pauseUndoTimer?.()"
      @focusout="hudActions?.resumeUndoTimer?.()"
    >
      <template v-if="hud.totalCount === 0 && hud.undoCount > 0">
        <span class="gev-anno-hud-seg">
          <span>{{ tn(hud.undoCount, 'Cleared {count}', 'Cleared {count}') }}</span>
          <span class="gev-anno-hud-div" aria-hidden="true" />
          <UiButton
            size="compact"
            class="gev-anno-hud-btn is-primary"
            id="gev-anno-undo"
            @click="hudActions?.undoClear?.()"
          >
            {{ t('Undo') }}
          </UiButton>
        </span>
      </template>
      <template v-else>
        <span v-if="hud.transientMark" class="gev-anno-hud-seg">
          <span
            class="gev-anno-hud-cue is-transient"
            :style="{ color: hud.transientMark.colorCss }"
            aria-hidden="true"
          />
          <span class="gev-anno-hud-label">{{
            hud.transientMark.label || t('Search outline')
          }}</span>
          <span class="gev-anno-hud-div" aria-hidden="true" />
          <UiButton
            size="compact"
            class="gev-anno-hud-btn is-primary"
            id="gev-anno-keep"
            :title="t('Keep this outline on the board (K)')"
            @click="hudActions?.keep?.(hud.transientMark.id)"
          >
            {{ t('Keep') }}
          </UiButton>
          <UiCloseButton
            v-if="hud.keptCount === 0"
            id="gev-anno-dismiss"
            :label="t('Dismiss')"
            :title="t('Clear outline (Shift+Esc)')"
            @click="hudActions?.dismissTransient?.(hud.transientMark.id)"
          />
        </span>
        <span
          v-if="hud.transientMark && hud.keptCount > 0"
          class="gev-anno-hud-sep"
          aria-hidden="true"
        />
        <span v-if="hud.keptCount > 0" class="gev-anno-hud-seg">
          <span
            class="gev-anno-hud-cue is-kept"
            :style="{ color: hud.keptColorCss }"
            aria-hidden="true"
          />
          <span>{{ hud.keptCount }}</span>
          <span class="gev-anno-hud-div" aria-hidden="true" />
          <UiButton
            size="compact"
            class="gev-anno-hud-btn is-danger"
            id="gev-anno-clear"
            :title="t('Clear all annotations (Shift+Esc)')"
            @click="hudActions?.clearAll?.()"
          >
            {{ t('Clear') }}
          </UiButton>
        </span>
      </template>
    </div>
  </Teleport>
</template>
