/**
 * An application's own hooks on Context ▸ Areas (createApplicationTools'
 * `areaPageSection`): `pageSection({ element, area, signal })` draws into an
 * element on each area's page, after Run a workflow here, where `area` is
 * `{ id, source, title, geometry }` and `signal` aborts when the page moves
 * to another area or goes. `api.setAttention(on)` shows a dot on the Areas
 * tab ("something new here") until the application clears it. `destroy`
 * takes both away.
 */
export function installAreaHost(areas, { pageSection = null } = {}) {
  areas.setPageSection(pageSection);
  return {
    api: { setAttention: (on) => areas.setAttention(on) },
    destroy() {
      areas.setPageSection(null);
      areas.setAttention(false);
    },
  };
}
