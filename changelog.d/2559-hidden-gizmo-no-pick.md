- With ADJUST on and no camera to adjust, moving the mouse over the map no
  longer reads pixels back from the GPU for the hidden calibration handles:
  the hidden gizmo answers no pick, so each mouse move does about a third of
  the work it did. The handles pick as before once shown (mazy1998, #2559).
