/** Only changed, editable settings are sent. Clearing the MCP URL removes it. */
export function collectAiSettings(settings, edits) {
  const updates = {};
  for (const [name, field] of Object.entries(settings)) {
    if (field.external || !Object.hasOwn(edits, name)) continue;
    const value = edits[name].trim();
    if (value !== field.value) updates[name] = value || null;
  }
  return updates;
}
