import type { Database } from 'node:sqlite';
import type { ImportPreview, ImportResult, ImportSummary } from '../../../shared/types.ts';
import { backupDatabase, pruneBackups } from '../db/backup.ts';
import { withTransaction } from '../db/transaction.ts';
import { ConflictError, NotFoundError } from '../library/errors.ts';
import { nowSeconds } from '../library/util.ts';
import { buildSearchText } from '../text/normalize.ts';
import { ExportFormatError, readSavedPosts } from './parseExport.ts';
import type { ParsedPost } from './parseExport.ts';

const BATCH_SIZE = 2000;
/** A staged preview nobody committed or discarded for this long is dropped at the next server start. */
const STAGED_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
/**
 * An import still being read after this long was left by a process that died. A younger one may be an import
 * from the terminal reading its file right now (a large export takes about a minute), so it is left alone.
 */
const STAGING_MAX_AGE_SECONDS = 15 * 60;
/** Share of the library (saved no later than the newest export item) the export must contain before absent posts are flagged. */
const MIN_OVERLAP = 0.5;

// SQL shared by the preview and the commit so both act on exactly the same sets of posts.
const IN_IMPORT = 'EXISTS (SELECT 1 FROM import_items i WHERE i.import_id = ? AND i.shortcode = posts.shortcode)';
const REMOVAL_BASE = 'removed_at IS NULL AND saved_at <= ?';
// Posts a sync added whose saved date differs from the one in the file. A sync dates a post with the moment it
// ran (Instagram's feed gives no save time); the export says when it was really saved. A post that came from an
// export keeps the date it came with: a later export never overwrites it.
const FILE_DATE = 'SELECT i.saved_at FROM import_items i WHERE i.import_id = ? AND i.shortcode = posts.shortcode';
const DATE_DIFFERS = `source = 'sync' AND saved_at <> (${FILE_DATE})`;

interface ImportRow {
  id: number;
  filenames: string;
  status: ImportSummary['status'];
  started_at: number;
  staged_at: number | null;
  committed_at: number | null;
  items_in_file: number;
  unreadable: number;
  duplicates_in_file: number;
  added: number | null;
  marked_removed: number | null;
  restored: number | null;
}

const scalar = (db: Database, sql: string, ...params: (string | number)[]): number =>
  Number((db.prepare(sql).get(...params) as { n: number }).n);

function getImport(db: Database, importId: number): ImportRow {
  const row = db.prepare('SELECT * FROM imports WHERE id = ?').get(importId) as ImportRow | undefined;
  if (!row) throw new NotFoundError(`Import ${importId} not found`);
  return row;
}

function getStagedImport(db: Database, importId: number): ImportRow {
  const row = getImport(db, importId);
  if (row.status !== 'staged') throw new ConflictError(`Import ${importId} is ${row.status}, not staged`);
  return row;
}

/** Inserts a post with its hashtags and search text (user data columns keep their defaults) and returns its id. */
export function insertParsedPost(
  db: Database,
  post: ParsedPost,
  opts: { importId: number | null; source: 'export' | 'sync' },
): number {
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO posts (shortcode, shortcode_raw, url, kind, caption, owner_username, owner_name, owner_url,
                          brand_partners, fbid, saved_at, source, first_import_id, raw_export, search_text)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      post.shortcode,
      post.shortcodeRaw,
      post.url,
      post.kind,
      post.caption,
      post.ownerUsername,
      post.ownerName,
      post.ownerUrl,
      JSON.stringify(post.brandPartners),
      post.fbid,
      post.savedAt,
      opts.source,
      opts.importId,
      JSON.stringify(post.raw) ?? null,
      buildSearchText({
        caption: post.caption,
        ownerUsername: post.ownerUsername,
        ownerName: post.ownerName,
        hashtags: post.hashtags,
        note: '',
      }),
    );
  const id = Number(lastInsertRowid);
  const addTag = db.prepare('INSERT OR IGNORE INTO post_hashtags (post_id, tag) VALUES (?, ?)');
  for (const tag of post.hashtags) addTag.run(id, tag);
  return id;
}

