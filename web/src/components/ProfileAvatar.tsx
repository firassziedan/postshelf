import { LABEL_COLORS } from '../../../shared/types.ts';

/** The same color every time for one account: a hash of its username picks one of the label colors. */
export function avatarColor(username: string): string {
  let hash = 0;
  for (const ch of username) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return LABEL_COLORS[hash % LABEL_COLORS.length] ?? LABEL_COLORS[0];
}

/** The letter an avatar shows: the username's first letter or digit, upper-cased (`_x` shows X); `@` with none. */
export function avatarLetter(username: string): string {
  const match = /[\p{L}\p{N}]/u.exec(username);
  return match ? match[0].toLocaleUpperCase() : '@';
}

/**
 * A round badge standing for an account: its first letter on its color (Instagram's own picture is not stored, so
 * this is what tells profiles apart at a glance). Decorative: the account's name is always written beside it.
 */
export function ProfileAvatar({ username, className = 'size-5 text-[10px]' }: { username: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center rounded-full font-semibold text-white ${className}`}
      style={{ backgroundColor: avatarColor(username) }}
    >
      {avatarLetter(username)}
    </span>
  );
}
