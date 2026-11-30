- Draw a timed-imagery video tile only once its video has presented the frame
  asked for, not as soon as its seek ends: on a busy machine the tile could
  be drawn before any frame was shown, leaving it blank while `frameReady`
  said it was ready (samehkhamis, #2034).
