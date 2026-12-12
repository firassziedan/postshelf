# Troubleshooting

Find the message you see, then follow the steps. Still stuck? [Open an issue](../CONTRIBUTING.md#reporting-bugs), and
leave out anything personal (account names, captions, post links).

For Docker-specific problems, see [Docker → Troubleshooting](docker.md#troubleshooting).

## Starting the server

**`cannot listen on 127.0.0.1:4317`**
Another program is using the port, often an earlier copy of PostShelf (or a Docker container of it). Stop it, or start
on another port: `IGD_PORT=4330 npm start`, then open <http://127.0.0.1:4330>.

**Node is too old, or errors about `node:sqlite` or `.ts` files at startup**
Check `node --version`. PostShelf needs Node 26.12 or newer.

**`Another dashboard server (pid N) is using …`**
PostShelf is already running on this data folder. Stop it first. Only one server (or script that changes the library)
may use a library at a time.

**`A dashboard on "<name>" (another machine, or a Docker container) is using …`**
The library is held by a PostShelf in Docker, or on the computer itself when you start it in Docker. Stop the other
one (`docker compose down` for Docker). If none is running, its lock was left behind: delete the `server.lock` file the
message names, and start again.

**`Another process holds …/server.lock` but PostShelf is not running**
An earlier server ended without removing its lock (a crash, say). Delete `data/server.lock` (in `IGD_DATA_DIR` if you
set one) and start again.

**`database disk image is malformed` at startup**
Usually a restore that copied a backup in while old `library.db-wal` or `library.db-shm` files were still there. Stop
the server, remove those two files, copy the backup in again (see [Backup and restore](backup-and-restore.md)), and
start the server.

**`IGD_PORT must be an integer …` or `IGD_LAN must be 1 (on) or 0 (off) …`**
An environment variable has a value PostShelf does not accept. See [Configuration](configuration.md).

## In the browser

**`Cannot reach the dashboard server. Is it running?`**
The page cannot reach the API. Start the server (or check its terminal for an error), then retry.

**A blank page, or `Unexpected Host header`**
Open PostShelf at `http://127.0.0.1:<port>` or `http://localhost:<port>`, with the port the server listens on. Other
names (your computer's network name, a custom domain) are refused on purpose. See
[Security](security.md#the-trust-model-loopback-only).

**Passkeys do not work**
Open PostShelf at `http://localhost:4317`, not `127.0.0.1`. Browsers do not allow passkeys at an IP address.

**Forgot the password**
Stop the server and run `npm run password:reset`. See [Security](security.md#forgot-the-password).

## Importing

**An import says the file is not an export**
Use `saved_posts.json` from a **JSON** export, not the HTML export or another file such as `liked_posts.json`. The
terminal import needs the unzipped JSON; the Import page also takes the ZIP.

**`No saved_posts.json found in this ZIP`**
The ZIP has no saved posts. Check that you requested the JSON format and included your saved items.

**`The library is being written by another process (an import from the terminal?)`**
An `npm run import` is committing while the server runs, and the library is locked until it finishes. Wait a moment
and retry. Stopping the server before a terminal import avoids this.

**`the dashboard server is running on this library; stop it, then run the import again`**
The library needs a database upgrade, which only runs while nothing else holds it. Stop the server, import, then start
it again.

**Many posts would be marked "Removed from Instagram"**
The export may be incomplete. Choose **Discard**, request a fresh export, and import that. See
[Importing](importing.md#importing-a-newer-export).

## PostShelf Bridge

**"That code isn't right"**
Copy the code again from **Settings → Connect Instagram**. If the extension worked before and you have since loaded it
from another folder, press **New code** in Settings and paste that one.

**"The dashboard isn't running on port …"**
Start PostShelf, or enter the port it runs on (4317 unless you changed it) in the extension's popup.

**A red bar says Instagram stopped requests**
Instagram wants to check your account, Chrome is logged into another account or logged out, or Instagram asked
PostShelf to slow down. Do what the bar says (for example, open Instagram in Chrome and finish its check), then press
**Resume**. See [PostShelf Bridge](bridge-extension.md#instagram-activity).

**Posts still show coloured tiles**
They have no thumbnail yet. Connect PostShelf Bridge and start the sync, or open a post to fetch its thumbnail. See
[PostShelf Bridge](bridge-extension.md#thumbnails-and-private-posts).

**A private post shows Instagram's "not available" page**
Instagram's embedded player plays public posts only. Connect PostShelf Bridge to play private posts in PostShelf's
own player.

## Downloads

**Downloads wait and nothing happens**
Check **Settings → Downloads**. Downloads pause when free space falls below the minimum you set (5 GB by default),
while Instagram requests are paused, or while PostShelf Bridge is away.

**`Failed: The downloaded files are missing — download again`**
The post's folder in the media folder was deleted or moved. Download it again.
