### Performance

- An aircraft drawn by the Flights layer's own motion keeps the curves of the
  two pairs of reports it was last drawn on, not one for each of the up to 24
  reports it remembers. With 14,068 aircraft on their own motion, memory held
  after 24 zoom cycles fell from 781 MiB to 434 MiB (German Khokhlov, #2446).
