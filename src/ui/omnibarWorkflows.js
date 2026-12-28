// Omnibar lines that ask for an analysis workflow (src/workflows/) at a place:
// "live cameras in Austin", "run next satellite pass over Kyiv", "satellite
// pass here", "cameras in this view", "cameras at 30.27, -97.74". The
// workflow is named by its title (in English or the page language) or one of
// its `phrases`. A time ("in 2 hours") or a subject ("for the ISS") is not a
// place: such a line is left to the rest of the omnibar.
//
// Enter runs the row (src/ui/omnibarEnter.js) when the line asks outright:
// it starts with "run", or names the workflow in more than one word (or by its
// title, which Japanese and Chinese write without spaces) with a place or
// "here" ("live cameras in Austin"). The name alone opens its Setup, first
// among the rows unless it names a layer too ("live cameras", "directions"):
// that layer's row stays first. A one-word name ("cameras in Austin") is a
// layer's word too: the row is offered after the others, and only with a
// place or "here".
import { t, translateKnown } from '../i18n/index.js';
import { DRAWN_WORDS } from '../workflows/placeScope.js';

const LEAD =
  /^(?:please\s+)?(?:(run|find|show(?:\s+me)?|list|check|get|start)\s+)?(?:the\s+)?/;
const PLACE = /^\s+(?:at|in|near|over|around|above|from)\s+(.+)$/;
// "on" leads only the person's own shape ("on the selected area"): "on the
// map" or "on Monday" is no place.
const ON = /^\s+on\s+(.+)$/;
const HERE =
  /^\s*(?:(?:right\s+|around\s+|near\s+)?(?:here|me|my (?:location|position))|nearby|this (?:spot|place|area))$/;
const VIEW = /^\s*(?:(?:in|on) (?:(?:this|the) )?view|(?:this|the) view)$/;
const TIME =
  /^(?:\d+(?:\.\d+)?\s*(?:h|hrs?|hours?|min(?:ute)?s?|days?|weeks?)|an? (?:hour|day|week)|(?:the )?next (?:\d+ )?\w+|tonight|today|tomorrow)$/;

const tidy = (text) =>
  String(text ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '');

// A second step after the place ("in Austin, then show flights"): more than
// one workflow's worth, so the line goes to the rest of the omnibar whole.
const NEXT_STEP = /(?:[,;]\s*|\s)(?:and\s+)?then\s/;
// Japanese and Chinese write several words without spaces.
const UNSPACED = /[\u3040-\u30ff\u3400-\u9fff]/;
const LAST_PLEASE = /[,\s]\s*please$/i;

/**
 * What a line may call a workflow, longest first: `several` when the name
 * says more than a layer's one word does, `here` when it says where to run
 * ("Live cameras here", in the page language too).
 */
function namesOf(def) {
  const title = tidy(def.title).toLowerCase();
  const own = tidy(translateKnown(def.title)).toLowerCase();
  const names = new Set([
    title,
    own,
    ...(def.phrases ?? []).map((n) => tidy(n).toLowerCase()),
  ]);
  names.delete('');
  return [...names]
    .sort((a, b) => b.length - a.length)
    .map((name) => ({
      name,
      titled: name === title || name === own,
      several: name.includes(' ') || (name === own && UNSPACED.test(name)),
      here: /\bhere$/.test(name) || (name === own && /\bhere$/.test(title)),
    }));
}

/**
 * The workflow a line asks for, and where, or null.
 * @param {string} line The typed line.
 * @param {Array<object>} workflows Registered definitions.
 * @returns {?{def: object, phrase: string, place: ?string, where: string, asked: boolean, setup?: true}}
 *   `place`: the place as typed, or null for `where`: `here` (the selected
 *   item, the newest drawn shape or the view, the first the workflow takes),
 *   `view` (asked for in so many words) or `drawn` (the drawn shape whose
 *   card is open, else the newest). `setup`: the line is the workflow's name
 *   alone, so its row opens Setup.
 */
