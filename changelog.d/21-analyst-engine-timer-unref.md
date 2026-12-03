- The **250k-row ranking test no longer hangs when its query is rejected**:
  the tick interval that proves the scan yields is `unref`'d, so a failure
  before `clearInterval` ends the test with its assertion instead of holding
  the event loop open until the runner times the job out.
