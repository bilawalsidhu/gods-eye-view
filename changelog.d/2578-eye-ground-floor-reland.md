- The ground-floor change of #2560 is back without its frame cost. While
  the camera is dragged, points and icons on the ground floor are now looked
  at only once the camera has moved far enough that they could switch
  between their floor and the drawn ground. Rewriting other points of the
  same set every frame costs nothing extra, and nothing is allocated per
  frame for them or for the names and cards that follow them. A camera
  controller can now ask the renderer where no ground can stand under the
  camera, and skip its own ground sample there (samehkhamis, #2578).