export function workflowAsk(line, workflows = []) {
  const text = tidy(line).replace(LAST_PLEASE, '');
  const low = text.toLowerCase();
  const lead = LEAD.exec(low);
  const verb = lead[1] ?? null;
  const rest = low.slice(lead[0].length);
  for (const def of workflows)
    for (const { name, several, titled, here: saysHere } of namesOf(def)) {
      if (rest !== name && !rest.startsWith(`${name} `)) continue;
      const tail = rest.slice(name.length);
      const on = ON.exec(tail);
      const placed =
        PLACE.exec(tail) ?? (on && DRAWN_WORDS.test(on[1].trim()) ? on : null);
      // "in this view": the view, whatever is selected or drawn.
      const view = VIEW.test(tail) || Boolean(placed && VIEW.test(placed[1]));
      // "from the drawn area", "in this shape": the person's own shape.
      const drawn = Boolean(placed && DRAWN_WORDS.test(placed[1].trim()));
      // "at this spot", "near here": here, said in so many words.
      const here =
        view ||
        drawn ||
        HERE.test(tail) ||
        Boolean(placed && HERE.test(placed[1]));
      if (tail && !here && !placed) continue;
      if (placed && !here && TIME.test(placed[1].trim())) continue;
      if (placed && NEXT_STEP.test(placed[1])) continue;
      // The place as typed, in its own case where lowercasing kept the length.
      const place =
        placed && !here
          ? (low.length === text.length
              ? text.slice(text.length - placed[1].length)
              : placed[1]
            ).trim()
          : null;
      const saysWhere = Boolean(place) || here || saysHere;
      // The workflow's name and nothing else ("dark vessel detection", in the
      // page language too): its Setup, which asks where.
      const setup = !saysWhere && verb !== 'run' && (several || titled);
      // A layer's word alone ("show cctv") asks for no workflow.
      if (!setup && !saysWhere && verb !== 'run') continue;
      return {
        def,
        phrase: name,
        place,
        where: view ? 'view' : drawn ? 'drawn' : 'here',
        asked: verb === 'run' || (several && saysWhere),
        ...(setup ? { setup } : {}),
      };
    }
  return null;
}

/** The Omnibar row that starts it (Omnibar.vue `choose`). */
export function workflowRow({
  def,
  phrase,
  place,
  where = 'here',
  asked,
  setup = false,
}) {
  if (setup)
    return {
      key: `workflow:${def.workflowId}:setup`,
      kind: 'workflow',
      icon: 'tune',
      workflowId: def.workflowId,
      phrase,
      setup,
      asked,
      label: t('Setup · {name}', { name: translateKnown(def.title) }),
      hint: t('Workflows'),
    };
  return {
    key: `workflow:${def.workflowId}:${place ?? where}`,
    kind: 'workflow',
    icon: 'play_circle',
    workflowId: def.workflowId,
    phrase,
    place,
    where,
    asked,
    label: t('Run {workflow}', { workflow: translateKnown(def.title) }),
    hint:
      place ??
      (where === 'view'
        ? t('This view')
        : where === 'drawn'
          ? t('Drawn area')
          : t('Here')),
  };
}

/**
 * Why a workflow row could not start, in the page language: `no_place`
 * (with `place` as typed), `no_drawn` (nothing drawn), `nowhere`, `busy`
 * or `not_started` (with the workflow's `name`, translated).
 */
export function workflowRefusal(reason, { name = '', place = '' } = {}) {
  if (reason === 'no_place') return t('No place found for {place}.', { place });
  if (reason === 'no_drawn') return t('Draw or select a shape first.');
  if (reason === 'busy') return t('{name} is already running.', { name });
  if (reason === 'not_started') return t('{name} could not start.', { name });
  return t(
    'Select something on the map, draw a shape, or move the view to run a workflow.',
  );
}
