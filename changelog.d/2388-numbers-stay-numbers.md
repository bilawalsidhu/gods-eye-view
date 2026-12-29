- A clock's time (`MotionClock`, and the one `motionPosition` hands its time
  over in) is always stored as a number. One other value, such as an
  undefined time, made V8 widen the field for every clock, and every time
  written after was boxed: one such call took a pace reading of 20,000 icons
  from 0.2 KB to 269 KB.
- `toLonLatInto` writes into one kept `LonLat`: the flight, military and
  satellite builders copy its two numbers to their objects, and the satellite
  spotlight objects are `LonLat`s. Five shapes reached its stores, so each
  boxed a number (Sameh Khamis, #2388).
