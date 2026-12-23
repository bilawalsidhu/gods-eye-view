import { setResultPresenter } from '../voice/resultDisplay.js';
import { setAnswerSlots } from '../ui/answerSlots.js';

/**
 * An application's own hooks on the answers (createApplicationTools'
 * `voice.answerHost`): `presentResult(name, result, args, card)` looks at each
 * tool result before its card is shown (see `setResultPresenter`);
 * `cardBodies` maps a card's `kind` to a component drawn in place of the
 * card's title, chips, lines and notes, with `{ card, surface }`;
 * `replyFooter` is a component drawn under each reply, with `{ results,
 * surface }` (`surface` is 'chat' or 'voice'); `attachmentsNote` is a
 * component drawn over the chat draft's attachments, while there are any,
 * with `{ count }`. `destroy` takes them all away.
 */
export function installAnswerHost({
  presentResult = null,
  cardBodies = {},
  replyFooter = null,
  attachmentsNote = null,
} = {}) {
  setResultPresenter(presentResult);
  setAnswerSlots({ cardBodies, replyFooter, attachmentsNote });
  return {
    destroy() {
      setResultPresenter(null);
      setAnswerSlots(null);
    },
  };
}
