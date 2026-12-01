- Voice runs the tool calls of one reply in the order the model made them,
  each after the one before it has answered, and asks for one follow-up once
  the last has finished. Before, they started together, so "turn on rain
  radar and go back a day" moved the time before the layer was on. Each
  reply keeps its own order when replies overlap. A call that never answers
  holds the next one and the follow-up for 35 seconds at most. A call
  cancelled, or a voice session reset, while it waits its turn does not run,
  and the follow-up is told about a call that failed even when a later one
  completed (Mazeyar Moeini Feizabadi; Sameh Khamis, #2066).
- Cockpit entry on a named aircraft searches every loaded aircraft: a busy sky
  holds more than the first 2,000 it read, so an aircraft voice had just
  selected could come back as not loaded. `track_entity` naming an aircraft,
  vessel or satellite layer that is off turns it on and searches it (Sameh
  Khamis, #2066).
