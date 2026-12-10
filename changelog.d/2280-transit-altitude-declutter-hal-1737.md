- Declutter Public Transit markers at metro and regional altitudes with
  GPU-driven `scaleByDistance` (`8–35 km`), borderless luminous corridor glow
  pips (`imageLod` for flat silhouettes and upright far-zoom `ViewRef`
  cross-fade for 3D views), generous 24 px click targets, WebGL 2
  `fadeByDistance` (`45–100 km`) so city fleets recede cleanly beneath regional
  airspace, full visibility preservation for selected and cockpit-followed
  vehicles, and per-vehicle slant-range detection gating (`<= 10 km`, smooth
  bracket fade-in over `10–8 km`) so brackets never appear on circular glow
  pips (Bilawal Sidhu, #2280).
