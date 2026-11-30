- A Fire Perimeters source may list the analyst fields its fires carry
  (`analystFields`). Analyst queries then refuse any other field
  (`FIELD_UNAVAILABLE`) instead of answering zero. A fire may also carry a
  fixed `analystPoint`, which analyst queries over an area use in place of
  the card anchor, so such a count no longer changes with the camera.
  Distance scopes (in view, a radius, a pointer) still count the fire where
  it is drawn. WFIGS is unchanged (German, @gekh, #1968).
