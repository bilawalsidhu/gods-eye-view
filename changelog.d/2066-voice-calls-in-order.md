- Voice runs the tool calls of one reply in the order the model made them,
  each after the one before it has answered, and asks for one follow-up once
  the last has finished. Before, they started together, so "turn on rain
  radar and go back a day" moved the time before the layer was on. Each
  reply keeps its own order when replies overlap. A call not finished 35
  seconds after it started (time spent waiting for an earlier step does not
  count) no longer holds the calls after it or the follow-up: if it has not
  answered by then, it is answered as still running, its own result, if it
  comes, is not sent, and the calls waiting for it go ahead. A call still
  waiting well past that is answered as not run and does not run. A call
  cancelled, or a voice session reset, while it waits its turn does not
  run, and the follow-up is told about the first call that failed, was not
  run or was still running, even when a later one completed
  (Mazeyar Moeini Feizabadi; Sameh Khamis, #2066).
- Cockpit entry on a named aircraft searches every loaded aircraft: a busy sky
  holds more than the first 2,000 it read, so an aircraft voice had just
  selected could come back as not loaded. `track_entity` naming an aircraft,
  vessel or satellite layer that is off says so, and its new `enableLayers:
  true` turns that layer on and searches it (Sameh
  Khamis, #2066).
