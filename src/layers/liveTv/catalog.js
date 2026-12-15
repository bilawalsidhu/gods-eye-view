const MAX_TEXT = 240;
const MAX_URL = 2048;
const MAX_STREAMS_PER_CHANNEL = 20;

function cleanText(value, limit = MAX_TEXT) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

function cleanLabels(value) {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .map((label) => cleanText(label, 48))
        .filter(Boolean)
        .slice(0, 12),
    ),
  ];
}

function isPublicHostname(hostname) {
  const host = hostname.toLowerCase();
  return (
    host.includes('.') &&
    !['.local', '.localhost', '.internal', '.test'].some((suffix) =>
      host.endsWith(suffix),
    ) &&
    host !== 'localhost' &&
    !/^\d+(?:\.\d+){3}$/.test(host) &&
    !host.startsWith('[') &&
    !host.includes(':')
  );
}

/** Accept a public HTTPS HLS URL; never use this to fetch a stream server-side. */
export function isSafeLiveTvStreamUrl(value) {
  if (typeof value !== 'string' || value.length > MAX_URL) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      isPublicHostname(url.hostname) &&
      /\.m3u8$/i.test(url.pathname)
    );
  } catch {
    return false;
  }
}

function safeLogoUrl(value) {
  if (typeof value !== 'string' || value.length > MAX_URL) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      isPublicHostname(url.hostname)
      ? url.href
      : '';
  } catch {
    return '';
  }
}

function textList(value, limit = 12) {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(value.map((item) => cleanText(item, 48)).filter(Boolean)),
  ].slice(0, limit);
}

function channelStreams(streams) {
  const unique = new Map();
  for (const stream of streams) {
    if (!isSafeLiveTvStreamUrl(stream.url)) continue;
    const url = new URL(stream.url).href;
    if (unique.has(url)) continue;
    const status = cleanText(stream.status, 32).toLowerCase();
    const labels = cleanLabels(stream.labels);
    unique.set(url, {
      url,
      quality: cleanText(stream.quality, 24),
      labels,
      status,
      geoBlocked:
        status.includes('geo') ||
        status.includes('blocked') ||
        labels.some((label) => /geo.?block|geo.?restricted/i.test(label)),
    });
    if (unique.size >= MAX_STREAMS_PER_CHANNEL) break;
  }
  return [...unique.values()].sort(
    (a, b) =>
      Number(a.status !== 'online') - Number(b.status !== 'online') ||
      a.quality.localeCompare(b.quality),
  );
}

/**
 * Join iptv-org's runtime channel, stream and logo catalog files into a
 * bounded, country-indexed directory.
 */
export function joinLiveTvCatalog(
  { channels, streams, logos },
  { now = Date.now } = {},
) {
  if (![channels, streams, logos].every(Array.isArray))
    throw new TypeError('iptv-org catalog files must be arrays');

  const streamsByChannel = new Map();
  for (const stream of streams) {
    if (
      !stream ||
      typeof stream !== 'object' ||
      typeof stream.channel !== 'string' ||
      typeof stream.url !== 'string'
    )
      continue;
    const list = streamsByChannel.get(stream.channel) || [];
    list.push(stream);
    streamsByChannel.set(stream.channel, list);
  }

  const logosByChannel = new Map();
  for (const logo of logos) {
    if (!logo || typeof logo.channel !== 'string') continue;
    const url = safeLogoUrl(logo.url);
    if (url && !logosByChannel.has(logo.channel))
      logosByChannel.set(logo.channel, url);
  }

  const byCountry = new Map();
  const seen = new Set();
  for (const channel of channels) {
    if (
      !channel ||
      typeof channel !== 'object' ||
      typeof channel.id !== 'string' ||
      typeof channel.name !== 'string' ||
      channel.is_nsfw === true ||
      channel.closed ||
      channel.is_closed === true ||
      String(channel.status || '').toLowerCase() === 'closed' ||
      !/^[A-Z]{2}$/.test(String(channel.country || '').toUpperCase()) ||
      seen.has(channel.id)
    )
      continue;
    const countryCode = String(channel.country).toUpperCase();
    const playableStreams = channelStreams(
      streamsByChannel.get(channel.id) || [],
    );
    if (!playableStreams.length) continue;

    const item = {
      id: cleanText(channel.id, 100),
      name: cleanText(channel.name),
      countryCode,
      network: cleanText(channel.network),
      categories: textList(channel.categories),
      logo: logosByChannel.get(channel.id) || '',
      streams: playableStreams,
    };
    if (!item.id || !item.name) continue;
    seen.add(item.id);
    const group = byCountry.get(countryCode) || [];
    group.push(item);
    byCountry.set(countryCode, group);
  }

  const countries = [...byCountry]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([code, rows]) => ({
      code,
      channels: rows.sort((a, b) => a.name.localeCompare(b.name)),
      count: rows.length,
    }));
  return {
    updatedAt: new Date(now()).toISOString(),
    totalChannels: seen.size,
    countries,
  };
}

/** Validate a normalized catalog received by the browser before using it. */
export function normalizeLiveTvCatalog(value) {
  if (!value || !Array.isArray(value.countries))
    throw new TypeError('Live TV catalog has an invalid shape');
  const countries = [];
  const seen = new Set();
  for (const country of value.countries) {
    if (
      !country ||
      !/^[A-Z]{2}$/.test(country.code || '') ||
      !Array.isArray(country.channels) ||
      seen.has(country.code)
    )
      continue;
    seen.add(country.code);
    const channels = [];
    for (const channel of country.channels) {
      if (
        !channel ||
        typeof channel.id !== 'string' ||
        typeof channel.name !== 'string' ||
        channel.countryCode !== country.code ||
        !Array.isArray(channel.streams)
      )
        continue;
      const streams = channel.streams
        .filter((stream) => isSafeLiveTvStreamUrl(stream?.url))
        .slice(0, MAX_STREAMS_PER_CHANNEL)
        .map((stream) => ({
          url: new URL(stream.url).href,
          quality: cleanText(stream.quality, 24),
          labels: cleanLabels(stream.labels),
          status: cleanText(stream.status, 32).toLowerCase(),
          geoBlocked: stream.geoBlocked === true,
        }));
      if (!streams.length) continue;
      channels.push({
        id: cleanText(channel.id, 100),
        name: cleanText(channel.name),
        countryCode: country.code,
        network: cleanText(channel.network),
        categories: textList(channel.categories),
        logo: safeLogoUrl(channel.logo),
        streams,
      });
    }
    countries.push({ code: country.code, channels, count: channels.length });
  }
  return {
    updatedAt: cleanText(value.updatedAt, 64),
    totalChannels: countries.reduce((sum, item) => sum + item.count, 0),
    countries,
  };
}

/** Resolve a country name or ISO alpha-2 code against an indexed catalog. */
export function resolveLiveTvCountry(value, countries, locale = 'en') {
  const needle = cleanText(value, 80).toLocaleLowerCase(locale);
  if (!needle) return null;
  const code = needle.toUpperCase();
  const matchByCode = countries.find((country) => country.code === code);
  if (matchByCode) return matchByCode;
  if (typeof Intl.DisplayNames !== 'function') return null;
  const names = new Intl.DisplayNames([locale, 'en'], { type: 'region' });
  return (
    countries.find(
      (country) => names.of(country.code)?.toLocaleLowerCase(locale) === needle,
    ) || null
  );
}
