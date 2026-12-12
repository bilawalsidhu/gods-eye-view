- A failed Cesium geometry build no longer stops the globe. The failed shape
  stays out, while working geometry can remain visible. Retry can restart a
  stopped render loop, and failed request details now show the reason and a
  short reply preview when available (manjunath22466, #2316).
