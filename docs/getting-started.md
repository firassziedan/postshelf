# Getting started

This page takes you from nothing to a library of your saved posts. It takes about ten minutes, plus the time Instagram
needs to prepare your data (from minutes to a couple of days).

1. [Run PostShelf](#1-run-postshelf), with Docker or with Node.
2. [Request your data from Instagram](#2-request-your-data-from-instagram).
3. [Import it](#3-import-it).
4. [Optional: connect PostShelf Bridge](#4-optional-connect-postshelf-bridge) for thumbnails, playback and downloads.

Want to look around first? [Try the demo library](#try-the-demo-library). It needs no Instagram data.

## 1. Run PostShelf

### With Docker (any operating system)

You need Docker with Compose (Docker Desktop, OrbStack, or Docker Engine with the Compose plugin).

```bash
git clone https://github.com/FirassZiedan/postshelf.git
cd postshelf
docker compose up -d
```

Open <http://127.0.0.1:4317>. The first start builds the image, which takes a few minutes. Your library is kept in the
`data` and `media` folders next to `docker-compose.yml`, so it survives restarts and updates. On Linux, start it with
`PUID=$(id -u) PGID=$(id -g) docker compose up -d` so those files belong to you. See [Docker](docker.md) for the
details.

### With Node

You need **Node.js 26.12 or newer**. PostShelf uses Node's built-in `node:sqlite` and runs its TypeScript directly,
so there is no server build step. Check your version with `node --version`.

```bash
git clone https://github.com/FirassZiedan/postshelf.git
cd postshelf
npm install
npm start
```

`npm start` builds the web app and serves everything on <http://127.0.0.1:4317>. Stop it with Ctrl+C.

Platform support, honestly:

- **macOS**: this is where PostShelf was developed and is used every day.
- **Linux and Windows**: they should work with Node 26.12+, but are less tested. A few features are macOS-only
  (phone access, the FileVault check in Settings). If you hit a problem, Docker works anywhere, and a bug report helps.

The library is empty until you import your data.

## 2. Request your data from Instagram

1. In Instagram (app or website), open **Accounts Center**, then **Your information and permissions**, then
   **Download your information**. Instagram renames these menus from time to time; look for "Download your
   information".
2. Ask for a download to your device, and choose **JSON** as the format (not HTML). You can limit it to
   **Saved** items to make it smaller, and choose **All time** as the date range.
3. Instagram emails you when it is ready. Download the ZIP.

The file PostShelf needs is `saved_posts.json` inside the ZIP. Large exports may split it into `saved_posts_1.json`,
`saved_posts_2.json` and so on. You do not need to unzip anything if you use the Import page.

## 3. Import it

Open the **Import** page (in the sidebar) and drop the whole ZIP on it, or choose it with the file picker. Your
browser opens the ZIP and uploads only the saved-posts files. Nothing else in your export leaves your browser.

You get a preview first: how many posts are new, how many you already have, and so on. Press **Import** to add them,
or **Discard** to change nothing.

There is also a command-line import, and rules for importing newer exports later. See [Importing](importing.md).

## 4. Optional: connect PostShelf Bridge

Your export lists your saved posts, but it holds no pictures or videos. Without more, PostShelf shows each post as a
coloured tile with its caption, and plays it with Instagram's own embedded player (public posts only).

**PostShelf Bridge** is an optional Chrome extension in the `extension/` folder. Once you pair it, PostShelf can use
your own logged-in Chrome to fetch thumbnails, play posts in its own player (private ones included), sync posts you
saved after your export, and download posts to keep.

It is opt-in and has real trade-offs: it reads from Instagram in the background through your account. Read
[PostShelf Bridge](bridge-extension.md), including its risk note, before you turn it on.

## Try the demo library

The demo is a made-up library with fake accounts and generated thumbnails, so you can try every feature without your
own data. It runs on its own port (4320) and its own data, apart from your real library.

With Docker:

```bash
docker compose --profile demo up -d demo
```

With Node:

```bash
npm run demo
```

Open <http://127.0.0.1:4320>.

`npm run demo` sets its variables the macOS and Linux way, so on Windows run it from Git Bash or WSL, or use the
Docker command above.

## Next steps

- [Using the app](using-the-app.md): search, labels, folders, notes, bulk edit, triage.
- [Security](security.md): the password lock, passkeys and phone access.
- [Backup and restore](backup-and-restore.md): keep a copy of your library somewhere safe.
