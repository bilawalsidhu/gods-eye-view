// Omnibar lines that ask for an analysis workflow (src/workflows/) at a place:
// "live cameras in Austin", "run next satellite pass over Kyiv", "satellite
// pass here", "cameras at 30.27, -97.74". The workflow is named by its title
// (in English or the page language) or one of its `phrases`.
//
// Enter runs the row (src/ui/omnibarEnter.js) when the line asks outright:
// it starts with "run", or names the workflow in more than one word with a
// place or "here" ("live cameras in Austin"). A one-word name ("cameras in
// Austin") is a layer's word too: the row is offered after the others, and
// only with a place or "here".
import { t, translateKnown } from '../i18n/index.js';

const LEAD =
  /^(?:please\s+)?(?:(run|find|show(?:\s+me)?|list|check|get|start)\s+)?(?:the\s+)?/;
const PLACE = /^\s+(?:at|in|near|over|around|above|for|from)\s+(.+)$/;
const HERE =
  /^\s*(?:(?:right\s+|around\s+|near\s+)?here|nearby|in (?:this )?view|this (?:view|spot|place|area))$/;

const tidy = (text) =>
  String(text ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '');

function namesOf(def) {
  const names = new Set(
    [def.title, translateKnown(def.title), ...(def.phrases ?? [])].map((n) =>
      tidy(n).toLowerCase(),
    ),
  );
  names.delete('');
  return [...names].sort((a, b) => b.length - a.length);
}

/**
 * The workflow a line asks for, and where, or null.
 * @param {string} line The typed line.
 * @param {Array<object>} workflows Registered definitions.
 * @returns {?{def: object, place: ?string, asked: boolean}} `place`: the
 *   place as typed, or null for here (the selected item, the newest drawn
 *   shape or the view).
 */
export function workflowAsk(line, workflows = []) {
  const text = tidy(line);
  const low = text.toLowerCase();
  const lead = LEAD.exec(low);
  const verb = lead[1] ?? null;
  const rest = low.slice(lead[0].length);
  for (const def of workflows)
    for (const name of namesOf(def)) {
      if (rest !== name && !rest.startsWith(`${name} `)) continue;
      const tail = rest.slice(name.length);
      const placed = PLACE.exec(tail);
      // "at this spot", "near here": here, said in so many words.
      const here = HERE.test(tail) || Boolean(placed && HERE.test(placed[1]));
      if (tail && !here && !placed) continue;
      // The place as typed, in its own case where lowercasing kept the length.
      const place =
        placed && !here
          ? (low.length === text.length
              ? text.slice(text.length - placed[1].length)
              : placed[1]
            ).trim()
          : null;
      const saysWhere = Boolean(place) || here || /\bhere$/.test(name);
      // A layer's word alone ("show cctv") asks for no workflow.
      if (!name.includes(' ') && !saysWhere && verb !== 'run') continue;
      return {
        def,
        place,
        asked: verb === 'run' || (name.includes(' ') && saysWhere),
      };
    }
  return null;
}

/** The Omnibar row that starts it (Omnibar.vue `choose`). */
export function workflowRow({ def, place, asked }) {
  return {
    key: `workflow:${def.workflowId}:${place ?? ''}`,
    kind: 'workflow',
    icon: 'play_circle',
    workflowId: def.workflowId,
    place,
    asked,
    label: t('Run {workflow}', { workflow: translateKnown(def.title) }),
    hint: place ?? t('Here'),
  };
}
