import { normalizeFlightIdentity } from '../data/flightIdentity.js';

/** Six hex digits are an ICAO address, but also fit callsigns like ACA123. */
const HEX_SHAPE = /^[a-f0-9]{6}$/i;

/** Resolve an aircraft from the live feeds, without touching the map. */
export async function lookupVoiceAircraft(
  args,
  { loadCatalog, signal, isCurrent = () => true },
) {
  const fail = (error) => ({
    ok: false,
    tracking: false,
    action: 'track_entity',
    error,
    say: error,
  });
  const current = () => !signal?.aborted && isCurrent();
  if (!current()) return fail('Aircraft request cancelled');
  try {
    const query = normalizeFlightIdentity(args.query);
    const catalog = await loadCatalog?.();
    if (!current()) return fail('Aircraft request cancelled');
    if (!catalog?.lookupAircraft) return fail('Aircraft feeds unavailable');
    // A hex-shaped query is looked up both ways, so a callsign made of hex
    // letters is never mistaken for an address (or the reverse).
    // The address is the raw text: normalizing would turn BA1234 into BAW1234.
    const raw = String(args.query ?? '').trim();
    const asked = HEX_SHAPE.test(raw)
      ? [{ icao24: raw }, { callsign: query }]
      : [{ callsign: query }];
    const lookups = [];
    for (const ask of asked) {
      lookups.push(await catalog.lookupAircraft(ask, { signal }));
      if (!current()) return fail('Aircraft request cancelled');
    }
    const seen = new Set();
    const rows = lookups
      .flatMap((lookup) => lookup.data.rows || [])
      .filter((row) => !seen.has(row.id) && seen.add(row.id));
    const [{ data, summary: base }] = lookups;
    const coverage = data.feeds
      .map(
        (feed) =>
          `${feed.feed}: ${feed.source || 'unknown source'}, observed ${feed.observed_at || 'unknown time'}, ${feed.coverage || 'unknown coverage'}`,
      )
      .join('; ');
    const summary =
      (lookups.length > 1 && rows.length !== (data.rows || []).length
        ? `Found ${rows.length} aircraft matching ${query}.`
        : base) + (coverage ? ` Coverage: ${coverage}.` : '');
    return {
      ok: true,
      action: 'track_entity',
      lookupOnly: true,
      summary,
      say: summary,
      tracking: false,
      data: { ...data, rows, total: rows.length, view: null },
    };
  } catch (error) {
    return {
      ...fail(
        current()
          ? `Aircraft feed lookup failed: ${error.message}`
          : 'Aircraft request cancelled',
      ),
      code: error.code || null,
      retryAfterSeconds: error.retryAfterSeconds ?? null,
    };
  }
}
