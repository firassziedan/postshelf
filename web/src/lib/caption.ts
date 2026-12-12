/**
 * A caption as it is shown: without the blank lines and spaces some captions start or end with (they would
 * take the only line a list row or a tile has), with the line breaks inside it kept.
 */
export const captionText = (text: string): string => text.trim();
