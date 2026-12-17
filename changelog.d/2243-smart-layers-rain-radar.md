- Rain radar under Smart Layers is now drawn wherever Smart Layers has it on:
  in full across the Country and Regional views (2,400 km down to 120 km),
  fading only across Metro, where it is merely kept, instead of reading `AUTO`
  and on while drawn at 0 to 4 % above 2,000 km and below 110 km. A layer
  whose first request fails is tried again after 15 s, then 60 s, instead of
  staying away for five minutes, and a layer Smart Layers owns across a
  renderer switch keeps its automatic fade (Bilawal Sidhu, @bilawalsidhu,
  #2243).
