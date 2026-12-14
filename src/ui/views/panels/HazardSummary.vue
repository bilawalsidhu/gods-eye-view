<script setup>
import UiChip from '../../kit/UiChip.vue';
import UiIcon from '../../kit/UiIcon.vue';

defineProps({
  model: { type: Object, required: true },
  part: { type: String, default: 'head' },
});
const percent = (n) => n == null ? undefined : `${n}%`;
</script>

<template>
  <div v-if="part === 'head'" class="quake-summary" :class="{ 'fire-summary': model.layer === 'local-firms' }">
    <div class="quake-summary__lead">
      <strong class="quake-summary__mag">{{ model.lead.value }}<small v-if="model.lead.unit" class="fire-summary__unit"> {{ model.lead.unit }}</small></strong>
      <div class="quake-summary__meta">
        <UiChip v-if="model.lead.chip" class="quake-summary__class">{{ model.lead.chip }}</UiChip>
        <span class="quake-summary__ago">{{ model.lead.meta.text }}<template v-if="model.lead.meta.text && model.lead.meta.link"> · </template><a v-if="model.lead.meta.link" :href="model.lead.meta.link.href" target="_blank" rel="noopener noreferrer">{{ model.lead.meta.link.text }} <UiIcon name="arrow_outward" :size="12" /></a></span>
      </div>
    </div>
    <div v-if="model.bar" class="quake-summary__depth">
      <span class="quake-summary__depth-label">{{ model.bar.label }}</span>
      <div class="quake-summary__bar" :class="{ 'fire-summary__bar': model.layer === 'local-firms' }" role="img" :aria-label="model.bar.ariaLabel" :style="{ background: model.bar.track }">
        <i v-if="model.bar.fill" :style="{ width: percent(model.bar.fill.pct), background: model.bar.fill.color }"></i>
        <b v-for="at in model.bar.marks" :key="at" :style="{ left: percent(at) }"></b>
        <span v-if="model.bar.mark != null" class="fire-summary__mark" :style="{ left: percent(model.bar.mark) }"></span>
      </div>
      <div class="quake-summary__scale" aria-hidden="true">
        <span v-for="tick in model.bar.ticks" :key="tick.label" :style="{ left: percent(tick.left), right: percent(tick.right) }">{{ tick.label }}</span>
      </div>
    </div>
  </div>
  <dl v-else-if="part === 'rows'" class="mission-card__rows quake-summary__rows">
    <div v-for="row in model.rows" :key="row.label" class="mission-card__row"><dt>{{ row.label }}</dt><dd><a v-if="row.link" :href="row.link.href" target="_blank" rel="noopener noreferrer">{{ row.value }} <UiIcon name="arrow_outward" :size="12" /></a><template v-else>{{ row.value }}</template></dd></div>
  </dl>
</template>
