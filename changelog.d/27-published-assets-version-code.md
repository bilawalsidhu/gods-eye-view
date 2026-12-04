- **The published-assets gate reads the clock version's own `versionCode`.**
  The Android workflow writes `Built from <sha> (<versionName>, versionCode
  <code>)`, but the gate accepted a parenthesis only when it was entirely a
  dotted version, so it reported notes that carry no version and failed
  `apk.version`. It then derived the expected code from the last segment of the
  `versionName`, which under the clock version is the build minute, so
  `apk.version-code` could not pass either. `notesVersion()` now takes the part
  before the comma, a new `notesVersionCode()` reads the code the notes carry,
  and `apk.version-code` compares the APK against it; notes from before the
  clock version, which carry no code, keep the older last-segment reading. Two
  tests cover both note shapes and a matching and a one-off versionCode
  (Neo690, #27).
