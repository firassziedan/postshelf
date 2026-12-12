export type PostKind = 'reel' | 'post' | 'tv';

export type ImportPreview = {
  importId: number;
  filenames: string[];
  itemsInFile: number;
  unreadable: number;
  duplicatesInFile: number;
  newCount: number;
  alreadyPresent: number;
  toMarkRemoved: number;
  toRestore: number;
  /** Posts a sync added whose saved date will be set to the one in the file (a sync dates a post with when it ran). */
  savedDatesToFix: number;
  newestSavedAt: number | null;
  overlapRatio: number | null;
  removalSkippedReason: null | 'first_import' | 'low_overlap';
};

export type ImportResult = ImportPreview & {
  added: number;
  markedRemoved: number;
  restored: number;
  savedDatesFixed: number;
  /** The backup taken just before the commit; null when the commit changed nothing and took none. */
  backupPath: string | null;
  committedAt: number;
};

export type ImportSummary = {
  id: number;
  filenames: string[];
  status: 'staging' | 'staged' | 'committed' | 'discarded';
  /** When the upload began being read (unix seconds); an import stuck in `staging` has no other date. */
  startedAt: number;
  stagedAt: number | null;
  committedAt: number | null;
  added: number | null;
  markedRemoved: number | null;
  restored: number | null;
};

/** `trash` lists the posts the user put in the Trash; every other view leaves them out. */
export type LibraryView = 'unwatched' | 'watched' | 'all' | 'removed' | 'downloaded' | 'trash';
export type LibrarySort = 'saved_desc' | 'saved_asc' | 'owner_asc';
/** What the library is grouped by (`none` is not grouped): see `GET /api/posts/ids` and library/grouping.ts. */
export type LibraryGroup =
  | 'none'
  | 'saved_day'
  | 'saved_week'
  | 'saved_month'
  | 'saved_year'
  | 'posted_month'
  | 'posted_year'
  | 'account'
  | 'type'
  | 'watched'
  | 'status';

/**
 * The library's filter/sort state, kept in the URL (see query.ts). `savedFrom`/`savedTo`: unix seconds, inclusive.
 * `isPrivate`: only posts whose account is private (true) or public (false); null is no filter, and a post whose
 * privacy isn't known yet matches neither side. `owner`: only the posts of this account (its username, as stored), the
 * list a profile shows; null is every account.
 */
export type LibraryQuery = {
  view: LibraryView;
  q: string;
  kinds: PostKind[];
  labelIds: number[];
  folderId: number | null;
  savedFrom: number | null;
  savedTo: number | null;
  isPrivate: boolean | null;
  owner: string | null;
  sort: LibrarySort;
  group: LibraryGroup;
};

export const DEFAULT_QUERY: LibraryQuery = {
  view: 'unwatched',
  q: '',
  kinds: [],
  labelIds: [],
  folderId: null,
  savedFrom: null,
  savedTo: null,
  isPrivate: null,
  owner: null,
  sort: 'saved_desc',
  group: 'none',
};

/**
 * One group of a grouped list: `start` is the index of its first id in the list, `count` how many follow from there.
 * `key` is stable for the group (a local date `2026-10-27`, a week's Monday, `2026-10`, `2026`, a lower-cased account,
 * a kind, `watched`/`unwatched`, `removed`/`downloaded`/`not_downloaded`); `''` is the group of posts with no value
 * (Not synced yet, Unknown account).
 */
export type PostGroup = { key: string; label: string; count: number; start: number };

/** `GET /api/posts/ids`: every id a query matches, in its order, and its groups when it is grouped. */
export type PostIds = { ids: number[]; groups?: PostGroup[] };

/** Where a post's download stands; `none` until the user asks for it. */
export type DownloadState = 'none' | 'queued' | 'downloading' | 'done' | 'failed';
/** What Instagram last said about a post: `unavailable` is deleted, hidden or no longer visible to this account. */
export type IgStatus = 'ok' | 'unavailable' | 'unknown';

export type PostCard = {
  id: number;
  shortcode: string;
  url: string;
  kind: PostKind;
  ownerUsername: string | null;
  captionPreview: string;
  savedAt: number;
  watched: boolean;
  removed: boolean;
  hasNote: boolean;
  labelIds: number[];
  folderIds: number[];
  /** Changes whenever the thumbnail does, for the image URL's cache key; null while the post has no thumbnail. */
  thumbVersion: number | null;
  downloadState: DownloadState;
  igStatus: IgStatus;
  /** Whether the owner's account is private; null until Instagram has been asked. */
  isPrivate: boolean | null;
  /** Instagram's media type: 1 image, 2 video, 8 carousel; null until Instagram has been asked. */
  mediaType: 1 | 2 | 8 | null;
};

export const LABEL_COLORS = [
  '#ef4444',
  '#f97316',
  '#f59e0b',
  '#22c55e',
  '#14b8a6',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
] as const;

export type PostDetail = PostCard & {
  caption: string;
  ownerName: string | null;
  ownerUrl: string | null;
  hashtags: string[];
  note: string;
  watchedAt: number | null;
  removedAt: number | null;
  /** When it was posted on Instagram (unix seconds). */
  takenAt: number | null;
  durationS: number | null;
  carouselCount: number | null;
  downloadError: string | null;
  downloadBytes: number | null;
  downloadedAt: number | null;
  /** How many posts of this post's account are saved, this one included; 0 when the account is not known. */
  ownerPostCount: number;
};

/** An account has a profile (a sidebar row, a View profile button) once this many of its posts are saved. */
export const PROFILE_MIN_POSTS = 3;

/**
 * An account with at least {@link PROFILE_MIN_POSTS} saved posts. `name`: its display name as the export or Instagram
 * gave it, or null when none is known.
 */
export type ProfileSummary = { username: string; name: string | null; count: number };

/** `GET /api/profiles`: the profiles, most saved first, and how many there are in all (`limit` may cut the list). */
export type ProfileList = { total: number; profiles: ProfileSummary[] };

/** `GET /api/profiles/:username`: one account's saved posts in numbers. */
export type ProfileDetail = ProfileSummary & { watched: number };

export type Label = { id: number; name: string; color: string };

export type Folder = { id: number; name: string; emoji: string | null; position: number };

export type SidebarCounts = {
  total: number;
  unwatched: number;
  watched: number;
  removed: number;
  /** Posts whose download is done, and the bytes those downloads take on disk. */
  downloaded: number;
  downloadedBytes: number;
  /** Posts in the Trash. No other count includes them. */
  trashed: number;
  /** Posts per label / folder id; every existing label and folder has an entry, 0 included. */
  labels: Record<number, number>;
  folders: Record<number, number>;
};

/**
 * Where triage of a list goes on from (`GET /api/triage/position`): the post, its place in the list as it was then (from
 * 0), and when it was saved there (unix seconds).
 */
export type TriageResume = { postId: number; index: number; updatedAt: number };

/** Which posts a bulk action applies to: an explicit list, or a whole library query minus unticked ids. */
export type BulkSelector = { ids: number[] } | { query: LibraryQuery; excludeIds: number[] };

export type BulkAction =
  | { type: 'watched'; value: boolean }
  /** true puts the posts in the Trash, false restores them. */
  | { type: 'trash'; value: boolean }
  | { type: 'addLabel' | 'removeLabel'; labelId: number }
  | { type: 'addToFolder' | 'removeFromFolder'; folderId: number };
