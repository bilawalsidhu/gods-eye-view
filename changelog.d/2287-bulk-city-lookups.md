- The Radio panel names its stations' cities in one `nearestCities` lookup,
  cancelled when the stations change, instead of reading the cities index
  station by station. The index helpers that need no pack file move to
  `src/data/cityIndex.js`, exported as `@gods-eye-view/core/data/city-index` and
  re-exported by `wikidataCities.js` (samehkhamis).
