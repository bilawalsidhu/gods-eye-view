- MCP and voice tools resolve place names through the keyless Photon geocoder
  when the server has no geocoder configured, instead of failing for every
  name. `PHOTON_URL` chooses its endpoint or turns it off, as for the search
  box (asturksever, #1603).
