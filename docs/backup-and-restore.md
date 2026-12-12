# Backup and restore

Your library is one SQLite file, plus thumbnails and downloads. This page shows how to keep a copy somewhere safe and
how to put it back.

There are two kinds of copy:

- **Automatic copies of the database.** Before every import that changes something, and before every database
  upgrade, PostShelf copies `library.db` into `data/backups/`. After each import that takes a copy, all but the newest 10
  are deleted. They protect you from a bad
  import, not from a lost disk, because they sit next to the library.
- **Full backups with `npm run backup`.** A complete, restorable copy of the database, your downloads and the
  thumbnails, in a folder you choose. Run it by hand or on a schedule.

## What to back up

| Path | Why |
| --- | --- |
| `data/library.db` | Everything you made: watched state, notes, labels, folders, settings. The one file you cannot lose. |
| `media/` | Your downloads. Instagram removes posts, so these may not come back. |
| `data/thumbs/` | Thumbnails. They can be fetched again only while Instagram still shows the post. |

If you set `IGD_DATA_DIR` or `IGD_MEDIA_DIR`, those folders are the ones that count.

## Full backup

```bash
npm run backup
```

By default this writes to `~/Documents/PostShelf Backups/<YYYY-MM-DD>/`. The folder holds:

- `library.db`: a consistent snapshot of the database, checked with SQLite's `integrity_check`;
- `media/`: a copy of your downloads;
- `thumbs.tar`: the thumbnails, as one archive (one big file syncs to cloud storage far more reliably than tens of
  thousands of small ones);
- `RESTORE.txt`: a short summary of what is in the backup and how to restore it.

It is safe while the server runs. A second backup on the same day goes to `<date>-2`, and so on, so nothing is
overwritten. A run that fails removes what it wrote; one cut short (killed, or the computer slept) can leave a hidden
`.partial-…` folder, which the next run that day clears.

Options:

- `--to <folder>` (or the `IGD_BACKUP_DIR` environment variable) writes somewhere else, such as an external disk.
- `--keep <n>` then deletes all but the newest `n` backups in that folder. It only ever deletes folders this command
  made, named by date.

```bash
npm run backup -- --to /Volumes/BackupDisk/postshelf --keep 7
```

Each backup is about the size of the library plus your downloads plus the thumbnails, so watch your free space. If your
Documents folder syncs to a cloud drive (iCloud Drive, OneDrive), that is where the backup goes by default.

**Keep the live library out of cloud-synced folders.** Syncing a SQLite database while the server writes to it can
corrupt it. Backups are fine there; `data/` is not.

`npm run backup` uses the `tar` command for the thumbnails. macOS and Linux have it; Windows 10 and later include
`tar.exe`.

### Copy the database by hand

Stop the server with Ctrl+C (a clean stop writes all recent changes into `library.db`), then copy `data/library.db`.

## Schedule a daily backup

PostShelf does not install a schedule for you. Pick the tool your system has. In each example, replace
`/path/to/postshelf` with your project folder and `/path/to/node` with the output of `which node` (on Windows,
`where node`).

### macOS (launchd)

Save this as `~/Library/LaunchAgents/org.postshelf.backup.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>org.postshelf.backup</string>
  <key>ProgramArguments</key>
  <array>
    <string>/path/to/node</string>
    <string>server/src/cli/backup.ts</string>
    <string>--keep</string><string>7</string>
  </array>
  <key>WorkingDirectory</key><string>/path/to/postshelf</string>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>3</integer><key>Minute</key><integer>0</integer></dict>
  <key>LowPriorityIO</key><true/>
  <key>StandardOutPath</key><string>/tmp/postshelf-backup.log</string>
  <key>StandardErrorPath</key><string>/tmp/postshelf-backup.log</string>
</dict>
</plist>
```

Then load it:

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/org.postshelf.backup.plist
```

It runs at 03:00, or once when the computer next wakes if it was asleep. To stop it:

```bash
launchctl bootout gui/$(id -u)/org.postshelf.backup
```

macOS may block background jobs from reading or writing some folders (Documents among them). If the log shows
"Operation not permitted", add `--to` with a folder outside Documents, or allow `node` in **System Settings → Privacy
& Security**.

### Linux (cron)

Run `crontab -e` and add:

```cron
0 3 * * * cd /path/to/postshelf && /path/to/node server/src/cli/backup.ts --keep 7 >> "$HOME/postshelf-backup.log" 2>&1
```

Cron runs with a minimal environment, which is why the example uses the full path to `node`. Set `IGD_BACKUP_DIR` in
the line, or pass `--to`, if you do not want backups in `~/Documents`.

### Windows (Task Scheduler)

Create a basic task that runs daily, with the action **Start a program**:

- Program: `C:\path\to\node.exe`
- Arguments: `server\src\cli\backup.ts --keep 7`
- Start in: `C:\path\to\postshelf`

This path is the least tested. Run the command once by hand first to check it works on your system.

### Docker

See [Docker → Backups](docker.md#backups).

## Restore a full backup

Restoring puts the whole library back as it was when the backup was taken. Everything done since is lost: watched
marks, notes, labels, folders, and posts added by later imports.

1. Stop the server. If it crashed, start it once and stop it with Ctrl+C, so a clean stop folds recent changes into
   the database.
2. Keep the current library aside, and remove any leftover write-ahead files:

   ```bash
   mv data/library.db data/library.db.old
   rm -f data/library.db-wal data/library.db-shm
   ```

3. Copy the backup in:

   ```bash
   cp "/path/to/backup/library.db" data/library.db
   rsync -a "/path/to/backup/media/" media/
   tar -xf "/path/to/backup/thumbs.tar" -C data
   ```

4. Start the server again.

Once you are happy with the result, delete `data/library.db.old`.

## Restore an automatic copy

Use this to undo a bad import.

1. Stop the server (see step 1 above).
2. List the copies. Their names are `library-<YYYYMMDD>-<HHMMSS>-<reason>.db`, with the time in UTC and the reason
   `import` or `migration`:

   ```bash
   ls data/backups
   ```

3. Keep a safety copy of the current library. `-n` never overwrites, so if you try again after picking the wrong
   copy, the first safety copy (the library as it really was) is kept:

   ```bash
   cp -n data/library.db data/library.before-restore.db
   ```

4. Remove leftover write-ahead files, then copy the one you want over the library. A leftover `-wal` file would be
   replayed into the restored copy, which then fails with "database disk image is malformed".

   ```bash
   rm -f data/library.db-wal data/library.db-shm
   cp data/backups/library-<YYYYMMDD>-<HHMMSS>-<reason>.db data/library.db
   ```

5. Start the server again. The Import history may show an import as "Not imported yet" (the one the copy was taken
   for); choose **Discard** on it.

To undo the restore, repeat steps 1 and 4 with `data/library.before-restore.db` in place of the copy. Once you are
happy, delete `data/library.before-restore.db`, so that a later restore makes a fresh safety copy.

## After a restore

- Thumbnails in `data/thumbs/` and folders in `media/` for posts the restored library does not have are left alone.
  Nothing is lost; the app just does not show them.
- A restore can bring back an older PostShelf Bridge pairing code. If the extension then says "That code isn't
  right", copy the code from Settings into it again.
- A library written by a newer version of PostShelf cannot be opened by an older one. Restore into the same or a
  newer version.