/**
 * Reads the export files into the staging table and returns the new import's id.
 * Any failure (including a file that turns out truncated after good items) discards the whole import.
 */
export async function stageImport(db: Database, files: { path: string; name: string }[]): Promise<number> {
  const importId = Number(
    db
      .prepare("INSERT INTO imports (filenames, status, started_at) VALUES (?, 'staging', ?)")
      .run(JSON.stringify(files.map((f) => f.name)), nowSeconds()).lastInsertRowid,
  );
  try {
    const insert = db.prepare(
      'INSERT OR IGNORE INTO import_items (import_id, shortcode, saved_at, payload) VALUES (?, ?, ?, ?)',
    );
    let items = 0;
    let unreadable = 0;
    let readable = 0;
    let stored = 0;
    let batch: [string, number, string][] = [];
    // The transaction is opened and closed inside one synchronous call: awaiting while it is open would
    // let other requests on this connection write into it. Reading a file takes a while, so a discard may
    // have landed since the last batch: the status check stops the staging instead of resurrecting items.
    const flush = () => {
      if (batch.length === 0) return;
      stored += withTransaction(db, () => {
        const row = db.prepare('SELECT status FROM imports WHERE id = ?').get(importId) as
          | { status: string }
          | undefined;
        if (row?.status !== 'staging')
          throw new ConflictError(`Import ${importId} was discarded while it was being read`);
        let inserted = 0;
        for (const [shortcode, savedAt, payload] of batch)
          inserted += Number(insert.run(importId, shortcode, savedAt, payload).changes);
        return inserted;
      });
      batch = [];
    };

    for (const { path } of files)
      for await (const item of readSavedPosts(path)) {
        items++;
        if (!item.ok) {
          unreadable++;
          continue;
        }
        readable++;
        batch.push([item.post.shortcode, item.post.savedAt, JSON.stringify(item.post)]);
        if (batch.length >= BATCH_SIZE) flush();
      }
    flush();
    if (readable === 0) throw new ExportFormatError('No importable saved posts found');

    withTransaction(db, () => {
      const staged = db
        .prepare(
          `UPDATE imports SET status = 'staged', staged_at = ?, items_in_file = ?, unreadable = ?, duplicates_in_file = ?
           WHERE id = ? AND status = 'staging'`,
        )
        .run(nowSeconds(), items, unreadable, readable - stored, importId);
      if (Number(staged.changes) !== 1)
        throw new ConflictError(`Import ${importId} was discarded while it was being read`);
      // One person, one decision at a time: an older preview still waiting (its page reloaded or closed) is
      // replaced by this one rather than keeping a whole export's worth of staged rows for a week.
      db.prepare(
        "DELETE FROM import_items WHERE import_id IN (SELECT id FROM imports WHERE status = 'staged' AND id <> ?)",
      ).run(importId);
      db.prepare("UPDATE imports SET status = 'discarded' WHERE status = 'staged' AND id <> ?").run(importId);
    });
    return importId;
  } catch (err) {
    // A discarded import stays on record as discarded (without items); anything else is removed entirely.
    db.prepare('DELETE FROM import_items WHERE import_id = ?').run(importId);
    db.prepare("DELETE FROM imports WHERE id = ? AND status = 'staging'").run(importId);
    throw err;
  }
}

