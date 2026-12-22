- A failed Cesium geometry build no longer stops the globe. The failed shape
  is left out, the rest keeps drawing, and Retry no longer stops the globe on
  it again. The render error notice for a failed request shows its HTTP status,
  when it has one, and a short preview of the reply (manjunath22466, #2316).
