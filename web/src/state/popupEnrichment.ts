import type { PostCard } from '../../../shared/types.ts';

/**
 * Whether opening a post asks Instagram about it: Instagram was never asked, or answered without a thumbnail. A post
 * Instagram said it no longer shows is not asked again just because it was opened (spec §8.4: "a post that has no
 * enrichment yet").
 */
export const needsEnrichment = (post: Pick<PostCard, 'igStatus' | 'thumbVersion'>): boolean =>
  post.igStatus === 'unknown' || (post.igStatus === 'ok' && post.thumbVersion === null);

export type EnrichRunner = {
  /** The popup shows post `postId` now (null while the next one loads); `needed` is `needsEnrichment` of it. */
  show(postId: number | null, needed: boolean): void;
  /** The popup is closing: the ask in flight is given up. */
  close(): void;
};

/**
 * The asks of one post popup, made with `send`. At most one is in flight: showing another post, or closing, aborts
 * it (the server then takes its Instagram request out of the queue). Without that, quick steps would each hold an
 * HTTP connection open for seconds while waiting their turn at Instagram, and soon use up the browser's six per host,
 * stalling every other request of the app.
 *
 * Each post is asked at most once per popup, whatever the answer (a refusal is not retried until the next open),
 * except that an ask given up before its answer does not count: showing that post again asks again. Every outcome,
 * the abort included, is silent: the embed keeps playing.
 */
export function createEnrichRunner(send: (postId: number, signal: AbortSignal) => Promise<unknown>): EnrichRunner {
  const asked = new Set<number>();
  let current: { postId: number; stop: AbortController } | null = null;

  const giveUp = () => {
    if (current === null) return;
    current.stop.abort();
    asked.delete(current.postId);
    current = null;
  };

  return {
    show(postId, needed) {
      if (current !== null && current.postId !== postId) giveUp();
      if (postId === null || !needed || asked.has(postId)) return;
      asked.add(postId);
      const entry = { postId, stop: new AbortController() };
      current = entry;
      void send(postId, entry.stop.signal)
        .catch(() => {})
        .finally(() => {
          if (current === entry) current = null;
        });
    },
    close: giveUp,
  };
}
