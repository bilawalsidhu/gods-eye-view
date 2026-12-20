### Performance

- Moving icons copy their motion field by field by name: a move makes about
  29 bytes of garbage instead of 181, about 1 MB/s less with Satellites
  gliding (Sameh Khamis).
