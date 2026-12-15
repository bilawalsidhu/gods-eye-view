### Performance

- `query.isOccludedAt` does the horizon test on numbers, the same sums in the
  same order as Cesium's `EllipsoidalOccluder`: the label pass's test no
  longer goes through Cesium's shared vector functions, which boxed each
  number they read (Sameh Khamis).
