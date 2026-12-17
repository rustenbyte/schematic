/** What is typed in a chat's box and not yet sent, kept in the browser across reloads. */
export function draftKey(chatId: string): string {
  return `ci.draft.${chatId}`;
}

/** The files attached in a chat's box and not yet sent (their names on the hub), kept beside its draft. */
export function attachedKey(chatId: string): string {
  return `ci.attached.${chatId}`;
}

/** Adds `text` to a chat's draft, after a blank line when there is one already. */
export function addToDraft(chatId: string, text: string): void {
  const now = (localStorage.getItem(draftKey(chatId)) ?? '').trimEnd();
  localStorage.setItem(draftKey(chatId), now === '' ? `${text} ` : `${now}\n\n${text} `);
}
