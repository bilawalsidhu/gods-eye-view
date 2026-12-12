<script>
// Instances so far, so each one's group label ids are unique.
let instances = 0;
</script>

<script setup>
import { computed } from 'vue';
import UiButton from '../kit/UiButton.vue';
import UiIcon from '../kit/UiIcon.vue';

// Keyed chips shared by rail cards; the owner decides what a click does.
// An `icon` chip shows a Material Symbol (named in index.html's `icon_names`
// subset) with its label as the accessible name and tip; an `action` chip
// (Zoom, Remove) is a plain button, not an on/off toggle. A `swatch` chip
// (a CSS colour) keys what it turns on: the colour before its label and, with
// `countText`, how many after it; the owner leaves both off a chip that is off.
// Chips sharing a `group` form a named group (MODEL, REGION), its label
// before them.
const props = defineProps({
  chips: { type: Array, default: () => [] },
  onSelect: { type: Function, default: () => {} },
});

// Ids for group labels, unique per instance.
const uid = ++instances;
const runs = computed(() => {
  const out = [];
  for (const chip of props.chips) {
    const last = out.at(-1);
    if (last && (chip.group || '') === last.label) last.chips.push(chip);
    else out.push({ label: chip.group || '', chips: [chip] });
  }
  // A run keeps its key when another appears before it (no remount, focus
  // stays); two runs with one label stay apart.
  const seen = new Set();
  return out.map((run, index) => {
    let key = run.label ? `group:${run.label}` : `chip:${run.chips[0].id}`;
    if (seen.has(key)) key += `:${index}`;
    seen.add(key);
    return { ...run, key, labelId: `rail-chips-${uid}-${index}` };
  });
});

const chipClass = (chip) =>
  `data-toggle-chip chip-${chip.state || (chip.active ? 'active' : 'idle')}${chip.icon ? ' chip-icon' : ''}${chip.swatch && !chip.icon ? ' chip-keyed' : ''}`;
</script>

<template>
  <span
    v-for="run in runs"
    :key="run.key"
    class="data-toggle-chip-run"
    :role="run.label ? 'group' : undefined"
    :aria-labelledby="run.label ? run.labelId : undefined"
    ><span v-if="run.label" :id="run.labelId" class="data-toggle-chip-group">{{
      run.label
    }}</span
    ><template v-for="chip in run.chips" :key="chip.id">
      <a
        v-if="chip.href && !chip.disabled"
        :data-chip-id="chip.id"
        :class="chipClass(chip)"
        :href="chip.href"
        target="_blank"
        rel="noopener"
        :title="chip.title"
        >{{ chip.label }}</a
      >
      <UiButton
        v-else
        :data-chip-id="chip.id"
        :data-chip-icon="chip.icon || undefined"
        :class="chipClass(chip)"
        :pressed="chip.action ? undefined : Boolean(chip.active)"
        pressed-class="active"
        :style="chip.color ? `--chip-color: ${chip.color}` : undefined"
        :data-chip-color="chip.color || undefined"
        :label="chip.icon ? chip.label : undefined"
        :title="chip.title || (chip.icon ? chip.label : undefined)"
        :disabled="Boolean(chip.disabled)"
        :aria-busy="String(Boolean(chip.busy))"
        @click="onSelect(chip)"
        ><UiIcon v-if="chip.icon" :name="chip.icon" :size="null" /><template
          v-else-if="chip.swatch"
          ><span
            class="data-toggle-chip-swatch"
            aria-hidden="true"
            :style="
              chip.swatchHollow
                ? {
                    background: 'transparent',
                    boxShadow: `inset 0 0 0 1.5px ${chip.swatch}`,
                  }
                : { background: chip.swatch }
            "
          ></span
          ><span>{{ chip.label }}</span
          ><template v-if="chip.countText"
            >{{ ' '
            }}<span class="data-toggle-chip-count">{{
              chip.countText
            }}</span></template
          ></template
        ><template v-else>{{ chip.label }}</template></UiButton
      >
    </template></span
  >
</template>
