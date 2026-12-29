### Performance

- Less main-thread work per frame with the same picture: no ground read under
  the camera above 100 km (each read over 3D tiles waited on the GPU, about
  4 ms); detection sources skip type, label and card lookups they already
  hold; and detection's rows test the horizon on numbers taken once a pass
  instead of a call each (Sameh Khamis, #2478).