function computePreview(db: Database, row: ImportRow): ImportPreview {
  const id = row.id;
  const staged = scalar(db, 'SELECT count(*) AS n FROM import_items WHERE import_id = ?', id);
  const { newest } = db.prepare('SELECT max(saved_at) AS newest FROM import_items WHERE import_id = ?').get(id) as {
    newest: number | null;
  };
  const newCount = scalar(
    db,
    `SELECT count(*) AS n FROM import_items i
     WHERE i.import_id = ? AND NOT EXISTS (SELECT 1 FROM posts p WHERE p.shortcode = i.shortcode)`,
    id,
  );
  const toRestore = scalar(db, `SELECT count(*) AS n FROM posts WHERE removed_at IS NOT NULL AND ${IN_IMPORT}`, id);
  const savedDatesToFix = scalar(db, `SELECT count(*) AS n FROM posts WHERE ${IN_IMPORT} AND ${DATE_DIFFERS}`, id, id);

  // Posts that could have been in this export: still saved, and saved no later than its newest item.
  let base = 0;
  let overlap = 0;
  if (newest !== null) {
    base = scalar(db, `SELECT count(*) AS n FROM posts WHERE ${REMOVAL_BASE}`, newest);
    overlap = scalar(db, `SELECT count(*) AS n FROM posts WHERE ${REMOVAL_BASE} AND ${IN_IMPORT}`, newest, id);
  }
  const overlapRatio = base === 0 ? null : overlap / base;
  const removalSkippedReason =
    overlapRatio === null ? 'first_import' : overlapRatio < MIN_OVERLAP ? 'low_overlap' : null;

  return {
    importId: id,
    filenames: JSON.parse(row.filenames) as string[],
    itemsInFile: row.items_in_file,
    unreadable: row.unreadable,
    duplicatesInFile: row.duplicates_in_file,
    newCount,
    alreadyPresent: staged - newCount,
    toMarkRemoved: removalSkippedReason === null ? base - overlap : 0,
    toRestore,
    savedDatesToFix,
    newestSavedAt: newest,
    overlapRatio,
    removalSkippedReason,
  };
}

export function getPreview(db: Database, importId: number): ImportPreview {
  return computePreview(db, getStagedImport(db, importId));
}

const changesLibrary = (p: ImportPreview): boolean =>
  p.newCount > 0 || p.toMarkRemoved > 0 || p.toRestore > 0 || p.savedDatesToFix > 0;

/**
 * Backs up the database, then adds the new posts, flags the posts that disappeared and restores the ones
 * that came back, and gives the posts a sync added the saved date the file has for them — atomically. Only
 * `removed_at` of existing posts, and `saved_at` of synced ones, is ever written. A commit that would
 * change nothing takes no backup (`backupPath` null): it would only push an older, useful one out of the
 * rotation, which is pruned once the commit has succeeded. Pruning is housekeeping after the fact: if it
 * fails (a locked file, a read-only folder) the commit stands, and `onPruneError` hears about it (it is
 * reported on stderr when nobody else listens).
 */
