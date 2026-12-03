- The **APK's version is the build clock**, not `1000 + run_number`.
  `versionName` is `1.<days since 2026-01-01 UTC>.<minutes into that UTC day>`
  and `versionCode` counts whole seconds since the same instant, so both only
  grow with time and a build made now outranks every build made earlier,
  whoever made it. The old scheme let a local build carry any `versionCode` it
  liked, and Android refuses every update whose code is not above the installed
  one, so such a build sat above the published APK until `run_number` caught up
  — the failure the desktop hit with a local `1.0.200`. The version is now
  computed in `android/app/build.gradle`, the `GEV_VERSION_CODE` and
  `GEV_VERSION_NAME` overrides are gone, and the release notes read the value
  AGP records in `output-metadata.json` instead of recomputing a clock that has
  moved since the build started (Neo690, #16).
