- Stop the OpenSky track-backfill proxy from turning a varied `icao24` into
  unbounded upstream spend. `/api/flights/track` carries an always-on
  30-per-minute per-client limiter (90 global) on upstream calls. A client is
  a socket peer, with the addresses of one IPv6 /64 counted together, so
  users who reach the server through one reverse proxy, or through Docker's
  default bridge network, share one budget. A cached answer, a malformed
  request, or a request that joins a lookup already in flight for the same
  `icao24` is not charged. Concurrent misses for one `icao24` share a single
  upstream call. A `429` from OpenSky `/tracks/all` starts a cooldown for that
  credit bucket, whose deadline a later, shorter `429` never pulls in: until
  OpenSky's retry-after passes, any answer still inside its 60-second cache
  window is served (a fresh `404` included), past that window only a track
  fetched in the last 15 minutes is replayed (never an expired error), and
  other lookups are answered `429` locally instead of asking for 4 more
  credits. The route's `400`, `429` and `502` answers carry
  `Cache-Control: no-store`, like its other answers. The `/tracks/*` bucket
  is separate from the `/states/*` one `/api/flights` spends, so a flights
  cooldown does not block backfill. The existing per-key cache bounds memory
  through its 200-entry and 5 MiB-per-answer caps, not spend. Single-aircraft
  backfill, issued once per selected contact, is unaffected (daikaginza,
  #685).
