- AIS search-and-rescue aircraft and helicopters with non-standard MMSIs (such
  as `SAR 31937`) or an AIS Message 9 report (with or without altitude) and no
  numeric ship-type code are now classified as `aircraft` rather than vessels,
  suppressing 3D ship models, lifting over land, rendering the helicopter or
  turboprop glyph across the map and context UI, and excluding them from vessel
  counts while keeping aircraft-handling ships (`Aircraft Carrier`, `Helicopter
  Carrier`, `Anti-Aircraft Warship`, `Helicopter Support Vessel`) as vessels
  (#2234).
