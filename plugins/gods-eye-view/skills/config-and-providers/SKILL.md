---
name: config-and-providers
description: Configure God's Eye View keys and providers via Provider Settings or .env — what is keyless, what is optional, and which secrets stay server-side. Use when enabling Google 3D, voice, AIS, FIRMS, OpenAQ, or diagnosing a missing-key layer.
---

# God's Eye View — config and providers

Most layers have a **keyless** path. The app boots without credentials on Esri
World Imagery (OSM fallback). Only add keys for capabilities you need.

## Preferred setup

1. Run `npm run dev`.
2. Open **Provider Settings** (POWER UP chip) and paste keys there.
3. The panel writes this checkout's `.env` (owner-only) and restarts the dev
   server. Under Pinokio it writes `pinokio/ENVIRONMENT` instead.

For headless or scripted setups, copy `.env.example` → `.env` and fill values.
Never commit `.env`. Reference: `.env.example` and [README.md](../../../../README.md).

## Common optional keys

| Variable | Purpose | Exposure |
| --- | --- | --- |
| `GOOGLE_MAPS_API_KEY` | Direct Google 3D Tiles, place search, Street View | Client-exposed — restrict by referrer/API |
| `GOOGLE_MAPS_SERVER_API_KEY` | Server Places / Street View fallback | Server-only (optional split) |
| `CESIUM_ION_TOKEN` | Ion-hosted Google 3D, Bing, world terrain | Client-exposed — restrict token |
| `OPENAI_API_KEY` | Realtime voice + typed chat | Server-only; browser gets short-lived tokens |
| AIS / FIRMS / OpenAQ / news / etc. | See `.env.example` | Mostly server-side |

Client-exposed keys appear in the bundle by design — scope them; do not treat
obscurity as security ([SECURITY.md](../../../../SECURITY.md)).

## Voice auth notes

- Default cloud voice: `OPENAI_API_KEY`.
- Provider Settings can use a local ChatGPT/Codex OAuth session to mint the
  same kind of short-lived Realtime credential; OAuth is refused for
  non-loopback clients.
- Local MCP and ChatGPT OAuth voice are **not** available under Docker.

## Agent checklist

- Missing imagery or search → check Google / ion keys and map tray fallback.
- Voice unavailable → server-side OpenAI key or OAuth path; confirm loopback.
- MCP tools empty or failing → app must be running; keys only matter for the
  specific feed that tool reads (many queries are keyless).
- After changing browser keys, rebuild (`npm run build` / restart `npm run
  dev`) so the client bundle picks them up.
