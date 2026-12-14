- Areas: an application can add its own section to each area's page
  (`createApplicationTools({ areaPageSection })`, called with a fresh
  element, the area and an abort signal) and put an amber dot on the Areas
  tab (`areas.setAttention`). The standalone shell adds neither (#2344).
