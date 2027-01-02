# God's Eye View agent plugin

Agent-skills plugin for [God's Eye View](https://godseyeview.ai): skills for
running the app, registering its local MCP server, calling globe tools,
configuring providers, and keeping contributor gates green.

The plugin does not bundle the MCP server. `server/mcp/stdio.js` runs from a
checkout of the repository against a running app, so the `mcp-local-server`
skill explains how to register it with your client.

Install from the repository marketplaces (generic `.agents` first, then Claude
Code or Codex). See the **Agent skills / plugin marketplace** section in the
root [README](../../README.md).
