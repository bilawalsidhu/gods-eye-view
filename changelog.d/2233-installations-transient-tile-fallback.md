- Mapped Installations now falls back to OpenStreetMap vector tiles when
  `/api/military-installations` hits a transient Overpass failure (`429`, `502`,
  `503`, `504`, `rate_limited`, `timeout`, `query_failed`, or a transient
  network error) instead of leaving fresh viewports empty. Permanent capability
  misses still switch to tiles for the session, while transient failures recover
  to live Overpass on the next healthy request and surface the original error
  metadata if tile fallback also fails (Bilawal Sidhu, @bilawalsidhu, #2233).
