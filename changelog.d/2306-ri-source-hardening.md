- Recent Imagery copes better with busy imagery hosts. When NASA's catalogue
  or thumbnails, Earth Search or the Sentinel-2 bucket answer 429, 500, 502,
  503 or 504, the request is made again, three attempts in all: after 2 s and
  4 s for a 429, after 0.5 s and 1 s otherwise, or as long as a Retry-After
  the browser can read asks. A failed connection is tried once more. NASA's
  catalogue searches now name the app in the `Client-Id` header NASA asks for.
  The Data attribution list credits the data behind each NASA day: Copernicus
  for HLS Sentinel-2, the U.S. Geological Survey for HLS Landsat, and NASA
  LANCE for VIIRS. The day-view icons in the run panel fit their buttons
  again (Denis Groshev, @ZloyS, #2306).
