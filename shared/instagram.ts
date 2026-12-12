import type { PostCard } from './types.ts';

/** Which of the two request queues a call to Instagram goes through: the user is waiting, or it is background work. */
export type Lane = 'interactive' | 'background';

/**
 * What the PostShelf Bridge extension relays for one request it made in Chrome. `status: 0` means the fetch itself failed
 * (offline, no Instagram tab, blocked), and then the other fields are empty. `finalUrl` is where the request ended up
 * after redirects, which is how a login or challenge page is told apart from an API answer.
 */
export type BridgeResponse = {
  status: number;
  finalUrl: string;
  redirected: boolean;
  contentType: string;
  body: string;
};

/** What a request to Instagram was for, as the activity log records it: a saved-feed page, one post, or a probe. */
export type IgRequestKind = 'saved_feed' | 'media_info' | 'probe';

/**
 * Why Instagram requests are stopped, and since when (epoch ms). `user` is the Pause switch, `hard_stop` is Instagram
 * asking to check the account (or the bridge seeing the wrong account), and `rate_limit` is three 429s in a row.
 * `reason` is the sentence the banner shows. Only the user's Resume clears it.
 */
export type PauseState = { kind: 'user' | 'hard_stop' | 'rate_limit'; reason: string; at: number };

/**
 * The pacer as the app shows it. All times are epoch ms. `backoffUntil` is set while a 429 holds every lane. A lane's
 * `resetAt` is set only while its budget is used up: the moment it gets a request back. `queued` counts the jobs
 * waiting, not the one in flight.
 */
export type PacerStatus = {
  pause: PauseState | null;
  backoffUntil: number | null;
  inFlight: boolean;
  interactive: { open: boolean; usedToday: number; perDay: number; resetAt: number | null; queued: number };
  background: {
    usedHour: number;
    perHour: number;
    usedToday: number;
    perDay: number;
    resetAt: number | null;
    queued: number;
  };
};

/**
 * One row of the activity log: when a request was sent (epoch ms), through which lane, what for, the HTTP status
 * (0 when there was no answer) and how long it took. Never a path, a header, a cookie or a body.
 */
export type IgRequestEntry = {
  at: number;
  lane: Lane;
  kind: IgRequestKind;
  status: number;
  outcome: 'ok' | 'unavailable' | 'rate_limited' | 'hard_stop' | 'transient' | 'timeout';
  ms: number;
};

/**
 * The PostShelf Bridge extension as the dashboard sees it. `paired`: an extension has paired with the current code.
 * `connected`: it is connected now and has said hello. `tabReady`, `extensionVersion`, `igUserId` (the Instagram
 * account Chrome is logged into, as last reported) and `userAgent` describe that connection and are empty without
 * one. `boundAccount` is the account this library is linked to, set by the first answer that reported one.
 */
export type BridgeState = {
  paired: boolean;
  connected: boolean;
  tabReady: boolean;
  extensionVersion: string | null;
  igUserId: string | null;
  boundAccount: string | null;
  userAgent: string | null;
};

/** Everything the dashboard shows about Instagram: the bridge and the pacer. */
export type InstagramStatus = { bridge: BridgeState; pacer: PacerStatus };

/** Where the saved-posts sync stands (filled in by Task 25). Times are epoch ms. */
export type SyncStatus = {
  enabled: boolean;
  state: 'idle' | 'running' | 'waiting';
  waitingFor: null | 'bridge' | 'paused' | 'budget';
  mode: 'full' | 'incremental' | null;
  pagesDone: number;
  itemsSeen: number;
  added: number;
  lastPageAt: number | null;
  fullPassCompletedAt: number | null;
  lastRunFinishedAt: number | null;
  error: string | null;
};

/**
 * Where the download queue stands. `freeBytes` is the free space of the media folder's disk (null when it can't be
 * read). `blocked` says why queued posts wait: the free-space guard, or, for posts that need fresh links from
 * Instagram, a pause, PostShelf Bridge being away, or the background lane's budget (`budget`: bulk posts only, a single
 * Download refreshes in the interactive lane). `retryAt` (epoch ms) is when the budget frees up, and null otherwise.
 */
