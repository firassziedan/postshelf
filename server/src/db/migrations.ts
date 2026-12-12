import type { Database } from 'node:sqlite';

/**
 * Ordered schema migrations; migration N+1 takes the database from user_version N to N+1.
 * Append new migrations at the end — never edit one that has shipped.
 */
export const MIGRATIONS: readonly string[] = [
  // v1: core library schema, FTS indexes over posts.search_text
  `
  CREATE TABLE imports (
    id INTEGER PRIMARY KEY,
    filenames TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('staging','staged','committed','discarded')),
    started_at INTEGER NOT NULL,
    staged_at INTEGER,
    committed_at INTEGER,
    items_in_file INTEGER NOT NULL DEFAULT 0,
    unreadable INTEGER NOT NULL DEFAULT 0,
    duplicates_in_file INTEGER NOT NULL DEFAULT 0,
    added INTEGER,
    marked_removed INTEGER,
    restored INTEGER,
    backup_path TEXT
  );

  CREATE TABLE posts (
    id INTEGER PRIMARY KEY,
    shortcode TEXT NOT NULL UNIQUE,
    shortcode_raw TEXT NOT NULL,
    url TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('reel','post','tv')),
    caption TEXT NOT NULL DEFAULT '',
    owner_username TEXT,
    owner_name TEXT,
    owner_url TEXT,
    brand_partners TEXT NOT NULL DEFAULT '[]',
    fbid TEXT,
    saved_at INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'export' CHECK (source IN ('export','sync')),
    first_import_id INTEGER REFERENCES imports(id),
    removed_at INTEGER,
    raw_export TEXT,
    search_text TEXT NOT NULL DEFAULT '',
    watched_at INTEGER,
    note TEXT NOT NULL DEFAULT '',
    note_updated_at INTEGER
  );
  CREATE INDEX posts_saved_at ON posts(saved_at);
  CREATE INDEX posts_owner ON posts(owner_username);
  CREATE INDEX posts_watched ON posts(watched_at);
  CREATE INDEX posts_removed ON posts(removed_at);

  CREATE TABLE post_hashtags (
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    tag TEXT NOT NULL,
    PRIMARY KEY (post_id, tag)
  );
  CREATE INDEX post_hashtags_tag ON post_hashtags(tag);

  CREATE TABLE labels (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    color TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE post_labels (
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    label_id INTEGER NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
    PRIMARY KEY (post_id, label_id)
  );
  CREATE INDEX post_labels_label ON post_labels(label_id);

  CREATE TABLE folders (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    emoji TEXT,
    position INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE folder_posts (
    folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (folder_id, post_id)
  );
  CREATE INDEX folder_posts_post ON folder_posts(post_id);

  CREATE TABLE import_items (
    import_id INTEGER NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
    shortcode TEXT NOT NULL,
    saved_at INTEGER NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (import_id, shortcode)
  );

  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE VIRTUAL TABLE posts_fts_words USING fts5(
    search_text, content='posts', content_rowid='id', tokenize='unicode61 remove_diacritics 2'
  );
  CREATE VIRTUAL TABLE posts_fts_tri USING fts5(
    search_text, content='posts', content_rowid='id', tokenize='trigram', detail='full'
  );

  CREATE TRIGGER posts_fts_ai AFTER INSERT ON posts BEGIN
    INSERT INTO posts_fts_words(rowid, search_text) VALUES (new.id, new.search_text);
    INSERT INTO posts_fts_tri(rowid, search_text) VALUES (new.id, new.search_text);
  END;
  CREATE TRIGGER posts_fts_ad AFTER DELETE ON posts BEGIN
    INSERT INTO posts_fts_words(posts_fts_words, rowid, search_text) VALUES ('delete', old.id, old.search_text);
    INSERT INTO posts_fts_tri(posts_fts_tri, rowid, search_text) VALUES ('delete', old.id, old.search_text);
  END;
  CREATE TRIGGER posts_fts_au AFTER UPDATE OF search_text ON posts BEGIN
    INSERT INTO posts_fts_words(posts_fts_words, rowid, search_text) VALUES ('delete', old.id, old.search_text);
    INSERT INTO posts_fts_tri(posts_fts_tri, rowid, search_text) VALUES ('delete', old.id, old.search_text);
    INSERT INTO posts_fts_words(rowid, search_text) VALUES (new.id, new.search_text);
    INSERT INTO posts_fts_tri(rowid, search_text) VALUES (new.id, new.search_text);
  END;
  `,
  // v2: Instagram data (ids, media, privacy, thumbnails), download state, the sync cursor, the request log and
  // triage positions. Additive only: no v1 value changes, and every new post column has a default or is NULL.
  `
  ALTER TABLE posts ADD COLUMN ig_pk TEXT;
  ALTER TABLE posts ADD COLUMN media_type INTEGER;              -- 1 image · 2 video · 8 carousel
  ALTER TABLE posts ADD COLUMN product_type TEXT;
  ALTER TABLE posts ADD COLUMN taken_at INTEGER;
  ALTER TABLE posts ADD COLUMN duration_s REAL;
  ALTER TABLE posts ADD COLUMN width INTEGER;
  ALTER TABLE posts ADD COLUMN height INTEGER;
  ALTER TABLE posts ADD COLUMN carousel_count INTEGER;
  ALTER TABLE posts ADD COLUMN owner_is_private INTEGER;        -- 1/0, NULL = unknown
  ALTER TABLE posts ADD COLUMN thumb_path TEXT;                 -- file name inside thumbsDir
  ALTER TABLE posts ADD COLUMN media_json TEXT;                 -- parsed items (P9)
  ALTER TABLE posts ADD COLUMN media_urls_expire_at INTEGER;
  ALTER TABLE posts ADD COLUMN feed_cursor TEXT;                -- max_id of the saved-feed page it was last seen on; '' = first page
  ALTER TABLE posts ADD COLUMN enriched_at INTEGER;
  ALTER TABLE posts ADD COLUMN ig_status TEXT NOT NULL DEFAULT 'unknown' CHECK (ig_status IN ('ok','unavailable','unknown'));
  ALTER TABLE posts ADD COLUMN download_state TEXT NOT NULL DEFAULT 'none' CHECK (download_state IN ('none','queued','downloading','done','failed'));
  ALTER TABLE posts ADD COLUMN download_lane TEXT CHECK (download_lane IN ('interactive','background'));
  ALTER TABLE posts ADD COLUMN download_requested_at INTEGER;
  ALTER TABLE posts ADD COLUMN download_dir TEXT;               -- relative to mediaDir
  ALTER TABLE posts ADD COLUMN download_bytes INTEGER;
  ALTER TABLE posts ADD COLUMN download_error TEXT;
  ALTER TABLE posts ADD COLUMN downloaded_at INTEGER;
  CREATE INDEX posts_download ON posts(download_state, download_requested_at) WHERE download_state <> 'none';
  CREATE TABLE ig_sync (
    id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL DEFAULT 0,
    mode TEXT CHECK (mode IN ('full','incremental')), cursor TEXT,
    pages_done INTEGER NOT NULL DEFAULT 0, items_seen INTEGER NOT NULL DEFAULT 0, added INTEGER NOT NULL DEFAULT 0,
    last_page_at INTEGER, full_pass_completed_at INTEGER, last_run_finished_at INTEGER, error TEXT);
  INSERT INTO ig_sync (id) VALUES (1);
  CREATE TABLE ig_requests (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, lane TEXT NOT NULL CHECK (lane IN ('interactive','background')),
    kind TEXT NOT NULL, status INTEGER NOT NULL, outcome TEXT NOT NULL, ms INTEGER NOT NULL);   -- at, ms: milliseconds
  CREATE INDEX ig_requests_lane_at ON ig_requests(lane, at);
  CREATE TABLE triage_positions (
    query_key TEXT PRIMARY KEY, post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE, updated_at INTEGER NOT NULL);
  `,
  // v3: the password lock's sessions, by the SHA-256 (hex) of their token; all times in epoch ms. The password hash,
  // the lock-after option and the throttle's counter live in settings.
  `
  CREATE TABLE auth_sessions (
    token_hash TEXT PRIMARY KEY NOT NULL,
    created_at INTEGER NOT NULL,
    last_active_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL);
  `,
  // v4: passkeys, a second way to open the lock (shared/passkey.ts), by their credential ID (base64url): the key as
  // SubjectPublicKeyInfo (DER), its COSE algorithm, the signature counter last seen and the transports the browser
  // named (JSON); times in epoch ms. Turning the lock off deletes them all.
  `
  CREATE TABLE auth_passkeys (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    public_key BLOB NOT NULL,
    algorithm INTEGER NOT NULL,
    sign_count INTEGER NOT NULL,
    transports TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER);
  `,
  // v5: a covering index for the list's id snapshot (GET /api/posts/ids, on every list or filter change). A post's row
  // is fat (raw_export, media_json), so reading one per post for a filter or a grouping value outside posts_saved_at
  // cost ~100 ms on 72,000 posts; with every column those queries read in the index they never touch the table. The id
  // is in it so that ORDER BY saved_at, id needs no sort. posts_saved_at stays: other queries still choose it.
  `
  CREATE INDEX posts_list ON posts(
    saved_at, id, watched_at, removed_at, kind, owner_is_private, owner_username, taken_at, download_state);
  `,
  // v6: the Trash. trashed_at (epoch seconds) is when the user put the post in the Trash; NULL is not trashed. A
  // trashed post leaves every view but Trash and every count, and Restore clears it. The row itself stays, so a later
  // import or sync, which find it by its shortcode, never brings it back. posts_list gains the column, so every view's
  // id snapshot still reads the index alone; posts_trashed holds only the trashed few, for the Trash view and for the
  // counts, which subtract them (see counts.ts).
  `
  ALTER TABLE posts ADD COLUMN trashed_at INTEGER;
  DROP INDEX posts_list;
  CREATE INDEX posts_list ON posts(
    saved_at, id, watched_at, removed_at, kind, owner_is_private, owner_username, taken_at, download_state, trashed_at);
  CREATE INDEX posts_trashed ON posts(trashed_at) WHERE trashed_at IS NOT NULL;
  `,
];

