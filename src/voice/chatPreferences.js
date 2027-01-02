import { msg, t } from '../i18n/index.js';

/**
 * Chat suggestions, past questions and the one chat preference (quick
 * commands, off until turned on), written to the voice control presenter.
 * Autocomplete is always on; past questions are deliberately transient.
 */
export function bindChatPreferences({
  ui,
  getDraft,
  getReference = () => null,
  setDraft,
}) {
  const key = 'gev.chat.preferences';
  let quick = false;
  let recent = [];
  let historyIndex = -1;
  let saved = { text: '', reference: null };
  const resetHistory = () => {
    historyIndex = -1;
    saved = { text: '', reference: null };
  };
  const quickCommands = () =>
    [
      msg('Fly to Tokyo'),
      msg('Show live flights'),
      msg('Reset to globe view'),
      msg('Show earthquakes'),
    ].map((text) => t(text));
  // Arabic short vowels and shadda are optional in writing: typing "تتبع"
  // still finds "تتبّع".
  const fold = (text) =>
    text.toLowerCase().replace(/[\u064B-\u065F\u0670]/g, '');
  try {
    const stored = JSON.parse(localStorage.getItem(key));
    if (typeof stored?.quick === 'boolean') quick = stored.quick;
  } catch {
    /* Storage is optional. */
  }
  function render() {
    const draft = getDraft();
    if (historyIndex >= 0 && draft !== recent[historyIndex]) resetHistory();
    const query = fold(draft.trim());
    const groups = [];
    if (query) {
      const candidates = [...recent, ...(quick ? quickCommands() : [])];
      groups.push({
        label: t('Suggestions'),
        items: [...new Set(candidates)]
          .filter((text) => fold(text).includes(query) && fold(text) !== query)
          .slice(0, 4),
      });
    } else {
      if (quick)
        groups.push({
          label: t('Quick commands'),
          items: quickCommands().slice(0, 3),
        });
    }
    ui.update('chat', {
      quickChecked: quick,
      recent: [...recent],
      suggestions: groups.filter((group) => group.items.length),
    });
  }
  const offLocale = ui.on('locale', render);
  render();
  return {
    render,
    clear() {
      recent = [];
      resetHistory();
      render();
    },
    setQuick(value) {
      quick = Boolean(value);
      try {
        localStorage.setItem(key, JSON.stringify({ quick }));
      } catch {
        /* Storage is optional. */
      }
      render();
    },
    remember(text) {
      resetHistory();
      recent = [text, ...recent.filter((entry) => entry !== text)].slice(0, 8);
      render();
    },
    /**
     * Put a past question in the input. As with Up, Down brings back the
     * draft it replaced.
     * @param {string} text
     */
    recall(text) {
      const index = recent.indexOf(text);
      if (index < 0) return;
      if (historyIndex < 0)
        saved = { text: getDraft(), reference: getReference() };
      historyIndex = index;
      setDraft(text, { caret: text.length });
      render();
    },
    /**
     * Up and Down recall earlier messages from the start of the input, and
     * restore the unsent draft. Returns whether the key was used.
     * @param {KeyboardEvent} event
     */
    keydown(event) {
      const input = event.target;
      if (
        !['ArrowUp', 'ArrowDown'].includes(event.key) ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        input?.selectionStart !== input?.selectionEnd ||
        !recent.length
      )
        return false;
      const up = event.key === 'ArrowUp';
      // Keep history navigation at the start of recalled text, and for Down
      // also at its end, where a picked question leaves the caret. Moving the
      // caret into a message returns arrow keys to native textarea editing.
      const caret = input.selectionStart;
      if (
        up
          ? caret !== 0
          : historyIndex < 0 || (caret !== 0 && caret !== input.value.length)
      )
        return false;
      event.preventDefault();
      if (up) {
        if (historyIndex < 0)
          saved = { text: getDraft(), reference: getReference() };
        historyIndex = Math.min(historyIndex + 1, recent.length - 1);
      } else historyIndex--;
      if (historyIndex < 0)
        setDraft(saved.text, {
          caret: saved.text.length,
          reference: saved.reference,
        });
      else setDraft(recent[historyIndex], { caret: 0 });
      render();
      return true;
    },
    destroy: offLocale,
  };
}
