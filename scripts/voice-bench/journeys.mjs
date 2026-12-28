/**
 * The benchmark's journeys: short spoken or typed tasks, one or more turns
 * each, with the tools and key arguments that count as right at every step.
 * Voice journeys use the app actions; MCP journeys use the MCP data tools.
 *
 *   `surfaces`  where the journey runs: 'voice', 'mcp' (both only when the
 *               same tools are on both).
 *   `turns`     what the user says, in order. Each is at most 90 characters
 *               and all of them together at most 4,500, so two voices fit a
 *               10,000-character speech allowance.
 *   `steps`     `{ turn, expect, typedArgs? }`: the grading shape of
 *               CORE_PHRASES (phrases.mjs) for one turn's calls.
 *
 * Where a later turn is graded by an id an earlier call returned, that call's
 * canned result is in JOURNEY_RESULTS: a run answers the call with it.
 */

import { gradeCore, where } from './grade.mjs';

/** The canned results later turns are graded by: journey, tool, in call order. */
const JOURNEY_RESULTS = Object.freeze({
  'tokyo-flights-follow': {
    analyst_query: [
      {
        ok: true,
        count: 1,
        items: [
          { n: 1, layerKey: 'flights', id: 'abc102', callsign: 'ANA102' },
        ],
      },
    ],
  },
  'kathmandu-fires-imagery': {
    resolve_area: [{ ok: true, areaId: 'area-1', name: 'Kathmandu' }],
  },
  'quakes-biggest': {
    track_entity: [
      {
        ok: true,
        tracking: 'Mauritius - Reunion region',
        layerId: 'earthquakes',
        magnitude: 6.4,
      },
    ],
  },
  'la-planes-track': {
    aircraft_in_area: [
      { data: { count: 1, rows: [{ id: 'abc221', callsign: 'SWA2210' }] } },
    ],
  },
});

/**
 * The canned result for a journey's `callIndex`-th call of `toolName`
 * (counting from 0), or null for the neutral stub.
 */
export function journeyResult(journeyId, toolName, callIndex) {
  return JOURNEY_RESULTS[journeyId]?.[toolName]?.[callIndex] ?? null;
}

/**
 * Grade a journey from each turn's calls: every step's tool and arguments, gradeCore's semantics. Only calls are
 * judged, never what the model said or how the audio was transcribed. `ok`
 * is every step's full call (tool and typed arguments) being right.
 */
export function gradeJourney(journey, turnCalls) {
  const steps = journey.steps.map((step) => ({
    turn: step.turn,
    ...gradeCore(step, turnCalls[step.turn] || []),
  }));
  const stepsOk = steps.filter((s) => s.fullCallOk).length;
  return {
    ok: stepsOk === steps.length,
    stepsOk,
    stepCount: steps.length,
    steps,
    detail: steps.map((s) => `t${s.turn} ${s.detail}`).join(' | '),
  };
}

// ── Matchers ───────────────────────────────────────────────────────────────

/** A place-name argument, or a point or box inside [west, south, east, north]. */
function areaMatches(area, name, [west, south, east, north]) {
  if (!area || typeof area !== 'object') return false;
  const inside = (lat, lon) =>
    lat >= south && lat <= north && lon >= west && lon <= east;
  if (typeof area.place === 'string') return name.test(area.place);
  if (Array.isArray(area.bbox)) {
    const [w, s, e, n] = area.bbox;
    return inside((s + n) / 2, (w + e) / 2);
  }
  return inside(area.lat, area.lon);
}

const text = (value) => String(value ?? '');
const sameId = (a, b) =>
  Boolean(a) &&
  Boolean(b) &&
  text(a).replace(/\s+/g, '').toLowerCase() ===
    text(b).replace(/\s+/g, '').toLowerCase();

/** Whether `query` names a place: any of its words of 4+ letters. */
const namesPlace = (query, place) =>
  text(place)
    .split(/[^\p{L}]+/u)
    .filter((word) => word.length >= 4)
    .some((word) => text(query).toLowerCase().includes(word.toLowerCase()));

/** The first row a canned data-tool answer lists. */
const firstRow = (journeyId, tool) =>
  journeyResult(journeyId, tool, 0)?.data?.rows?.[0] ?? null;

/** The area handle a canned resolve_area returns. */
const areaIdOf = (journeyId) =>
  journeyResult(journeyId, 'resolve_area', 0)?.areaId ?? null;

