- Retry a Bike Share city whose stations failed to load on the next status
  poll, so a brief network drop no longer leaves `GBFS fetch error` on the row
  until the camera moves (Gonzalo, @g-avalos, #2448).
