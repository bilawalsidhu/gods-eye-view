- Let voice find aircraft by flight number or ICAO beyond loaded map layers with
  `track_entity` `lookupOnly`, reporting feed source, observation time and
  coverage without moving the map. Ship and satellite requests are refused with a
  redirect, hex-letter callsigns such as ACA123 are found, and three-letter
  designators keep their digits, including leading zeroes, while two-letter ones
  are expanded and zero-stripped, so BA0123 is looked up as BAW123 (RealBhupesh,
  issue #1563).