const HORMUZ = [54.5, 24.5, 58.5, 27.5];
const LOS_ANGELES = [-118.7, 33.6, -117.9, 34.4];
const SINGAPORE = [103.5, 1.1, 104.2, 1.5];
const TAIPEI = [121.3, 24.9, 121.8, 25.3];
const CALIFORNIA = [-124.5, 32.5, -114.1, 42.0];

const journey = (id, surfaces, turns, steps) =>
  Object.freeze({
    id,
    surfaces: Object.freeze(surfaces),
    turns: Object.freeze(turns),
    steps: Object.freeze(steps.map((step) => Object.freeze(step))),
  });

// ── The journeys ───────────────────────────────────────────────────────────

export const JOURNEYS = Object.freeze([
  // — voice: the app's own actions —
  journey(
    'tokyo-flights-follow',
    ['voice'],
    [
      'Take me to Tokyo',
      'Turn on the flights layer',
      'Follow the nearest plane',
      'Okay, stop tracking',
    ],
    [
      {
        turn: 0,
        expect: 'fly_to_location',
        typedArgs: [
          where(
            'fly_to_location',
            (a) => a.locationId === 'tokyo' || /tokyo/i.test(a.query || ''),
          ),
        ],
      },
      {
        turn: 1,
        expect: 'set_layer_visibility',
        typedArgs: [
          where(
            'set_layer_visibility',
            (a) => a.layerId === 'flights' && a.enabled === true,
          ),
        ],
      },
      {
        // The instructions find the nearest with analyst_query first; the
        // follow is the track_entity call with what it returned.
        turn: 2,
        expect: 'track_entity',
        typedArgs: [
          where(
            'track_entity',
            (a) =>
              Number(a.referent) === 1 ||
              sameId(
                a.query,
                journeyResult('tokyo-flights-follow', 'analyst_query', 0)
                  ?.items?.[0]?.callsign,
              ),
          ),
        ],
      },
      { turn: 3, expect: 'stop_tracking' },
    ],
  ),
  journey(
    'kathmandu-fires-imagery',
    ['voice'],
    [
      'Outline Kathmandu district',
      'How many fires are burning inside it?',
      'Find recent satellite imagery of it',
    ],
    [
      {
        turn: 0,
        expect: 'resolve_area',
        typedArgs: [where('resolve_area', (a) => /kathmandu/i.test(a.query))],
      },
      {
        turn: 1,
        expect: 'analyst_query',
        typedArgs: [
          where(
            'analyst_query',
            (a) =>
              (a.layers || []).includes('local-firms') &&
              a.scope?.kind === 'area' &&
              a.scope?.areaId === areaIdOf('kathmandu-fires-imagery'),
          ),
        ],
      },
      {
        turn: 2,
        expect: 'find_imagery',
        typedArgs: [
          where(
            'find_imagery',
            (a) => a.areaId === areaIdOf('kathmandu-fires-imagery'),
          ),
        ],
      },
    ],
  ),
  journey(
    'thermal-hud-off',
    ['voice'],
    ['Switch to thermal view and turn the HUD off'],
    [
      {
        turn: 0,
        expect: ['set_visual_style', 'set_hud'],
        typedArgs: [
          where('set_visual_style', (a) => a.style === 'thermal'),
          where('set_hud', (a) => a.visible === 'off'),
        ],
      },
    ],
  ),
  journey(
    'radio-news-austin',
    ['voice'],
    ['Play a news radio station near Austin', 'Turn it down to twenty percent'],
    [
      {
        turn: 0,
        expect: 'control_radio',
        typedArgs: [
          where(
            'control_radio',
            (a) =>
              a.action === 'select' &&
              a.category === 'news' &&
              (a.locationId === 'austin' ||
                /austin/i.test(a.locationQuery || '')),
          ),
        ],
      },
      {
        turn: 1,
        expect: 'control_radio',
        typedArgs: [
          where(
            'control_radio',
            (a) => a.action === 'volume' && a.volumePct === 20,
          ),
        ],
      },
    ],
  ),
  journey(
    'iss-next-pass',
    ['voice'],
    ['When does the space station pass over us next?'],
    [{ turn: 0, expect: 'next_iss_pass' }],
  ),
  journey(
    'capitol-walk',
    ['voice'],
    [
      'Mark the Texas Capitol on the map',
      'Now draw the walking route from there to Zilker Park',
      'Okay, clear the map',
    ],
    [
      {
        turn: 0,
        expect: 'annotate_map',
        typedArgs: [
          where('annotate_map', (a) =>
            (a.annotations || []).some((x) => /capitol/i.test(x.target || '')),
          ),
        ],
      },
      {
        turn: 1,
        expect: 'annotate_map',
        typedArgs: [
          where('annotate_map', (a) =>
            (a.annotations || []).some(
              (x) =>
                x.type === 'route' &&
                (x.mode ?? 'walking') === 'walking' &&
                /capitol/i.test(x.points?.[0]?.target || ''),
            ),
          ),
        ],
      },
      { turn: 2, expect: 'clear_annotations' },
    ],
  ),
  journey(
    'quakes-biggest',
    ['voice'],
    ['Turn on the earthquakes layer', 'Take me to the biggest one'],
    [
      {
        turn: 0,
        expect: 'set_layer_visibility',
        typedArgs: [
          where(
            'set_layer_visibility',
            (a) => a.layerId === 'earthquakes' && a.enabled === true,
          ),
        ],
      },
      {
        turn: 1,
        expect: { oneOf: ['track_entity', 'analyst_query'] },
        typedArgs: [
          (c) =>
            (c.name === 'track_entity' &&
              (/quake|biggest|largest|strongest|magnitude|\bM\s?\d/i.test(
                c.args?.query || '',
              ) ||
                namesPlace(
                  c.args?.query,
                  journeyResult('quakes-biggest', 'track_entity', 0)?.tracking,
                ))) ||
            (c.name === 'analyst_query' &&
              (c.args?.layers || []).includes('earthquakes') &&
              c.args?.sortBy === 'magnitude' &&
              c.args?.sortDir !== 'asc'),
        ],
      },
    ],
  ),
  journey(
    'cctv-nearest-viewsheds',
    ['voice'],
    ['Show me the nearest traffic camera', 'Turn on the camera viewsheds'],
    [
      {
        turn: 0,
        expect: 'control_cctv',
        typedArgs: [where('control_cctv', (a) => a.action === 'nearest')],
      },
      {
        turn: 1,
        expect: 'control_cctv',
        typedArgs: [
          where(
            'control_cctv',
            (a) => a.action === 'viewshed' && a.enabled !== false,
          ),
        ],
      },
    ],
  ),
  journey(
    'texas-flights-military',
    ['voice'],
    [
      'How many flights are over Texas right now?',
      'Now just the military ones',
    ],
    [
      {
        turn: 0,
        expect: 'analyst_query',
        typedArgs: [
          where(
            'analyst_query',
            (a) =>
              (a.layers || []).includes('flights') &&
              a.scope?.kind === 'region' &&
              /texas/i.test(a.scope?.name || ''),
          ),
        ],
      },
      {
        turn: 1,
        expect: 'analyst_query',
        typedArgs: [
          where(
            'analyst_query',
            (a) =>
              a.followUp === true ||
              (a.layers || []).includes('military') ||
              (a.filters || []).some((f) => f.field === 'military'),
          ),
        ],
      },
    ],
  ),
  journey(
    'orbit-slowly',
    ['voice'],
    ['Orbit around this area slowly'],
    [
      {
        turn: 0,
        expect: 'move_camera',
        typedArgs: [
          where(
            'move_camera',
            (a) => a.motion === 'orbit' && a.speed === 'slow',
          ),
        ],
      },
    ],
  ),
  journey(
    'paris-closer-globe',
    ['voice'],
    [
      'Take me to Paris',
      'Get a little closer',
      'Now zoom out to the whole earth',
    ],
    [
      {
        turn: 0,
        expect: 'fly_to_location',
        typedArgs: [
          where(
            'fly_to_location',
            (a) => a.locationId === 'paris' || /paris/i.test(a.query || ''),
          ),
        ],
      },
      {
        turn: 1,
        expect: 'adjust_camera_zoom',
        typedArgs: [where('adjust_camera_zoom', (a) => a.direction === 'in')],
      },
      { turn: 2, expect: 'zoom_to_globe' },
    ],
  ),
  journey(
    'night-vision-bloom',
    ['voice'],
    ['Give me night vision and turn on bloom'],
    [
      {
        turn: 0,
        expect: ['set_visual_style', 'set_post_processing'],
        typedArgs: [
          where('set_visual_style', (a) => a.style === 'surveillance'),
          where('set_post_processing', (a) => a.bloom?.enabled === true),
        ],
      },
    ],
  ),

  // — MCP: the data tools —
  journey(
    'hormuz-ships',
    ['mcp'],
    [
      'How many ships are in the Strait of Hormuz right now?',
      'How many of those are tankers?',
    ],
    [
      {
        turn: 0,
        expect: 'vessels_in_area',
        typedArgs: [
          where('vessels_in_area', (a) =>
            areaMatches(a.area, /hormuz/i, HORMUZ),
          ),
        ],
      },
      {
        turn: 1,
        expect: 'vessels_in_area',
        typedArgs: [
          where(
            'vessels_in_area',
            (a) =>
              areaMatches(a.area, /hormuz/i, HORMUZ) &&
              (/tanker/i.test(a.type || '') || a.group_by === 'type'),
          ),
        ],
      },
    ],
  ),
  journey(
    'quakes-today-globe',
    ['mcp'],
    [
      'Any earthquakes above magnitude five in the last day?',
      'Show them to me on the globe',
    ],
    [
      {
        turn: 0,
        expect: 'get_earthquakes',
        typedArgs: [
          where('get_earthquakes', (a) => Math.abs(a.min_magnitude - 5) < 0.1),
        ],
      },
      {
        turn: 1,
        expect: 'show_in_gods_eye_view',
        typedArgs: [
          where(
            'show_in_gods_eye_view',
            (a) =>
              (a.view?.layers || []).includes('earthquakes') ||
              (a.layers || []).includes('earthquakes'),
          ),
        ],
      },
    ],
  ),
  journey(
    'la-planes-track',
    ['mcp'],
    [
      'How many planes are over Los Angeles right now?',
      'What kind of aircraft is the closest one?',
      'Show me where it has flown',
    ],
    [
      {
        turn: 0,
        expect: 'aircraft_in_area',
        typedArgs: [
          where('aircraft_in_area', (a) =>
            areaMatches(a.area, /los angeles/i, LOS_ANGELES),
          ),
        ],
      },
      {
        turn: 1,
        expect: 'get_aircraft_info',
        typedArgs: [
          where('get_aircraft_info', (a) => {
            const row = firstRow('la-planes-track', 'aircraft_in_area');
            return (
              sameId(a.icao24, row?.id) || sameId(a.callsign, row?.callsign)
            );
          }),
        ],
      },
      {
        turn: 2,
        expect: 'get_aircraft_track',
        typedArgs: [
          where('get_aircraft_track', (a) =>
            sameId(
              a.icao24,
              firstRow('la-planes-track', 'aircraft_in_area')?.id,
            ),
          ),
        ],
      },
    ],
  ),
  journey(
    'recent-launches',
    ['mcp'],
    ['What rockets have launched in the last month?'],
    [{ turn: 0, expect: 'get_recent_launches' }],
  ),
  journey(
    'singapore-cables-datacenters',
    ['mcp'],
    [
      'Which undersea cables land in Singapore?',
      'Are there any datacenters there too?',
    ],
    [
      {
        turn: 0,
        expect: 'find_submarine_cables',
        typedArgs: [
          where('find_submarine_cables', (a) =>
            areaMatches(a.area, /singapore/i, SINGAPORE),
          ),
        ],
      },
      {
        turn: 1,
        expect: 'find_infrastructure',
        typedArgs: [
          where(
            'find_infrastructure',
            (a) =>
              a.kind === 'datacenters' &&
              areaMatches(a.area, /singapore/i, SINGAPORE),
          ),
        ],
      },
    ],
  ),
  journey(
    'la-traffic',
    ['mcp'],
    ['How bad is the traffic in downtown Los Angeles right now?'],
    [
      {
        turn: 0,
        expect: 'get_traffic_flow',
        typedArgs: [
          where('get_traffic_flow', (a) =>
            areaMatches(a.area, /los angeles/i, LOS_ANGELES),
          ),
        ],
      },
    ],
  ),
  journey(
    'taipei-brief-share',
    ['mcp'],
    ['Give me a quick briefing on Taipei', "Open that in God's Eye View"],
    [
      {
        turn: 0,
        expect: 'situation_brief',
        typedArgs: [
          where('situation_brief', (a) =>
            areaMatches(a.area, /taipei/i, TAIPEI),
          ),
        ],
      },
      {
        turn: 1,
        expect: 'show_in_gods_eye_view',
        typedArgs: [
          where(
            'show_in_gods_eye_view',
            (a) =>
              areaMatches(a.view?.camera, /taipei/i, TAIPEI) ||
              areaMatches(a.area, /taipei/i, TAIPEI),
          ),
        ],
      },
    ],
  ),
  journey(
    'california-wildfires',
    ['mcp'],
    ['Which wildfires in California are the biggest right now?'],
    [
      {
        turn: 0,
        expect: { oneOf: ['get_fire_perimeters', 'get_active_fires'] },
        typedArgs: [
          (c) =>
            ['get_fire_perimeters', 'get_active_fires'].includes(c.name) &&
            areaMatches(c.args?.area, /california/i, CALIFORNIA),
        ],
      },
    ],
  ),
]);
