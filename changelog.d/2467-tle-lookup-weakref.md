- Matching a mission payload by name no longer keeps a whole satellite
  catalog's parsed entries for as long as the layer lives (about 6 MiB after
  one Space Missions switch-on): they are held weakly, so one roster's lookups
  share a parse and the entries go once nothing uses them (Sameh Khamis,
  #2467).
