# Changelog

All notable changes to PostShelf are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.1] - 2026-12-14

A security fix in how PostShelf answers WebSocket requests, which matters most with phone access on. Nothing changes
in your library, your settings or the database.

### Security

- The PostShelf Bridge socket at `/api/bridge` is now the only address that accepts a WebSocket. A WebSocket request to
  any other address is refused before it is opened: with a 403, or a 400 for an address PostShelf cannot read. Before,
  it was opened and then closed straight away; any web page open in your browser could do that, and with phone access
  on, so could any device on your network.
- A WebSocket request that PostShelf refuses no longer leaves its connection open until the server stops. This
  covers a request to an address with a bad escape (`/%ZZ`), and one sent on a connection that is still receiving an
  earlier answer. Such leftover connections could also keep the server from shutting down.
- Updated `@fastify/websocket` to 11.3.8.

## [0.1.0] - Initial public release

The first open-source release of PostShelf, a private, local-first library for the posts you saved on Instagram.

### Library

- Import Instagram's JSON data export: drop the whole ZIP on the Import page, or import `saved_posts.json` from the
  terminal with `npm run import`.
- A preview before every import, with Import or Discard. Re-importing newer exports never changes your own data; posts
  missing from a complete newer export are marked "Removed from Instagram", and restored if they come back.
- Grid and list layouts that stay fast with tens of thousands of posts.
- Views: Unwatched, Watched, All, Downloaded, Removed from Instagram, and Trash.
- Sort by saved date or account; group by saved day, week, month or year, posted month or year, account, type, watched
  or status.
- Filters by type, account privacy, saved dates, labels, folder and account.
- Full-text search over captions, accounts, hashtags and notes, with `@account` and `#hashtag` filters, and folding of
  Arabic diacritics, tatweel and letter variants.
- Right-to-left text shown correctly throughout; keyboard shortcuts work on non-Latin keyboard layouts.
- Watched tracking, notes that save as you type, coloured labels and folders with emoji.
- Bulk actions on ticked posts or a whole view: mark watched or unwatched, add or remove labels and folders, download,
  move to Trash, restore.
- Triage mode: work through any list one post at a time by keyboard, with resume where you stopped.
- Profiles page for the accounts you saved the most from.
- A layout for phones and tablets.

### Instagram (optional)

- PostShelf Bridge, an opt-in, read-only Chrome extension that reads your saved posts through your own logged-in
  Chrome, with fixed pacing and daily limits.
- Thumbnails, in-app playback (private posts included), and marking a post watched when its video ends.
- Background sync of posts saved after your export.
- Downloads that keep posts on your computer for good, with a queue, progress and a free-space guard.
- An activity panel: pause and resume all requests, see today's budget use and recent requests.

### Security and privacy

- The server listens on `127.0.0.1` only, checks `Host`, `Origin` and `Sec-Fetch-Site`, and cannot be framed.
- Optional password lock, with lock-after settings, rate-limited unlock, and passkeys (Touch ID) on `localhost`.
- Optional phone access over your home network (macOS).
- Library files readable by your own user only.

### Running it

- `npm start` on Node 26.12 or newer, with no server build step.
- Docker image and Compose file, published on `127.0.0.1` only, with configurable ports, PUID/PGID, and a health
  check.
- A made-up demo library: `npm run demo`, or the Compose `demo` profile.
- `npm run backup` for full backups; automatic database copies before every import that changes something and every
  upgrade.
- `npm run password:reset` for a forgotten password.

[Unreleased]: https://github.com/firassziedan/postshelf/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/firassziedan/postshelf/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/firassziedan/postshelf/releases/tag/v0.1.0
