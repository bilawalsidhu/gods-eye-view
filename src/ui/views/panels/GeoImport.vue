<script setup>
import { storeToRefs } from 'pinia';
import { ref } from 'vue';
import { t } from '../../../i18n/index.js';
import { useDisplayStore } from '../../stores/display.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

// TOOLS ▸ Import: the button, the hidden picker and the hint. The files are
// listed in Context ▸ Areas, as drawn shapes are; the hint says what the last
// pick did (reading, added, or why a file was refused).
const display = useDisplayStore();
const { geoImport } = storeToRefs(display);
const picker = ref(null);

// The picker opens once the file import has presented itself, so a pick
// always has somewhere to go.
function openPicker() {
  if (geoImport.value) picker.value.click();
}

function pick() {
  const files = [...(picker.value.files || [])];
  // Clear the selection so choosing the same file again fires `change`.
  picker.value.value = '';
  if (files.length) display.act('importGeoFiles', files);
}
</script>

<template>
  <div class="pp-toggle-group" id="geo-import-group">
    <UiButton class="pp-toggle-btn" id="geo-import-button" @click="openPicker" :title="t('Show your own GeoJSON, KML, KMZ, GPX or Shapefile files on the globe (or drop them onto it). File bytes stay on this device; overlays can appear in map screenshots shared with voice.')">
      <UiIcon class="pp-icon" name="upload_file" :size="null" />
      <span class="pp-label">{{ t('Import') }}</span>
    </UiButton>
    <input ref="picker" type="file" id="geo-import-input" accept=".geojson,.json,.kml,.kmz,.gpx,.zip,.shp,.shx,.dbf,.prj,.cpg" multiple hidden @change="pick" :aria-label="t('Choose GeoJSON, KML, KMZ, GPX or Shapefile files')">
    <span class="draw-hint geo-import-hint" id="geo-import-hint" aria-live="polite">{{ geoImport?.hint ?? '' }}</span>
  </div>
</template>
