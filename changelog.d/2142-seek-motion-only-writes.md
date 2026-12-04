- Moving the time on the timeline back draws its first frame sooner: each
  moved icon is written with only where it is and how it moves, not its
  whole look, and vessels send theirs to the renderer in one write
  (Sameh Khamis, #2142).
