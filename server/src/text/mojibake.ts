const UTF8 = new TextDecoder('utf-8', { fatal: true });

/**
 * Instagram exports store UTF-8 bytes as Latin-1 escapes ("ð\u009f\u0098\u0082" for 😂).
 * Re-decode those bytes as UTF-8; text that is already correct is returned unchanged.
 */
export function fixMojibake(s: string): string {
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 0xff) return s;
  }
  try {
    return UTF8.decode(Buffer.from(s, 'latin1'));
  } catch {
    return s;
  }
}

/** Returns a copy of `value` with every string (including those nested in arrays/objects) repaired. */
export function fixDeep<T>(value: T): T {
  if (typeof value === 'string') return fixMojibake(value) as T;
  if (Array.isArray(value)) return value.map((item) => fixDeep(item)) as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = fixDeep(item);
    return out as T;
  }
  return value;
}
