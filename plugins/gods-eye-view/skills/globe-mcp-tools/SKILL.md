---
name: globe-mcp-tools
description: Call God's Eye View MCP query tools correctly — area arguments, result caps, show_in_gods_eye_view, and which tools MCP exposes. Use when querying flights, ships, fires, satellites, CCTV, or opening a globe view from an agent.
---

# God's Eye View — MCP tool usage

Tools answer from public live feeds through a composed catalog. Prefer MCP tools
over inventing HTTP calls to `/api`. Full table: [docs/TOOLS.md](../../../../docs/TOOLS.md).

## Area arguments

Location-scoped tools take **exactly one** of:

- `place` — a place name (resolved via the app's geocoder)
- `bbox` — `[west, south, east, north]` in degrees
- `lat` + `lon` with optional `radius_km`

Do not combine `place` with `bbox` or lat/lon in the same call.

## Result shape

Each tool returns a short English `summary` plus structured `data`. Lists are
capped (often 25 rows). Always read `truncated` / `total` before concluding
there is nothing more. Expected failures use codes such as `invalid_arguments`,
`unavailable`, `unsupported`, `malformed`, or `retry_later`.

## Show results on the globe

Many answers include `data.view`. To display one:

1. Call the query tool (for example `aircraft_in_area`, `get_active_fires`,
   `situation_brief`).
2. Call `show_in_gods_eye_view` with that `view`, optionally adding `layers`,
   `style`, `camera`, `annotations`, `follow`, or `street_level`.

Hosts with MCP Apps render `ui://gods-eye-view/globe` in-conversation. Other
hosts get a shareable link. Rebuild the panel after UI changes:
`npm run build:panel`.

## Useful MCP tools (non-exhaustive)

| Goal | Tool |
| --- | --- |
| Aircraft near a place | `aircraft_in_area` (`military: true` for the military feed) |
| Find one flight | `find_aircraft` |
| Ships in an area | `vessels_in_area` / `find_vessel` |
| Quakes / fires / launches | `get_earthquakes`, `get_active_fires`, `get_recent_launches` |
| ISS or imaging passes | `next_satellite_pass`, `satellite_passes`, `satellites_overhead` |
| Public cameras | `find_cctv_cameras`, `get_cctv_snapshot` |
| Combined picture | `situation_brief`, `military_awareness` |
| Open the globe | `show_in_gods_eye_view` |

## What MCP leaves out

MCP intentionally omits tools assistants already cover well without the globe
(place search, routing, plain weather/wind, regional brief, radio, bike share,
transit). Voice has a different surface (no image tools, no app link tool). See
`src/tools/surfaces.js` and [docs/TOOLS.md](../../../../docs/TOOLS.md).

## Good first prompts

- "Aircraft over Texas right now, then show that in God's Eye View."
- "Strongest earthquakes in the last 24 hours."
- "Next ISS pass over Tokyo, then open the view."
