- Name the host an MCP tool could not reach. When the local MCP server cannot
  connect to a feed it fetches itself, such as USGS for `get_earthquakes`, or
  to the app at `--api-base`, the tool now answers `unavailable` with the host
  and Node's reason (name lookup, refused, reset, timed out or an untrusted
  HTTPS certificate) instead of "The tool failed; try again later"
  (Meet-1010, #2188).
