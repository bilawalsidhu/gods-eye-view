---
name: mcp-local-server
description: Run God's Eye View locally and attach its MCP stdio server for Claude Code, Codex, or other MCP clients. Use when setting up MCP, debugging a missing server or empty panel, or connecting an agent to localhost:4173.
---

# God's Eye View — local MCP server

The MCP server is not a standalone daemon. It reads live `/api` data from a
running God's Eye View app, then speaks MCP over stdio (or HTTP at `/mcp`).

## 1. Start the app

From the repository root (Node 24.14+ or 26.x):

```sh
npm ci
npm run doctor
npm run build:panel   # in-conversation globe; rerun after app UI changes
npm run dev           # http://localhost:4173 — leave it running
```

Keys are optional for a keyless boot (Esri imagery + OSM fallback). Paste
optional keys in-app under Provider Settings, or copy `.env.example` to `.env`.

## 2. Run or register the MCP server

Entry point: `server/mcp/stdio.js` (also `npm run mcp`).

```sh
npm run mcp -- --api-base http://localhost:4173
```

On success, stderr prints
`God's Eye View MCP server reading http://localhost:4173` and the process waits
on stdin.

| Client | Add server |
| --- | --- |
| Claude Code | `claude mcp add gods-eye-view -- node /abs/path/gods-eye-view/server/mcp/stdio.js --api-base http://localhost:4173` |
| Codex CLI | `codex mcp add gods-eye-view -- node /abs/path/gods-eye-view/server/mcp/stdio.js --api-base http://localhost:4173` |

This plugin does not bundle the server, because `server/mcp/stdio.js` needs a checkout of the repository.

Use **absolute** paths in client configs (clients do not load your shell
profile). Full steps: [docs/MCP_SETUP.md](../../../../docs/MCP_SETUP.md).

## 3. Smoke-check

Ask: *"Show San Diego in God's Eye View with military flights on."*

- Desktop hosts with MCP Apps show the live globe (first load ~10–20s).
- Claude Code / Codex CLI return data plus a link when the panel is unavailable.

## Troubleshooting

- **Server missing:** run the stdio command in a terminal; path/`args` mistakes
  fail immediately.
- **Panel will not load:** rerun `npm run build:panel`, confirm `npm run dev`.
- **Wrong API base:** pass `--api-base` or set `GEV_API_BASE`.
- **Docker:** the local MCP server is not available under Docker; use a native
  checkout for agent MCP.

Tool catalog and surfaces: [docs/TOOLS.md](../../../../docs/TOOLS.md).
