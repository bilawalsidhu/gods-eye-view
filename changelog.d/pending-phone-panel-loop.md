- On phones, the side panels no longer lay themselves out on every frame. Each
  layout pass rewrote three classes even when nothing changed, and any class
  write woke the next pass, so the page never went idle (Denis Groshev,
  @ZloyS).
