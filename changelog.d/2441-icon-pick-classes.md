### Performance

- Each GPU icon row's pick objects are small classes with shared accessors, 
  not object literals with a getter and setter made per row: a 28,000-row set 
  held 23 MiB of pick objects, 3.5 MiB now. (Sameh Khamis).
