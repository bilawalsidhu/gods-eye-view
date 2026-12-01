- Correct nearly antipodal WGS84 geodesic distances and endpoints. Vincenty
  non-convergence now falls back to Karney's inverse method, while converged
  pairs keep the renderer-compatible result (sanketpatel32, #2058).
