- Clearing or undoing many annotations, a closed Omnibar, infrared cloud
  frames, a cloudless cockpit sky and the wind inspection marker cost less CPU.
  Clear and Undo present the board once instead of once per mark, and Undo
  counts live marks once instead of once per mark it restores. A blurred or
  dismissed Omnibar builds no rows, strip or counts until it is focused again
  or an arrow key reopens it. The infrared cloud key builds its table once per
  strength and skips clear pixels. A cockpit sky with no cloud showing ticks
  once a second instead of every frame, and draws again on the next frame
  when cloud arrives. The wind inspection marker reads the canvas box only
  when something can have moved it. What is drawn is the same as before
  (mazy1998, #2547).
