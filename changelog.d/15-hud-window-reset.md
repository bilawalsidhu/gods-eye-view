- **A moved HUD window has a visible way home.** Until now the only way back
  from a banner dragged over the imagery was a double-tap the interface never
  mentioned. The DISPLAY panel gains a `HUD windows` row whose RESET button runs
  the reset that gesture already uses — `Hud.resetWindowOffsets()` →
  `hudWindowDrag`'s `reset()` — so both readouts return to their layout spots
  and the stored `gev.hud-window-offsets.v1` entry is left empty. The row shows
  and hides with the HUD, exactly like the `Layout` row above it — it stays
  `display: none` until it receives its `visible` class — and a test covers
  that. No second
  implementation of the reset, and no other stored key is read or written: a
  test seeds a neighbouring preference and asserts it survives. The two new
  strings are translated in fr, es, ru, zh-CN and ar (Neo690, #15).
