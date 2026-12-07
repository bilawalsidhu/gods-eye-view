- Add an opt-in Wisconsin 511 (511WI) CCTV pack. It uses the same CARS/511
  camera API as Ontario 511 with a free developer key
  (`WISCONSIN_511_API_KEY`), loads only with `CCTV_WISCONSIN_ENABLED=1`, makes
  no request without both, and pins frames to `511wi.gov/map/Cctv/`. 511WI's
  developer key terms are still to be confirmed (yourname, #2199).
