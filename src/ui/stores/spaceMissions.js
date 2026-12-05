import { defineStore } from 'pinia';
import { markRaw, shallowRef } from 'vue';
import { presented } from './presented.js';

/**
 * The Space Missions panel as its views render it. The Space Missions layer
 * publishes its roster and selected mission here, and SpaceMissionsControls
 * publishes whether the layer is on. Nothing here belongs to Context.
 */
export const useSpaceMissionsStore = defineStore('gev-space-missions', () => {
  /** Whether the Space Missions layer is on or starting. */
  const enabled = shallowRef(false);

  /** @param {boolean} next Whether the layer is on or starting. */
  function setEnabled(next) {
    enabled.value = Boolean(next);
  }

  /** The roster; null until the layer first presents it. */
  const roster = shallowRef(null);

  /** The selected space mission; null while none is selected. */
  const mission = shallowRef(null);

  /**
   * @param {?{roster: ?object, mission: ?object}} next The layer's view. The
   *   layer keeps an unchanged roster's object, which re-renders nothing.
   */
  function publish(next) {
    roster.value = next?.roster ? markRaw(next.roster) : null;
    mission.value = next?.mission ? markRaw(next.mission) : null;
  }

  /** The Space Missions layer whose panel commands the components call. */
  const [layer, connect] = presented();

  /** The roster entry of a mission, by id; null when it is not listed. */
  function missionEntry(id) {
    return (
      roster.value?.entries?.find((item) => item.id === String(id)) ?? null
    );
  }

  /** Whether a mission can open now: it is in the roster and the layer can select it. */
  function canSelectMission(id) {
    return Boolean(missionEntry(id) && layer.value?.selectMissionAt);
  }

  /**
   * Select a listed mission, by id.
   * @returns {boolean} Whether it was listed and the layer could select it.
   */
  function selectMissionById(id, options) {
    if (!canSelectMission(id)) return false;
    layer.value.selectMissionAt(missionEntry(id).index, options);
    return true;
  }

  return {
    enabled,
    setEnabled,
    roster,
    mission,
    publish,
    layer,
    connect,
    missionEntry,
    canSelectMission,
    selectMissionById,
  };
});
