- Recent Imagery keeps the detail of bright ground at 10 m. Sentinel-2's
  true-colour image turns white at 25% reflectance, so deserts, snow and salt
  flats came out flat white or pale yellow. When a day's scene previews show
  more clipped ground than cloud, that day is drawn from the red, green and
  blue reflectance bands. They follow the true-colour image's line in the
  darks and roll highlights off towards white instead of clipping them. Every
  other day is drawn as before, at the same cost. A bright day reads about
  twice the bytes. Export uses the same rendering (Denis Groshev, @ZloyS).