export type DownloadsStatus = {
  queued: number;
  downloading: number;
  done: number;
  failed: number;
  doneBytes: number;
  freeBytes: number | null;
  minFreeBytes: number;
  blocked: null | 'disk_low' | 'paused' | 'not_connected' | 'budget';
  retryAt: number | null;
  current: { postId: number; shortcode: string; bytes: number; totalBytes: number | null }[];
};

/** One slide of a post as the app's player shows it. `src` and a video's `poster` are the app's own URLs. */
export type PlaybackItem = { type: 'image' | 'video'; src: string; poster: string | null; width: number; height: number };

/** Why the player shows Instagram's embed instead: Instagram was not asked for fresh links now, or asking failed. */
export type EmbedReason = 'not_connected' | 'paused' | 'budget' | 'idle' | 'rate_limited' | 'error';

/**
 * How to play one post (`GET /api/posts/:id/playback`).
 * - `file` and `stream`: in the app's own player, from the download on disk (Task 27) or streamed from Instagram's
 *   CDN through the server, one entry per slide in carousel order.
 * - `embed`: in Instagram's embed, which plays public posts only. `message` details `paused` (the pause's reason) and
 *   `error` (what went wrong), and is empty otherwise. `retryAt` (epoch ms) is when asking again is worth it, or null.
 * - `unavailable`: Instagram no longer shows the post.
 */
export type Playback =
  | { source: 'file' | 'stream'; items: PlaybackItem[] }
  | { source: 'embed'; reason: EmbedReason; message: string; retryAt: number | null }
  | { source: 'unavailable'; message: string };

/** The fields of one post's card that changed, for the web app to patch into its cache without a refetch. */
export type CardPatch = { id: number } & Partial<
  Pick<PostCard, 'thumbVersion' | 'downloadState' | 'igStatus' | 'isPrivate' | 'mediaType'>
>;

/** One live update on `GET /api/events`: the SSE event name is `type`, and its data is `data` as JSON. */
export type ServerEvent =
  | { type: 'instagram'; data: InstagramStatus }
  | { type: 'sync'; data: SyncStatus }
  | { type: 'downloads'; data: DownloadsStatus }
  | { type: 'cards'; data: CardPatch[] };

/** What the CDN answered for the first 64 KiB of one media link: 0 and nulls when it could not be fetched at all. */
export type CdnCheck = { status: number; contentType: string | null; corp: string | null; bytes: number };

/** The least, middle and greatest of some values; null when there were none. */
export type Spread = { min: number; median: number; max: number } | null;

/**
 * What a probe found out about Instagram's answers (Settings' Test connection, and the live spike of Task 23). It
 * holds structure only: key names, counts, statuses, times and media types, never a caption, a link or a user name.
 * - `at` (epoch ms) is when it started, and `requests` how many requests it sent to Instagram.
 * - `igUserIdReadable`: Chrome reported which account it is logged into.
 * - Each of `pages` is one saved-feed page in order. `savedTimeCandidates` are the numeric fields of the feed items
 *   whose names look like a time (`/sav|bookmark|_at$|time/i`), with the first item's value.
 * - `mediaInfo` is one entry per shortcode asked about.
 * - `expiryHours`: how long the `oe=` links of the answers had left, for images and for videos.
 * - `cdn`: one image and one video link fetched without and with a Referer.
 * - `stopped`: why the probe ended early (Instagram stopped the requests, say), in the app's words; null when it ran
 *   to its end.
 */
export type ProbeReport = {
  at: number;
  requests: number;
  igUserIdReadable: boolean;
  pages: {
    status: number;
    ms: number;
    itemCount: number;
    moreAvailable: boolean | null;
    hasNextMaxId: boolean;
    pageKeys: string[];
    itemKeys: string[];
    mediaKeys: string[];
    savedTimeCandidates: { key: string; value: number }[];
    mediaTypes: Record<string, number>;
    oldestTakenAt: number | null;
  }[];
  mediaInfo: { shortcode: string; outcome: IgRequestEntry['outcome']; status: number; isPrivate: boolean | null }[];
  expiryHours: { image: Spread; video: Spread };
  cdn: { kind: 'image' | 'video'; plain: CdnCheck; withReferer: CdnCheck }[];
  stopped: string | null;
};
