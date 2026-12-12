- Recent Imagery keeps the detail of bright ground at 10 m. Sentinel-2's
  true-colour image turns white at 25% reflectance, so deserts, snow and salt
  flats came out flat white or pale yellow. When a scene's preview shows at
  least 10 points more clipped ground than its cloud cover, that day is drawn
  from the red, green and blue reflectance bands: darker ground looks as
  before, and highlights roll off towards white instead of clipping. Other
  days are drawn as before; checking a day costs one small preview image per
  scene. A bright day downloads about 2.5 to 3 times the bytes. Export uses
  the same rendering (Denis Groshev, @ZloyS, #2165).
