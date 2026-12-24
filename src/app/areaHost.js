/**
 * An application's own hooks on Context ▸ Areas (createApplicationTools'
 * `areaPageSection`): `pageSection({ element, area, signal })` draws into an
 * element on each area's page, after Run a workflow here, where `area` is
 * `{ id, source, title, geometry }` and `signal` aborts when the page moves
 * to another area or goes. `api.setAttention(on)` shows a dot on the Areas
 * tab ("something new here") until the application clears it.
 * `layerDetail(layerId)` gives how a layer's row in What's inside now opens:
 * `{ fields?, row?, action?, component? }` (see src/data/areaLayerDetail.js),
 * or null for Core's plain list of the items. `action` is a button at the
 * list's head that gets the items listed. `component` is drawn in the opened row
 * in place of bars and list, with `{ records, geometry, area, layerId }`
 * (`area` is `{ id, source, title }`). `destroy`
 * takes them all away. `picturePage` is the component drawn on the page of a
 * picture the application places (`importPictures`), with its `file`.
 */
export function installAreaHost(
  areas,
  { pageSection = null, layerDetail = null, picturePage = null } = {},
) {
  areas.setPageSection(pageSection);
  areas.setLayerDetail(layerDetail);
  areas.setPicturePage(picturePage);
  return {
    api: { setAttention: (on) => areas.setAttention(on) },
    destroy() {
      areas.setPageSection(null);
      areas.setLayerDetail(null);
      areas.setPicturePage(null);
      areas.setAttention(false);
    },
  };
}
