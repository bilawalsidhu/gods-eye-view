- The shipped app is now **GEV IIN** wherever a person reads its name: the browser
  tab and the installable app's manifest, the Android `app_name`, the iOS display
  name and window title, the Windows installer's product name, shortcut and
  window titles, and `public/logo.svg`, whose title now carries the name and whose
  outline accent moves from `#48b` to `#4CFFB8`. The published artefacts are
  renamed with it — `gev-iin.apk`, `gev-iin.ipa` and
  `gev-iin-windows-setup.exe` — and each publisher deletes the old name once the
  new one is up, so no stale build stays downloadable under it and an install
  older than the rename falls back to the release page for its next update
  instead of quietly keeping an old file. What does not move is what identifies
  the app to the platforms: the Android application id, the iOS bundle identifier
  and the desktop package name, so an existing install updates in place, and
  keys stored under the app's existing origin still resolve (Neo690, #8).
