- Stop the OpenSky track-backfill proxy from turning a varied `icao24` into
  unbounded upstream spend. `/api/flights/track` carries an always-on
  30-per-minute per-client limiter (90 global) on upstream calls; an IPv6
  /64 counts as one client, and a cached answer, a malformed request or a
  request that joins a lookup already in flight for the same `icao24` is not
  charged. Concurrent misses for one `icao24` share a single upstream call. A
  `429` from OpenSky `/tracks/all` starts a cooldown for that credit bucket,
  whose deadline a later, shorter `429` never pulls in: until OpenSky's
  retry-after passes, a track fetched in the last 15 minutes is served and
  other lookups are answered `429` locally instead of asking for 4 more
  credits. Every refusal carries `Cache-Control: no-store`. The `/tracks/*`
  bucket is separate from the `/states/*` one `/api/flights` spends, so a
  flights cooldown does not block backfill. The existing 60-second per-key
  cache bounds memory, not spend. Single-aircraft backfill, issued once per
  selected contact, is unaffected (daikaginza, #685).
