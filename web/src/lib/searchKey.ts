/** A key press, as `isSearchKey` reads it, with what the page knew about where it went. */
export type SearchKeyPress = Pick<KeyboardEvent, 'key' | 'code' | 'repeat' | 'isComposing' | 'ctrlKey' | 'metaKey' | 'altKey'> & {
  /** Something has already used this key. */
  defaultPrevented: boolean;
  /** The key went to a field the user types in (an input, a textarea, a select, something contenteditable). */
  targetIsEditable: boolean;
  /** A dialog is open: the post popup, the filters sheet, a picker or another popover (which closes when it loses focus). */
  dialogOpen: boolean;
  /** The search box is out of use: under something inert, such as the password lock's veil. */
  shutOut: boolean;
};

/** Input types that take no typing: a "/" pressed on one of them is still the shortcut. */
const NOT_TYPED_INTO = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image']);

/**
 * Whether an element is a field the user types in: a text input (any type that takes typing), a textarea, a select
 * (it picks by typed letters) or something contenteditable. A focused checkbox is not one: after ticking rows in the
 * list, or after Clear puts the focus on the select-all box, "/" must still reach the search box.
 */
export function typesText(el: { tagName: string; type?: string; isContentEditable: boolean }): boolean {
  if (el.isContentEditable) return true;
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea' || tag === 'select') return true;
  return tag === 'input' && !NOT_TYPED_INTO.has((el.type ?? 'text').toLowerCase());
}

/** One printable ASCII character, the space included. */
const PRINTABLE_ASCII = /^[ -~]$/;

/**
 * Whether a key press is "/", the shortcut that puts the keyboard in the library's search box. Typed as "/" (on some
 * layouts that takes Shift, so Shift is allowed), or pressed at the "/" key's place on a layout that types another
 * script there (an Arabic layout types a letter at it), but not where that place types another ASCII character, which
 * that layout means (a German one types "-" there). It stays out of the way of typing, of a dialog, of the browser's
 * own shortcuts (Ctrl, ⌘, Alt), of a held key's repeats and of an input method's composing.
 */
export function isSearchKey(e: SearchKeyPress): boolean {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return false;
  if (e.targetIsEditable || e.dialogOpen || e.shutOut) return false;
  return e.key === '/' || (e.code === 'Slash' && !PRINTABLE_ASCII.test(e.key));
}
