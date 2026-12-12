// Whether this page is a secure context. A page on plain http at a network address, as a phone on the same Wi-Fi opens
// the dashboard (L1), is not: it never shows a password field and never asks for PostShelf Bridge's pairing code (L6), since
// the server takes a password and gives the code only to this computer (L4, L5).

/** Whether this page is a secure context. Where there is no page at all (the tests, server rendering), it counts as one. */
export const secureContext = (): boolean => globalThis.isSecureContext !== false;

/**
 * This computer's own address of the dashboard, at this page's port (L13): where the lock and PostShelf Bridge's pairing are, as a
 * page on plain http names it. This computer's own `.local` and Wi-Fi addresses are plain http too, so on the computer itself a
 * page at one of them says what a phone's does, and "on the computer" alone would not say where to go.
 */
export function loopbackAddress(): string {
  const port = globalThis.location?.port ?? '';
  return port === '' ? 'http://127.0.0.1' : `http://127.0.0.1:${port}`;
}
