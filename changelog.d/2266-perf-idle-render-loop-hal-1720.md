- Silence idle GPU/CPU render loops across core moving layers: remove the
  altitude-only model-regime override from aircraft pacing so empty skies under
  33.6 km drop from 30 FPS to idle cadence while active 3D models and Cockpit
  mode stay full speed; cap `rail`, `transit`, `rocket-launches`, `directions`,
  `local-adsb`, and `annotations` continuous holds at 30 FPS and scope
  `rocket-launches` so idle overviews release the loop; coalesce low-rate 3 Hz
  idle timers for flights, military, satellites, and vessels onto one shared
  phase bucket; and stop rescanning the full satellite catalog on inter-pace
  frames while preserving zero-lag timeline scrubbing when paused (Bilawal Sidhu,
  #2266).
