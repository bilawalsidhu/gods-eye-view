import { shallowReactive } from 'vue';

/**
 * Where an application draws its own parts of an answer. `cardBodies` maps a
 * result card's `kind` to a component that takes the place of the card's
 * title, chips, lines and notes, with props `{ card, surface }`. `replyFooter`
 * is drawn under each reply with `{ results, surface }`, the tool results that
 * reply used. `surface` is 'chat' or 'voice'. Empty, nothing changes.
 */
export const answerSlots = shallowReactive({
  cardBodies: {},
  replyFooter: null,
});

/**
 * @param {{ cardBodies?: Record<string, object>, replyFooter?: object|null }|null} slots
 *   null empties both.
 */
export function setAnswerSlots(slots) {
  answerSlots.cardBodies = { ...slots?.cardBodies };
  answerSlots.replyFooter = slots?.replyFooter ?? null;
}
