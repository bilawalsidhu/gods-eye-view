- A solid line in runs drawn over the surface (`clampTo: 'overlay'` with
  `breaks`, not pickable) holds one copy of each point, 28 bytes, where its
  Cesium polyline geometry made an object and several copies of four vertices a
  point. It looks the same, and is built as before where the scene cannot draw
  instances (Sameh Khamis, @samehkhamis, #2676).
