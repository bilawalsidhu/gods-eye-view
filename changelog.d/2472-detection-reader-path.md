### Performance

- Detection icons' positions are read each frame without allocating: the
  shared motion evaluator, called with every layer's shapes, made a number
  object per icon per frame (Sameh Khamis).
