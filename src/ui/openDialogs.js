import { readonly, shallowRef } from 'vue';
import { followRootClass } from './rail/rootClass.js';

/**
 * A dialog that is open on the page: a native `<dialog>` that is open (the
 * kit's UiDialog), or an dialog or alertdialog that is not hidden
 * (the keys dialog, the data attribution sheet, the welcome card, a camera's
 * enlarged view, a guide's callout). A dialog that is closed is `hidden` or
 * not on the page at all.
 */
export const OPEN_DIALOG =
  'dialog[open], [role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden])';
// Every dialog, open or not: what `OPEN_DIALOG` can come to match.
const ANY_DIALOG = 'dialog, [role="dialog"], [role="alertdialog"]';

const open = shallowRef(false);
/**
 * Whether a dialog is open: the one signal for whatever must give way to a
 * dialog (the Stories announcement). It is false until something follows the
 * page with `followOpenDialogs`. While it is true the page's root element
 * also carries the class `dialog-open`, for a stylesheet.
 */
export const dialogOpen = readonly(open);

let followers = 0;
let stop = null;

/**
 * Keep `dialogOpen` (and the root class `dialog-open`) in step with `doc`:
 * a dialog coming, going, opening or closing anywhere in its body. Several
 * callers share one observer; it stops when the last lets go.
 * @param {Document} [doc]
 * @returns {() => void} Lets go; later calls do nothing.
 */
export function followOpenDialogs(doc = globalThis.document) {
  if (!doc) return () => {};
  followers += 1;
  stop ??= followRootClass(
    doc,
    'dialog-open',
    () => (open.value = Boolean(doc.body?.querySelector(OPEN_DIALOG))),
    (observer) => {
      const body = doc.body;
      if (!body) return;
      observer.observe(body, { childList: true, subtree: true });
      for (const el of body.querySelectorAll(ANY_DIALOG))
        observer.observe(el, {
          attributes: true,
          attributeFilter: ['open', 'hidden', 'role'],
        });
    },
  );
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    followers -= 1;
    if (followers > 0) return;
    stop?.();
    stop = null;
    open.value = false;
  };
}
