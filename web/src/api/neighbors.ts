import { queryOptions } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import type { LibraryQuery, PostCard } from '../../../shared/types.ts';
import { ApiError, api } from './client.ts';
import { PAGE_SIZE, queryKeys } from './keys.ts';
import { postsWindowOptions } from './postsQueries.ts';
import type { PostsPage } from './postsQueries.ts';

/**
 * The card of post `id`, which sits at `index` of the list's snapshot, if the window that holds that position
 * has been loaded. A window is a slice of the snapshot, but one that came back short (a post the server no
 * longer has is left out) is shifted, so the card found there is only used when it is the post asked for.
 */
function cachedCard(qc: QueryClient, query: LibraryQuery, index: number, id: number): PostCard | undefined {
  const page = Math.floor(index / PAGE_SIZE);
  const card = qc.getQueryData<PostsPage>(postsWindowOptions(query, page).queryKey)?.items[index - page * PAGE_SIZE];
  return card?.id === id ? card : undefined;
}

/**
 * Post `id`, at `index` of the snapshot of the list `query` describes, resolved to its id once it is known to be in the
 * library: what the popup waits for before it steps to a neighbour, which it then opens at that id (A19). A post the
 * server no longer has is a reason to show, not a post to open. It is known from a loaded list window when there is
 * one, and from the server otherwise (`GET /api/posts/cards`). Once known, it is kept. The key is `['neighbor', id]`.
 */
export const neighborIdOptions = (query: LibraryQuery, index: number, id: number) =>
  queryOptions({
    queryKey: [...queryKeys.neighbor, id],
    queryFn: async ({ client, signal }): Promise<number> => {
      if (cachedCard(client, query, index, id)) return id;
      const { items } = await api.get<{ items: PostCard[] }>(`/api/posts/cards?ids=${id}`, signal);
      if (items.some((card) => card.id === id)) return id;
      throw new ApiError(404, 'NOT_FOUND', 'That post is no longer in the library.');
    },
    staleTime: Infinity,
  });
