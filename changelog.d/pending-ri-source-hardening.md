- Recent Imagery copes better with busy imagery hosts. When NASA's catalogue
  or thumbnails, Earth Search or the Sentinel-2 bucket answer 429 or a 5xx, the
  request waits as long as the host asks (else 0.5 s, then 1 s) and tries
  again, up to three times. NASA's catalogue searches now name the app in the
  `Client-Id` header NASA asks for. The Data attribution list credits the data
  behind each NASA day: Copernicus for HLS Sentinel-2, the U.S. Geological
  Survey for HLS Landsat, and NASA LANCE for VIIRS (Denis Groshev, @ZloyS,
  #PENDING).
