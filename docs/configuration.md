# Configuration

PostShelf has no configuration file. You change its behaviour with a few environment variables, and everything else in
the app's **Settings** page (the password lock, PostShelf Bridge, the sync, downloads).

The server reads its environment in one place, [`server/src/config.ts`](../server/src/config.ts). The command-line
scripts (`npm run import`, `npm run backup`, `npm run password:reset`) read the same variables, so point them at the
same library as the server.

## Environment variables

| Variable | Default | What it does |
| --- | --- | --- |
| `IGD_PORT` | `4317` | The port the server listens on. A whole number from 1 to 65535; anything else stops the server with an error. |
| `IGD_LAN` | off | `1` turns on [phone access](security.md#phone-access-over-your-network) over your local network. Unset, empty or `0` leaves it off. Any other value is refused. |
| `IGD_DATA_DIR` | `<repo>/data` | Where the library lives: the database, its automatic backups, thumbnails and temporary uploads. |
| `IGD_MEDIA_DIR` | `<repo>/media` | Where [downloaded posts](downloads.md) go. Kept apart from the data folder because it can grow far larger, so you can put it on another disk. |
| `IGD_BACKUP_DIR` | `~/Documents/PostShelf Backups` | Where `npm run backup` writes, unless you pass `--to`. Only the backup script reads it. See [Backup and restore](backup-and-restore.md). |
| `IGD_TEST_CDN_ORIGIN` | none | Development only. A local stand-in for Instagram's media servers, `http://127.0.0.1:<port>` and nothing else. See [Development](development.md#trying-instagram-features-without-instagram). |
| `IGD_MOCK_VIDEO` | none | Development only. A local MP4 file that `npm run mock:instagram` serves as every video. |

Notes:

- `<repo>` is the folder that holds `package.json`. A **relative** `IGD_DATA_DIR` or `IGD_MEDIA_DIR` is resolved
  against that folder, not against the folder your shell is in. `IGD_DATA_DIR=.demo/data` always means
  `<repo>/.demo/data`.
- The server listens on `127.0.0.1` only. With `IGD_LAN=1` it listens on every interface, but still answers only this
  computer and its own Wi-Fi or Ethernet network. See [Security](security.md).
- The server accepts requests only when the `Host` header is `127.0.0.1:<IGD_PORT>` or `localhost:<IGD_PORT>` (plus
  your network names while phone access is on). Open the app at the same port the server listens on.

## Setting a variable

macOS and Linux shells (bash, zsh):

```bash
IGD_PORT=4330 IGD_DATA_DIR=~/postshelf-data npm start
```

Windows PowerShell:

```powershell
$env:IGD_PORT = "4330"; npm start
```

The npm scripts `start:lan` and `demo` set variables with shell syntax (`VAR=value command`) that does not work in the
Windows Command Prompt or PowerShell. On Windows,
Docker is the simplest way to run PostShelf. See [Docker](docker.md).

## Docker variables

The Compose file has its own variables for the ports it publishes on your computer. They are described in
[Docker](docker.md#change-the-port).

## What lives in the data folder

| Path | What it is |
| --- | --- |
| `library.db` | The library (SQLite): posts, watched state, notes, labels, folders, settings. |
| `backups/` | A copy of the library taken before every import that changes something, and before every database upgrade. After each import that takes a copy, all but the newest 10 are deleted. |
| `thumbs/` | One small JPEG per post, fetched from Instagram's media servers. A cache: deleting it loses nothing you made. |
| `imports/` | Temporary uploads from the Import page. Emptied each time the server starts. |
| `server.lock` | Held while the server or `npm run password:reset` is using this folder. `npm run import` takes it only while it upgrades the database, so a terminal import can run while the server does. |

`data/` and `media/` are listed in `.gitignore`. Never commit them.

## Settings stored in the library

These are changed in the app and saved in `library.db`, so they move with the library:

- **Password lock**: on or off, the password, passkeys, and **Lock after** (30 minutes idle, 8 hours idle, or 30 days
  on this browser). See [Security](security.md).
- **PostShelf Bridge** pairing code. See [PostShelf Bridge](bridge-extension.md).
- **Instagram requests** paused or running, and the sync's progress.
- **Downloads**: the minimum free disk space to keep, 5 GB by default (1 to 500 GB). See [Downloads](downloads.md).
