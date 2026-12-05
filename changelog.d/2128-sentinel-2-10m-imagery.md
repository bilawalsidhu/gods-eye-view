- Recent Imagery lists Sentinel-2 L2A days at 10 m for boxes up to 200 km a
  side, from Element 84's Earth Search. The browser reads the scenes'
  Cloud-Optimised GeoTIFFs to drape a day and to EXPORT it at native 10 m up to
  about 4,000 px a side, with the Copernicus credit below the image. The imagery tool
  names the newest 10 m day, and voice can ask for Sentinel-2 alone. A DETAIL
  switch (10 m · 30 m · 250 m) replaces the source chips. Until you pick a
  level it lists 10 m and 30 m days and, for a box up to 200 km, starts with
  the newest clear 10 m day. A host's recent-imagery source now provides
  `search`, which lists every source's days. `createRecentImagerySource()` no
  longer returns `searchHls` (Denis Groshev, @ZloyS, #2128).
