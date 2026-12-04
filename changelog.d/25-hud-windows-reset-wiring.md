- **The HUD window RESET button now works.** #15 offered the double-tap reset
  as a `HUD windows` row in the DISPLAY panel, but the shell never handed
  `_hudWindowsReset` to `DisplayBindings`: `bindDisplayControls` skips a missing
  element in silence, so the button rendered, took the click and reset nothing.
  The field is passed again, and a test compares the elements the panel binds
  with the ones the shell hands over, so the next control added on one side only
  fails there instead of in a browser. `Hud.resetWindowOffsets()` still owns the
  reset; nothing about the offsets or the stored `gev.hud-window-offsets.v1`
  changed (Neo690, #25).
