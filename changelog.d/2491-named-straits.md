- Named straits resolve to an area for counts and `resolve_area`. Strait
  names in other spellings (`Bab al-Mandab`, `Strait of Taiwan`, `Formosa
  Strait`, `Singapore Strait`, `Strait of Bosphorus`) find the Natural Earth
  shape; the Strait of Hormuz (also just `Hormuz`), the Strait of Dover and a
  few other main straits with no shape are approximate circles, and any other
  natural feature the geocoder finds without an outline is a circle around its
  extent, unless it is a river or its extent is long and thin. A host's
  `resolveNamedScope` answers before those circles, with a shape or a box, in
  `analyst_query` and `resolve_area`. Every approximate area says `approximate
  outline` in its scope label, and a count over one may include a few records
  just outside (Denis Groshev, @ZloyS, #2491).
