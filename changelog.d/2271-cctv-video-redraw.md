- A playing CCTV video on its plane redraws the scene once per frame it
  presents, not every display frame: a camera that sends a few frames a second
  no longer keeps the whole globe redrawing at the display's rate. It still
  holds continuous rendering, uncapped, while another owner holds it, so a
  slower holder does not cap the video (Sameh Khamis, @samehkhamis, #2271).
