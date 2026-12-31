- Flights, military and vessels size each detection bracket through a kept
  `IconSizer`, which takes the camera once per pass. Each icon's range,
  metres per pixel, near-far scale, recession scale and drawn size are worked
  out in its fields, bit for bit as the helpers give them, so no number is
  passed to or returned from a call per icon (each would be boxed). A pass of
  1,726 flights in view allocates 1.4 KB, down from 109 KB (Sameh Khamis,
  #2387).