export function commitImport(
  db: Database,
  importId: number,
  opts: { backupsDir: string; now?: number; onPruneError?: (err: unknown) => void },
): ImportResult {
  const row = getStagedImport(db, importId);
  const now = opts.now ?? nowSeconds();
  const backupPath = changesLibrary(computePreview(db, row)) ? backupDatabase(db, opts.backupsDir, 'import') : null;

  const result = withTransaction(db, () => {
    const preview = computePreview(db, row);
    // Another process changed the library since the check above: this commit would now change it unbacked.
    if (backupPath === null && changesLibrary(preview))
      throw new ConflictError('The library changed while this import was being committed. Try again.');

    const markedRemoved =
      preview.toMarkRemoved === 0
        ? 0
        : Number(
            db
              .prepare(`UPDATE posts SET removed_at = ? WHERE ${REMOVAL_BASE} AND NOT ${IN_IMPORT}`)
              .run(now, preview.newestSavedAt as number, importId).changes,
          );
    const restored = Number(
      db.prepare(`UPDATE posts SET removed_at = NULL WHERE removed_at IS NOT NULL AND ${IN_IMPORT}`).run(importId)
        .changes,
    );
    // After the removal check above, which reads saved_at: it must agree with the preview that was shown.
    const savedDatesFixed =
      preview.savedDatesToFix === 0
        ? 0
        : Number(
            db
              .prepare(`UPDATE posts SET saved_at = (${FILE_DATE}) WHERE ${IN_IMPORT} AND ${DATE_DIFFERS}`)
              .run(importId, importId, importId).changes,
          );

    const newCodes = db
      .prepare(
        `SELECT shortcode FROM import_items i
         WHERE i.import_id = ? AND NOT EXISTS (SELECT 1 FROM posts p WHERE p.shortcode = i.shortcode)`,
      )
      .all(importId)
      .map((r) => r.shortcode as string);
    const payloadOf = db.prepare('SELECT payload FROM import_items WHERE import_id = ? AND shortcode = ?');
    for (const code of newCodes) {
      const { payload } = payloadOf.get(importId, code) as { payload: string };
      insertParsedPost(db, JSON.parse(payload) as ParsedPost, { importId, source: 'export' });
    }

    db.prepare('DELETE FROM import_items WHERE import_id = ?').run(importId);
    const committed = db
      .prepare(
        `UPDATE imports SET status = 'committed', committed_at = ?, added = ?, marked_removed = ?, restored = ?,
                            backup_path = ?
         WHERE id = ? AND status = 'staged'`,
      )
      .run(now, newCodes.length, markedRemoved, restored, backupPath, importId);
    // Not staged any more (discarded since the check above): the throw rolls the whole commit back.
    if (Number(committed.changes) !== 1) throw new ConflictError(`Import ${importId} is no longer staged`);

    return { ...preview, added: newCodes.length, markedRemoved, restored, savedDatesFixed, backupPath, committedAt: now };
  });
  if (backupPath !== null) {
    try {
      pruneBackups(opts.backupsDir);
    } catch (err) {
      (opts.onPruneError ?? ((e) => console.error('Could not delete old backups:', e)))(err);
    }
  }
  return result;
}

/** Drops a staged (or abandoned) import and its staged items; committed imports cannot be discarded. */
export function discardImport(db: Database, importId: number): void {
  const row = getImport(db, importId);
  if (row.status === 'committed') throw new ConflictError(`Import ${importId} is already committed`);
  if (row.status === 'discarded') return;
  withTransaction(db, () => {
    db.prepare('DELETE FROM import_items WHERE import_id = ?').run(importId);
    const discarded = db
      .prepare("UPDATE imports SET status = 'discarded' WHERE id = ? AND status IN ('staging', 'staged')")
      .run(importId);
    if (Number(discarded.changes) !== 1) throw new ConflictError(`Import ${importId} can no longer be discarded`);
  });
}

/**
 * Discards imports that were left behind: `staging` ones started over 15 minutes ago (the process reading the
 * file died) and `staged` ones older than a week. Their staged items are deleted, the rows stay on record as
 * discarded. Meant for server start, when no upload of this server can be in progress (an import from the
 * terminal can be, which is why a young `staging` row is spared). Returns how many imports were discarded.
 */
export function sweepAbandonedImports(db: Database, now: number = nowSeconds()): number {
  const abandoned = "((status = 'staging' AND started_at < ?) OR (status = 'staged' AND staged_at < ?))";
  const cutoffs = [now - STAGING_MAX_AGE_SECONDS, now - STAGED_MAX_AGE_SECONDS];
  return withTransaction(db, () => {
    db.prepare(`DELETE FROM import_items WHERE import_id IN (SELECT id FROM imports WHERE ${abandoned})`).run(...cutoffs);
    return Number(db.prepare(`UPDATE imports SET status = 'discarded' WHERE ${abandoned}`).run(...cutoffs).changes);
  });
}

/** Import history, newest first. */
export function listImports(db: Database): ImportSummary[] {
  const rows = db.prepare('SELECT * FROM imports ORDER BY id DESC').all() as unknown as ImportRow[];
  return rows.map((row) => ({
    id: row.id,
    filenames: JSON.parse(row.filenames) as string[],
    status: row.status,
    startedAt: row.started_at,
    stagedAt: row.staged_at,
    committedAt: row.committed_at,
    added: row.added,
    markedRemoved: row.marked_removed,
    restored: row.restored,
  }));
}
