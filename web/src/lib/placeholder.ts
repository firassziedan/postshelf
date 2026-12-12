/** 32-bit FNV-1a over UTF-16 code units: small, fast, and spreads similar names far apart. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

const NEUTRAL = 'linear-gradient(160deg, hsl(240 0% 26%), hsl(240 0% 12%))';

/**
 * The stand-in image for a post whose thumbnail is not downloaded: a diagonal two-colour gradient picked
 * from the owner's name, so one account's posts look alike and different accounts look different.
 * No owner gives a plain grey. Deep, muted colours, darkening towards the bottom, so text laid over it stays readable.
 */
export function placeholderGradient(owner: string | null): string {
  if (!owner) return NEUTRAL;
  const h = hash(owner);
  const hue = h % 360;
  const shift = 30 + ((h >>> 9) % 60);
  return `linear-gradient(160deg, hsl(${hue} 38% 34%), hsl(${(hue + shift) % 360} 42% 15%))`;
}
