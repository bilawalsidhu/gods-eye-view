- A Flights contact can bring its own model, animation and view sprites,
  drawn in its own colours: `createApplicationCatalog({ contactModels })`
  takes models by key, and a record whose `model` names one is drawn with
  it, its glTF animation looping and its views stepping their frames while
  it moves. A Cesium icon set draws views from up to two sheets, one may be
  in colour, and a view's fallback may stay upright (#2216).
- Simulated contacts (`simulated: true`) are drawn and followable, their
  card says "Track: Simulated", and they are left out of counts and answers
  unless asked for with `includeSimulated` (#2216).
- A simulated contact a snapshot leaves out is removed at once, with no
  missed-poll grace or tracked hold (#2216).
- A Flights record may carry its own `registration`, `operator`, `origin`
  and `destination`, shown when the layer's lookups give none; a lookup's
  answer wins. The flights analyst record lists `registration` (#2216).
