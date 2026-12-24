- Let a host ask typed chat a question together with the data it is about. The
  `chat-ask` event takes `{text, reference, resolveReference}` as well as a
  string; the draft being written, its reference and its attachments stay as
  they are. The sender's callback now gets `false` when there is no question to
  send, instead of no answer (Denis Groshev, @ZloyS, #2660).
