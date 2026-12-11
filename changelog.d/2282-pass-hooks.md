- Let an app that adds its own workflows judge satellite passes and draw what
  a sensor covers: an evidence item's `band` (rings beside its track) is drawn
  under its path as amber areas with no size label when Path is pressed, and
  `@gods-eye-view/core/tools` exports the satellite lookup and pass maths the
  pass tools use, with the great-circle helpers at
  `@gods-eye-view/core/geo/distance`. Path draws a row's path again after Hide
  on map instead of doing nothing, and is pressed only while the path shows;
  a satellite named with a category is found only in that category (Denis
  Groshev, @ZloyS, #2282).
