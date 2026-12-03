- The **APK's version is the build clock**, not `1000 + run_number`.
  `versionName` is `1.<days since 2026-01-01 UTC>.<minutes into that UTC day>`
  and `versionCode` counts whole seconds since the same instant, so both only
  grow with time and a build made now outranks every build made earlier,
  whoever made it. The old scheme let a local build carry any `versionCode` it
  liked, and Android refuses every update whose code is not above the installed
  one, so such a build sat above the published APK until `run_number` caught up
  — the failure the desktop hit with a local `1.0.200`. The version is now
  computed in `android/app/build.gradle`, and the `GEV_VERSION_CODE` and
  `GEV_VERSION_NAME` overrides are gone.
- The **release notes describe the APK that is uploaded**, not a version the job
  recomputed. `scripts/apk-badging.mjs` reads `versionName` and `versionCode` out
  of the built APK with `aapt badging` — the same manifest the phone compares —
  and fails on a package line it cannot parse rather than printing a value
  nothing verified; an AGP intermediate's path is no longer trusted. The job then
  downloads the published `apk-latest` APK, reads its code the same way, and
  refuses to publish when the new `versionCode` is not above it, because Android
  would decline that update and the rolling release would point at an APK no
  phone installs (Neo690, #16).
