- Bound the adsbdb enrichment proxy. `/api/adsbdb` had no request limit and no
  cache eviction, so a caller cycling through the callsign or hex keyspace
  could drive unlimited live requests at the free community API and grow
  `.gev-cache/adsbdb.json` without end — every distinct key, 404s included, was
  remembered forever. The route now admits 720 requests/minute per client, an
  IPv4 address or an IPv6 /64 (`GEV_RATELIMIT_ADSBDB_PER_MIN`; one tab's two
  enrichment queues top out at 600), and 2,160/minute across all clients, three
  times the per-client cap. The rest are refused with 429 and `Retry-After: 60`
  before any cache, disk or upstream work. Everyone reaching the server through
  one reverse proxy shares a single per-client budget, so such setups should
  raise `GEV_RATELIMIT_ADSBDB_PER_MIN`. Both enrichment queues already asked
  for a refused lookup again after their 60-second cool-down; they now wait the
  refusal's own `retryAfterMs` instead, 45 seconds for a 429, and the same goes
  for a rate-limited Planespotters photo lookup, which shares the Flights
  queue. Each cache holds
  at most 20,000 entries, dropping the least-recently-written first, an order
  the cache file now keeps across a restart. Entries past the existing 24-hour
  TTL are discarded when the file is read back, and requests that arrive while
  it is read wait for it. Cached answers and response shapes are unchanged
  (daikaginza, #689).
