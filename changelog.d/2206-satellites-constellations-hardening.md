- Suppress docked ISS and Tiangong companion dots at all camera altitudes so
  co-orbiting vehicles never flicker over the station marker at globe range.
  Hydrate the 3D orbital sensor cone on cold satellite share links without
  opening a collapsed Context panel, and stop transient or partial CelesTrak
  refreshes from flashing `LOAD FAILED`. Add extensible `extraGroups` satellite
  catalog support with `satcat: false` handling, canonical constellation/country/
  orbit metadata, selection-triggered GNSS sibling highlighting (GPS, Galileo,
  GLONASS, BeiDou), and bounded round-robin SGP4 budgets for expanded catalogs
  (Bilawal Sidhu, @bilawalsidhu, #2206).
