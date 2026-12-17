- The detection pass reads the camera once per pass for aircraft, not once per aircraft:
  - **Per-aircraft lookups:** it hands each `getDetectableObjectById` and `getTrackedDetectableObject` call a pass number. The aircraft and military layers keep the pose, the horizon, the canvas height and the drawn-scale view for that pass. Each pose read built new vectors and an east-north-up frame.
  - **Icon pace:** reads each icon's position into two kept points.
  (Sameh Khamis, #2338).
