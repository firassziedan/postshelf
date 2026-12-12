import { postIdOf } from '../lib/libraryLink.ts';

/**
 * What the post popup says when its address names no saved post. An id (the address every link builds, A19) matches
 * nothing; a shortcode (an old link or bookmark, a pasted Instagram path) is named, as the code that was looked for.
 */
export function PostNotFoundText({ postKey }: { postKey: string }) {
  return (
    <p>
      {postIdOf(postKey) !== null ? (
        'No saved post matches this link.'
      ) : (
        <>
          No saved post has the code <bdi className="font-mono">{postKey}</bdi>.
        </>
      )}{' '}
      The link may be mistyped or out of date.
    </p>
  );
}
