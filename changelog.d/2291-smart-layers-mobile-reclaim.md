- On constrained and touch-only devices, Smart Layers now reclaims cached memory
  from retired layers and refunds their session budget slot once release is
  confirmed, enforces a single concurrent heavy automatic layer so AIS and Active
  Fires do not stack, applies mobile volume caps to Street Traffic, Public
  Transit, and Rail (reconciling already-loaded data on cap changes), and aborts
  stale pre-motion admissions on `moveStart` without changing desktop behavior
  (Mazeyar Moeini Feizabadi, @mazy1998, #2291).
