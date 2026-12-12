/**
 * One pass over a caption. Each match is a link or @mention to skip, a #hashtag (group 1: skipped, but see
 * below), or a letter (group 2) that decides the direction. Digits, punctuation, spaces and emoji are not
 * letters, so they are passed over without a match.
 * Instagram usernames are ASCII; hashtags may hold any letter, digit or mark (and the joiners Arabic uses).
 */
const TOKEN =
  /(?:https?:\/\/|www\.)\S*|(#[\p{L}\p{N}\p{M}_\u200c\u200d]+)|@[A-Za-z0-9._]+|(\p{L})/giu;

const LETTER = /\p{L}/u;
const RIGHT_TO_LEFT_LETTER = /[\p{Script_Extensions=Arabic}\p{Script_Extensions=Hebrew}]/u;

const directionOf = (letter: string): 'rtl' | 'ltr' => (RIGHT_TO_LEFT_LETTER.test(letter) ? 'rtl' : 'ltr');

/**
 * The direction a caption reads in: that of its first strong letter once links, #tags, @mentions, emoji,
 * digits and punctuation are set aside. Plain `dir="auto"` looks at the very first letter, which for
 * "#food وصفة سهلة" is Latin and would lay an Arabic caption out left to right.
 * Arabic and Hebrew script (so Persian and Urdu too) read right to left.
 *
 * A caption with no letter outside its tags (such as "#اكسبلور #fyp") is judged by the first letter of its
 * first tag, so a caption that is only Arabic hashtags still reads right to left. With no letter at all,
 * left to right.
 */
export function captionDirection(text: string): 'rtl' | 'ltr' {
  let tagDirection: 'rtl' | 'ltr' | undefined;
  for (const [, tag, letter] of text.matchAll(TOKEN)) {
    if (letter !== undefined) return directionOf(letter);
    const tagLetter = tagDirection === undefined && tag !== undefined ? tag.match(LETTER)?.[0] : undefined;
    if (tagLetter !== undefined) tagDirection = directionOf(tagLetter);
  }
  return tagDirection ?? 'ltr';
}
