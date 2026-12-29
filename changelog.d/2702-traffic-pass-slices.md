- Dragging the map over a city with Street Traffic on no longer stalls while
  the layer rebuilds its roads: what it made of a road is kept while its tile
  is, and the rest is done a few milliseconds at a time (samehkhamis, #2702).
