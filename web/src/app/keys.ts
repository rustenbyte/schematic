/** Whether the keys go to a field: a text box, a list, or something editable. */
export function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

/** `?` outside a text field opens the help, at its keys. */
export function isHelpKey(event: KeyboardEvent): boolean {
  return event.key === '?' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.defaultPrevented && !isTyping(event.target);
}
