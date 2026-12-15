/** Whether the keys go to a field: a text box, a list, or something editable. */
export function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

/**
 * Whether the keys go to what is being written: a field, but not the chat's composer while it is empty. The composer
 * keeps the focus in a chat, so a waiting request's own keys (a permission's Y, A and N, a question's digits, a plan's
 * Y and N) reach the request until the person starts typing.
 */
export function isWriting(target: EventTarget | null): boolean {
  if (!isTyping(target)) return false;
  return !(target instanceof HTMLTextAreaElement && target.dataset['composer'] !== undefined && target.value === '');
}

/** `?` outside a text field opens the help, at its keys. */
export function isHelpKey(event: KeyboardEvent): boolean {
  return event.key === '?' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.defaultPrevented && !isTyping(event.target);
}

/** Ctrl+M: dictation in a chat, held to talk or tapped to start and stop. It works while typing too. */
export function isDictateKey(event: KeyboardEvent): boolean {
  return event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'm';
}
