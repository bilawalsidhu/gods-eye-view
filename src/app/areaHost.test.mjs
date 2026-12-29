// src/app/areaHost.test.mjs — an application's hooks on Context ▸ Areas:
// its own section on an area's page, and a dot on the tab.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { useAreasStore } from '../ui/stores/areas.js';
import { installAreaHost } from './areaHost.js';

test("an application's page section is set until the application goes", () => {
  const areas = useAreasStore(createPinia());
  const section = () => {};
  const host = installAreaHost(areas, { pageSection: section });
  assert.equal(areas.pageSection, section);
  host.api.setAttention(true);
  assert.equal(areas.attention, true);
  host.api.setAttention(false);
  assert.equal(areas.attention, false);
  host.api.setAttention(true);
  host.destroy();
  assert.equal(areas.pageSection, null, 'the section goes with it');
  assert.equal(areas.attention, false, 'and so does the dot');
});

test('without a section the page has none, and the dot still works', () => {
  const areas = useAreasStore(createPinia());
  const host = installAreaHost(areas);
  assert.equal(areas.pageSection, null);
  host.api.setAttention(1);
  assert.equal(areas.attention, true);
  host.destroy();
});

test("an application's layer detail is set until the application goes; anything but a function is none", () => {
  const areas = useAreasStore(createPinia());
  const layerDetail = (layerId) =>
    layerId === 'flights' ? { fields: [] } : null;
  const host = installAreaHost(areas, { layerDetail });
  assert.equal(areas.layerDetail, layerDetail);
  host.destroy();
  assert.equal(areas.layerDetail, null);
  installAreaHost(areas, { layerDetail: { fields: [] } });
  assert.equal(areas.layerDetail, null);
});
