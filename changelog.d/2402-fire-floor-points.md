### Performance

- A fire's floor is read every frame through a point kept with it
  (`floorPoint` and `readFloorPoint` on the ground floor, `cellKeyAt` and
  `realEllipsoidalGroundByKey` on the terrain heights): the keys of its cell
  are worked out once, and the height comes back in a kept typed array rather
  than as a returned number. The same cells are read and kept recent in the
  same order as `cachedGroundFloor`. For 400 fires in a Node rig the fires'
  detection pass went from about 25 KB to 0.2 KB allocated per frame (Sameh
  Khamis).
