- Mapped Installations markers no longer move as you zoom or pan. A base wider
  than a map tile, such as Fort Campbell, had its marker recomputed from
  whichever tile fragments the view held and could move several kilometres
  between zooms. A named installation now stands at its names-pack label point
  at every zoom and from every source (named points, vector tiles, Overpass),
  and an unnamed area keeps the first interior point found for it. A close view
  that does not contain the label point shows the outline without bringing the
  marker into view. A named airfield inside a base (Campbell Army Airfield in
  Fort Campbell) keeps its own marker at close zooms instead of being merged
  into the base, and a wide view draws a base as one point without its
  cantonment, airfields or ranges beside it. Wide-view points no longer swap
  for one another as the view moves: the thinning grid is fixed to the world,
  so zooming in only adds sites and zooming out only removes them. On a cold
  load, polygons that arrive before the names pack are outlined without a
  marker until its point is known, so a marker is never drawn at a provisional
  point and then moved (Bilawal Sidhu, @bilawalsidhu, #2241).
