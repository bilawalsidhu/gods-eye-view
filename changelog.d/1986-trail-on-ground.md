- Keep a selected flight's history trail out of the ground at its airports.
  The track history sends 0 for a waypoint with no altitude, including the
  take-off roll and the end of an approach, and the trail drew those points
  at sea level, under the field. Taxi, roll and the last of an approach now
  run along the ground floor in one line with the climb or descent, only
  within two minutes and 3 km of the ground; a longer dropout, or one in
  mid-flight, breaks the line instead of running along or diving to the
  ground. Each point stands on the floor under it; while that is still
  unknown, the point is left out, never drawn at sea level or at a
  barometric height, and appears once its floor arrives. The floor is the
  rendered 3D surface where the flights layer has sampled it, as for the live
  aircraft, else bare-earth terrain. The surface is read only under the
  history's reports marked as on the ground, so a runway deck that bare-earth
  terrain puts metres lower lifts those reports onto it; a roll with no
  altitude stays on the bare earth unless a live aircraft has read its spot.
  The surface is never read under a report in the air (with an altitude or
  without one), never in place of a live aircraft's own reading, and a spot the surface check keeps refusing is given up after
  three tries. A floor that arrives after the trail's 1.2 s wait, a
  failed lookup that succeeds on a later poll, or new surface readings
  redraw the history once on it (Denis Groshev, @ZloyS, #1986).
