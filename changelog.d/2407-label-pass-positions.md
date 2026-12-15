### Performance

- The label pass reads each candidate's position once a pass into numbers,
  and its horizon test, projection and bracket-group sample work on those
  (`isOccludedAt` on the renderer query, `isPointVisibleAt` on the overlay's
  horizon, `DetectionBracketGroups.sampleAtXYZ`, `worldCellKeyAt`): each read
  the point again in code that reads points of every kind, where a point
  stored as a class has its numbers boxed. Every frame of four seeded
  detection scenes is as before (Sameh Khamis).
