- The map draws at the Display panel's Frame rate whenever it draws
  continuously: a moving layer's pace no longer sets the frame rate of the
  whole map. A layer skips an update only when it has nothing new to show: it
  updates as often as its fastest mark in view needs (about half a pixel an
  update), from 3 a second up to every frame, so a selected aircraft seen
  close moves every frame while a far-off fleet updates 3 to 30 times a
  second (Sameh Khamis, #2524).
- Live vessel placement still runs at most 30 times a second at any Frame
  rate, and Wind's particles are painted as before (at most 30 times a second,
  and on each frame the camera moves), so a fast Frame rate costs no more of
  each frame than before.
