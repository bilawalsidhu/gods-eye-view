// The app server's OpenAQ route as get_air_quality sees it, for tests.
import { parseOpenAqView } from '../../server/providers/openAq.js';
import { composeCatalog, coreTools } from '../tools/index.js';
import { createToolServices } from '../tools/services.js';

export const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

// The app server's OpenAQ route as the tool sees it: the real view parser
// (HTTP 400 on refusal), then a fixed payload.
export function routeFetch(payload) {
  const calls = [];
  const fetchImpl = async (input) => {
    const url = new URL(String(input), 'http://app.test');
    if (url.pathname !== '/api/air-quality/openaq') return json(404, {});
    calls.push(url.search);
    try {
      parseOpenAqView(url.searchParams.get('view'));
    } catch (e) {
      return json(e.status || 400, { error: 'OpenAQ unavailable' });
    }
    return json(200, payload);
  };
  return { calls, fetchImpl };
}

export const catalogFor = (fetchImpl) =>
  composeCatalog({
    tools: coreTools,
    services: createToolServices({ fetchImpl, appUrl: 'http://app.test' }),
  });
