- The map draws at the Display panel's Frame rate whenever it draws
  continuously: a moving layer's pace (3 to 30 updates a second) no longer
  sets the frame rate of the whole map. Each layer still updates at its own
  pace and skips its work on the frames between, so it looks and costs what
  it did; everything else (the camera, tiles, effects, other layers) draws
  every frame (Sameh Khamis, #2524).
