- Thin Flights when zoomed out, as Flightradar24 does: each ground-fixed
  square about 40 px wide on screen draws two aircraft, airborne before
  grounded, those already drawn before newcomers, higher before lower, so a
  globe or continent view reads as evenly spread traffic instead of a solid
  mass over Europe and the US (a view of Europe from 3,000 km draws about 500
  of the 1,900 aircraft in it, at most four per 40 px instead of 79). Close in
  every aircraft draws, and from mid-range out ground vehicles, light
  aircraft, helicopters and gliders are left out. The tracked aircraft, an
  emergency and one drawn as its 3D model always draw, and the Cockpit is not
  thinned. Thinned, Flights icons keep 0.75 of their size at globe range
  instead of 0.5. The CCTV layer's ground squares now come from the same
  helper (German, @gekh, #2051).
