- The published-assets gate now checks the installer `latest.yml` names instead
  of the file name it had memorised, and takes the APK name from
  `install-latest-apk.mjs`, the updater that downloads it: a rolling release
  republished under the newer brand reads as the file it is rather than as a
  missing artifact. The Android check also reads `apksigner` from build-tools
  37, which prints one `V2`/`V3.0 Signer:` block per scheme instead of a
  numbered signer — the shape the gate had parsed since 34. Both shapes are
  merged by certificate digest, so a rotated key still counts as two signers,
  and a release whose signature genuinely does not verify still fails.
