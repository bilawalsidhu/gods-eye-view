- Mapped Installations markers no longer move as you zoom or pan. A base wider
  than a map tile, such as Fort Campbell, had its marker recomputed from
  whichever tile fragments the view held and could move several kilometres
  between zooms. A named installation now stands at its names-pack label point
  at every zoom and from every source (named points, vector tiles, Overpass),
  and an unnamed area keeps the first interior point found for it. A close view
  that does not contain the label point shows the outline without bringing the
  marker into view (Bilawal Sidhu, @bilawalsidhu, #2241).
