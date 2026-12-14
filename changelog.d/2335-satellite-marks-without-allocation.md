- The satellites' per-frame work allocates far less:
  - **Detection pass:** marks are a class of their own, the list is refilled in place, and a mark's class text is kept until its class, group, constellation, language or wording changes. 2,863 marks allocate 0.1 KB a paint instead of 363 KB.
  - **Frame tick:**
    - The dots changed in a frame are marked in a kept list, not a `Set` emptied and refilled every frame, which allocated about 32 KB a frame.
    - A dot's pace mark is a class of its own, and the time it was last reckoned for is kept on its point, not on the catalog entry. Each write of those was boxed, about 37 KB a frame.
    - `Map` loops walk keys rather than entries.
  (Sameh Khamis, #2335).
