- Satellites draws classified satellites CelesTrak leaves out (KH-11/USA,
  NROL, NOSS, Mentor and others) from Mike McCants' element sets kept from
  SeeSat-L amateur observations. The server alone fetches them, at most twice
  a day, through `/api/satellites/classified`; each card names "Amateur
  Optical Tracking (SeeSat-L)" as its source, and the satellite tools find
  them by name (Sameh Khamis, @samehkhamis, #2219).
