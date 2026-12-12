import type { PostCard, PostDetail } from '../../../shared/types.ts';

// The posts the web tests are made of. Types only are imported, so a test that needs a card or a detail does not load
// the hooks, React Query or react-dom/server with it (testHarness.ts re-exports these for the tests that do).

/** Resolves after a short wait, for the requests and renders a test has set going to settle. */
export const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

/** A saved post as the list shows it; later ids were saved earlier, so the default order is by id. */
export const card = (id: number, over: Partial<PostCard> = {}): PostCard => ({
  id,
  shortcode: `sc${id}`,
  url: `https://www.instagram.com/p/sc${id}/`,
  kind: 'post',
  ownerUsername: 'owner',
  captionPreview: `caption ${id}`,
  savedAt: 1_700_000_000 - id,
  watched: false,
  removed: false,
  hasNote: false,
  labelIds: [],
  folderIds: [],
  thumbVersion: null,
  downloadState: 'none',
  igStatus: 'unknown',
  isPrivate: null,
  mediaType: null,
  ...over,
});

/** The open post behind a card: its whole caption, and nothing else filled in. */
export const detailOf = (c: PostCard, over: Partial<PostDetail> = {}): PostDetail => ({
  ...c,
  caption: c.captionPreview,
  ownerPostCount: 0,
  ownerName: null,
  ownerUrl: null,
  hashtags: [],
  note: '',
  watchedAt: null,
  removedAt: null,
  takenAt: null,
  durationS: null,
  carouselCount: null,
  downloadError: null,
  downloadBytes: null,
  downloadedAt: null,
  ...over,
});
