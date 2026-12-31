- Let voice and typed chat ask for mapped places by more than their kind.
  `osm_query` takes `conditions` ("open 24 hours", "run by the state", "built
  before 1900"), `near` and `farFrom` another kind ("hospitals within 1 km of a
  train station"), and an order. A property OpenStreetMap does not have is
  unknown, never "no", and the answer says for how many places it is known. A
  place mapped twice uses the facts of both mappings (Denis Groshev, @ZloyS,
  #2664).