function getUserVersion(db: Database): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
}

/** Whether {@link migrate} would change this database: it is behind `migrations`. A newer one is not pending. */
export function hasPendingMigrations(db: Database, migrations: readonly string[] = MIGRATIONS): boolean {
  return getUserVersion(db) < migrations.length;
}

/**
 * Brings the database up to the latest schema version and returns that version.
 * `onBeforeUpgrade` runs once, only when an existing database (user_version > 0)
 * has migrations pending — so callers can take a backup first. Each migration
 * runs in its own transaction together with its user_version bump.
 * `migrations` is the list to apply; only tests pass another, to stop at an older version.
 */
export function migrate(db: Database, onBeforeUpgrade?: () => void, migrations: readonly string[] = MIGRATIONS): number {
  const current = getUserVersion(db);
  if (current > migrations.length)
    throw new Error(
      `Database schema version ${current} is newer than this app supports (${migrations.length}); upgrade the app`,
    );
  if (current === migrations.length) return current;

  if (current > 0) onBeforeUpgrade?.();

  for (let version = current + 1; version <= migrations.length; version++) {
    db.exec('BEGIN');
    try {
      db.exec(migrations[version - 1]);
      db.exec(`PRAGMA user_version = ${version}`);
      db.exec('COMMIT');
    } catch (err) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw err;
    }
  }
  return migrations.length;
}
