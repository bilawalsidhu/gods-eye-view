- Support Node 24 only: `engines` is `>=24.14.0 <25`, and the setup doctor
  warns on Node 26 as on any newer Node. CI runs the unit tests eight ways and
  each browser check as its own job, so a push is checked in minutes rather
  than a quarter of an hour (Sameh Khamis, #2514).
