- Errors keep their cause. When a catch replaces an error with another, the
  caught one now rides along as `cause`, so logs and debuggers show the
  original stack and message. Messages, codes and HTTP/MCP error payloads are
  unchanged (George Haber, @GeoHaber, #2286).
