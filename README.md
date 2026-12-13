# PostShelf

**A private, local-first library for the posts you saved on Instagram.** Import your data export, then search, label,
sort and work through your saved posts on your own computer.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node >= 26.12](https://img.shields.io/badge/node-%3E%3D26.12-339933.svg?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Docker](https://img.shields.io/badge/docker-compose-2496ED.svg?logo=docker&logoColor=white)](docs/docker.md)

![PostShelf showing a grid of saved posts with the sidebar of views, folders and labels](docs/screenshots/library-grid.png)

> PostShelf is an independent open-source project. It is **not affiliated with, endorsed by, or connected to Instagram
> or Meta**. "Instagram" is a trademark of its owner and is used here only to say what data the app works with.

## Why PostShelf

Saving a post is easy; finding it again months later is not. PostShelf turns your saved posts into a library you own,
with search, notes, labels and a record of what you have already watched:

- it runs on your computer, and your library never leaves it;
- it works from the export Instagram already gives you, with no password and no login;
- it is fast with tens of thousands of posts.

## Features

- **Grid and list views** that scroll smoothly through very large libraries. Sort by saved date or account, and group
  by day, week, month, year, account, type or status.
- **Full-text search** across captions, accounts, hashtags and your own notes, with `@account` and `#hashtag` filters.
- **Arabic-friendly search and layout**: diacritics, tatweel and letter variants are folded, and right-to-left text
  displays correctly everywhere.
- **Watched / unwatched** tracking, so you always know what is left.
- **Notes, labels and folders** to organize posts your way. Labels have colours; folders have emoji.
- **Bulk edit**: tick posts (or a whole view) and mark, label, file, download or trash them in one go.
- **Triage mode**: work through any list one post at a time, by keyboard, and pick up where you stopped.
- **Profiles**: see the accounts you save the most from.
- **Re-import newer exports** safely: a preview first, nothing you added is ever changed, and posts Instagram removed
  are flagged, not deleted.
- **Trash** that hides posts for good without losing their history.
- **Password lock** with optional passkeys (Touch ID), and **phone access** over your home Wi-Fi (macOS).
- **Optional [PostShelf Bridge](docs/bridge-extension.md)** Chrome extension for thumbnails, in-app playback, sync and
  downloads.
- **Backups** with one command, and automatic database copies before every import that changes something and every
  upgrade.

| Search, in Arabic too | Triage, one post at a time |
| --- | --- |
| ![Search results for an Arabic query, with matching captions shown right to left](docs/screenshots/search-arabic.png) | ![Triage mode with the post on the left, its labels and note on the right, and the next posts in a strip below](docs/screenshots/triage.png) |

## Quick start

### With Docker

```bash
git clone https://github.com/FirassZiedan/postshelf.git
cd postshelf
docker compose up -d
```

Open <http://127.0.0.1:4317>. Your library is kept in `./data` and `./media`. See [Docker](docs/docker.md) for ports,
file ownership on Linux, updates and backups.

### With Node

You need **Node.js 26.12 or newer**.

```bash
git clone https://github.com/FirassZiedan/postshelf.git
cd postshelf
npm install
npm start
```

Open <http://127.0.0.1:4317>. Stop it with Ctrl+C.

PostShelf was developed on macOS. Linux and Windows should work with Node 26.12+, but are less tested. Docker works
anywhere.

## Try it with demo data

Not ready to request your export yet? Start the demo, a made-up library with fake accounts and generated thumbnails.
It uses its own data and port, apart from your real library.

```bash
npm run demo
# or, with Docker:
docker compose --profile demo up -d demo
```

Open <http://127.0.0.1:4320>. `npm run demo` needs a macOS or Linux shell; on Windows, use the Docker
command (or Git Bash or WSL).

## Get your data in

1. **Request your export.** In Instagram, open **Accounts Center** → **Your information and permissions** →
   **Download your information**. Choose **JSON** as the format (not HTML). Instagram emails you when the ZIP is
   ready.
2. **Import it.** Open PostShelf's **Import** page and drop the whole ZIP on it. Your browser opens the ZIP and uploads
   only the saved-posts files. Or unzip it and run `npm run import -- path/to/saved_posts.json`.
3. **Check the preview**, then press **Import**.

Import a newer export any time; PostShelf merges it. Details in [Importing](docs/importing.md).

## Privacy

- **Your library stays on your computer.** No account, no cloud, no analytics, no telemetry.
- **The server listens on `127.0.0.1` only**, and refuses requests from other websites. Phone access over Wi-Fi is off
  unless you turn it on.
- **What talks to Instagram:**
  - The PostShelf server fetches thumbnails, photos and videos from Instagram's media servers (`cdninstagram.com`,
    `fbcdn.net`), without cookies. It never contacts instagram.com itself.
  - Your browser loads Instagram's embedded player from instagram.com when you open a post that PostShelf cannot play
    itself.
  - **PostShelf Bridge** (optional, off until you install and pair it) sends read-only requests to instagram.com from
    your own Chrome, slowly and within daily limits. Automated access may break Instagram's Terms of Use and can get
    an account challenged or limited. [Read the risk note](docs/bridge-extension.md#read-this-first-the-risk) before
    you use it.

More in [Security](docs/security.md).

## Screenshots

| | |
| --- | --- |
| ![The library as a grid of thumbnails](docs/screenshots/library-grid.png) | ![The library as a list with account, caption, labels and saved date](docs/screenshots/library-list.png) |
| **Library, grid** | **Library, list** |
| ![A post open with its caption, labels, folders and note](docs/screenshots/post-details.png) | ![Search results for an Arabic query](docs/screenshots/search-arabic.png) |
| **Post details** | **Search in Arabic** |
| ![Triage mode working through a list by keyboard](docs/screenshots/triage.png) | ![The Profiles page with cards for the most-saved accounts](docs/screenshots/profiles.png) |
| **Triage** | **Profiles** |
| ![The Import page with the drop zone for an export and the import history](docs/screenshots/import.png) | ![The Settings page with the sync, downloads and Instagram activity sections](docs/screenshots/settings.png) |
| **Import** | **Settings** |
| ![The lock screen asking for the password](docs/screenshots/lock-screen.png) | ![PostShelf on a phone-sized screen](docs/screenshots/mobile.png) |
| **Lock screen** | **On a phone** |

All screenshots show the made-up demo library.

## Documentation

| Page | What it covers |
| --- | --- |
| [Getting started](docs/getting-started.md) | From nothing to your own library, step by step. |
| [Docker](docs/docker.md) | Compose, `docker run`, ports, PUID/PGID, health check, updates, backups, the demo. |
| [Importing](docs/importing.md) | Getting the export, importing it, re-importing newer ones. |
| [Using the app](docs/using-the-app.md) | Views, search, notes, labels, folders, bulk edit, triage, profiles, Trash. |
| [PostShelf Bridge](docs/bridge-extension.md) | The optional Chrome extension: setup, limits, sync, and its risks. |
| [Downloads](docs/downloads.md) | Keeping posts on your computer for good. |
| [Security](docs/security.md) | The password lock, passkeys, phone access, and the trust model. |
| [Backup and restore](docs/backup-and-restore.md) | `npm run backup`, restoring, and scheduling backups. |
| [Configuration](docs/configuration.md) | Every environment variable, with its default. |
| [Troubleshooting](docs/troubleshooting.md) | Common messages and what to do. |
| [Development](docs/development.md) | Repo layout, scripts, tests, the mock Instagram, code style. |
| [Architecture](docs/architecture.md) | How the code fits together. |

## Contributing

Bug reports, ideas and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first, and please follow the
[Code of Conduct](CODE_OF_CONDUCT.md). Report security issues privately, as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). PostShelf is not affiliated with Instagram or Meta.
