/**
 * The optional OPENFREEMAP_TILEJSON_URL setting, as the page and the MCP server
 * read it: undefined when unset or empty (the public TileJSON stays), else an
 * absolute https URL or a path on the app's own origin. Anything else throws,
 * because the sources would otherwise fall back to the public host without
 * telling the operator who set the variable. The message never echoes the
 * value, which might carry credentials.
 */
export function openFreeMapTileJsonSetting(value) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  if (!text) return undefined;
  const refusal = () =>
    new Error(
      'OPENFREEMAP_TILEJSON_URL must be an absolute https URL or a path on ' +
        'this site such as /tiles/planet, without credentials, query or fragment.',
    );
  if (text.startsWith('/')) {
    if (text.startsWith('//') || /[\\?#\s]/.test(text)) throw refusal();
    return text;
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    throw refusal();
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw refusal();
  return url.href;
}
