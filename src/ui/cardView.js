import { nextTick } from 'vue';

// How a card was left, for Back to hand back: More details open or closed,
// and how far the panel holding it was scrolled.

export function scrollerOf(el) {
  const sheet = el?.closest('body.mobile-shell #right-context-rail');
  return sheet ?? el?.closest('.global-context-panel-inner') ?? null;
}

/**
 * @param {?Element} card The card's root element.
 * @returns {?{moreOpen: boolean, scrollTop: number}}
 */
export function readCardView(card) {
  const scroller = scrollerOf(card);
  if (!scroller) return null;
  return {
    moreOpen: Boolean(card.querySelector('.entity-card__more')?.open),
    scrollTop: scroller.scrollTop,
  };
}

/**
 * Put a card back as `view` read it, once the card has rendered.
 * @param {() => ?Element} getCard
 * @param {{moreOpen?: boolean, scrollTop?: number}} view
 */
export async function applyCardView(getCard, view) {
  await nextTick();
  const card = getCard();
  if (!card || !view) return;
  const more = card.querySelector('.entity-card__more');
  if (more) more.open = view.moreOpen;
  const scroller = scrollerOf(card);
  if (scroller && Number.isFinite(view.scrollTop))
    scroller.scrollTop = view.scrollTop;
}
