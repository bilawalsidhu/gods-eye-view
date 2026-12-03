- The **iOS publish step refuses a build whose `CURRENT_PROJECT_VERSION` does
  not rise** above the IPA already on `ios-latest`. The number is read from the
  exported `.ipa` (`CFBundleVersion`) and from the published asset it would
  replace, never recomputed from the clock: a rebuild inside the same UTC
  minute, or a rerun of an older commit, now fails with `::error::` instead of
  clobbering a newer app with a downgrade.
