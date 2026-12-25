import { computed, ref } from 'vue';
import { t } from '../i18n/index.js';

// The Context panel's own search: one field in its header that narrows what
// the panel is showing (the selected item's details, and every list of what
// is nearby or in view) to what holds the typed text.

/** Whether the search field is showing. */
export const contextSearchOpen = ref(false);
/** The text as typed. */
export const contextSearchText = ref('');
/** The text to match against: trimmed, lower case, '' when not searching. */
export const contextNeedle = computed(() =>
  contextSearchOpen.value ? contextSearchText.value.trim().toLowerCase() : '',
);

/** Whether any of the given strings holds the searched text (true when not searching). */
export function matchesNeedle(needle, ...parts) {
  if (!needle) return true;
  return parts.some(
    (part) =>
      part !== null &&
      part !== undefined &&
      String(part).toLowerCase().includes(needle),
  );
}

export function matchesContextSearch(...parts) {
  return matchesNeedle(contextNeedle.value, ...parts);
}

/** The roster fields a mission search reads: names and operator. */
export function missionSearchFields(entry) {
  return [entry.label, entry.name, entry.missionName, entry.provider];
}

/** What a mission's stage row is searched by, as its card shows it. */
export const stageSearchFields = (stage) => [
  t('STAGE'),
  stage?.name,
  stage?.status,
  stage?.detail,
  stage?.destination,
  stage?.position,
];

/** What a mission's payload row is searched by, as its card shows it. */
export const payloadSearchFields = (payload) => [
  t('PAYLOAD'),
  payload?.name,
  payload?.type,
  payload?.detail,
  payload?.destination,
];

/** Whether a roster entry matches the panel search. */
export function matchesMissionSearch(entry) {
  return matchesNeedle(contextNeedle.value, ...missionSearchFields(entry));
}

/** Close the field. The text is kept for the next time it opens. */
export function closeContextSearch() {
  contextSearchOpen.value = false;
}
