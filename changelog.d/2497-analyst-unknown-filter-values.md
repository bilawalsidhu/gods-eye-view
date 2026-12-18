- Say when an analyst count leaves records out because a filtered value is
  unknown. "Delta flights landing at JFK" counted 0 because most live flights
  carry no route; the answer now reports `unknownValues`, the card reads
  "destination unknown for 23 matching flights, not counted", and an `only` or
  `highlight` request paints nothing instead of a "0 in area" chip that hid
  every flight (asturksever, #2497).
