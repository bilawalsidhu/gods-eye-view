- Satellite passes is renamed Imaging passes, and Next satellite pass is
  renamed Next pass of a satellite; their tools, ids and typed names stay.
  Imaging passes shows its run as Next pass of a satellite does, with a row
  per satellite. The card holds the soonest pass that can image the place,
  with Path and Open; the bar runs from hours back to hours ahead with a
  line at the current time; Coming up and Recent list every satellite found,
  20 at a time with Show 20 more, each row led by the satellite's name with
  its time, distance from the track and how many passes it has. A recent
  pass picked says when it imaged the place, and Image opens that day in
  Recent Imagery where it has it. The notes that the list was cut go, as
  does grouping by constellation. The `satellite_passes` tool takes a
  `limit` up to 1,000 (60 by default) and gives each row its sensor's
  `field` (Denis Groshev, @ZloyS).
