# Code map

For a new contributor: the README and the other pages in `docs/` are for the person using PostShelf, this page is for
changing it. For setting up, the scripts and the tests, see [Development](development.md).

## What runs where

- **server/** runs in Node (26.12 or later), which runs the `.ts` files directly by stripping their types: only
  erasable syntax (no enums, parameter properties or namespaces). Fastify serves `/api` and the built web app from
  `web/dist`; the library is one SQLite file read through `node:sqlite`. `server/src/main.ts` starts it and
  `config.ts` reads the server's environment (the backup command also reads `IGD_BACKUP_DIR` itself). Folders under `server/src`: `auth` (password, sessions,
  passkeys), `http` (the app, its guards and `routes/`), `db` (connection, migrations, backups), `library` (the
  queries behind the list, search, labels, folders, grouping, triage), `import` (reading Instagram's export),
  `instagram` and `bridge` (talking to Instagram through the PostShelf Bridge extension), `downloads`, `text`, `cli`.
  `server/scripts/` holds development scripts (the mock Instagram, the demo seed).
- **web/** is the React app, built by Vite into `web/dist`. In `web/src`: `pages` and `components` draw; `state` holds
  hooks and small stores; `api` holds the requests and the React Query cache; `lib` holds pure helpers. `api` and `lib`
  are peers (a few `lib` files read `api` keys or types), both above `shared`. The server never imports web code.
- **shared/** is types and pure functions that both sides import (the library query, limits, the lock's settings).
- **extension/** is PostShelf Bridge, an optional plain-JavaScript Chrome extension. It pairs with the server over a WebSocket at
  `/api/bridge` and runs the requests that need the user's Instagram session.
- **docker/** is the container's entrypoint: it drops root, relays the published port to the server on the
  container's loopback, and seeds the demo library when asked. See [Docker](docker.md).

## The library list: an ids snapshot, then card windows

The list, which may hold tens of thousands of posts, is read in two steps (`web/src/api/postsQueries.ts`):

1. `GET /api/posts/ids?<query>` returns the id of every matching post, in order (and the groups, when grouped). This
   is the list's snapshot; it is taken once per query and never refetched on its own.
2. `GET /api/posts/cards?ids=…` returns the cards for one window of 200 ids sliced from the snapshot, fetched as the
   virtual grid or list scrolls near it.

Why (ruling R38): an edit that takes a post out of the view (marking it watched in the Unwatched view, say) must not shift every
window loaded after it, or the grid would jump and posts would be skipped. With the snapshot, the windows always
line up; edits patch the cached cards in place (`web/src/api/optimistic.ts`), and the snapshot is taken afresh only
when the query changes or after bulk actions, imports and deletions. The server side is `server/src/http/routes/posts.ts`
and `server/src/library/query.ts`.

## Picking posts, and the Trash

- Both layouts pick posts the same way, through `web/src/state/useListSelection.ts` over `state/selection.ts`: a set
  of ids, or "the whole query minus these" after select all, so the server resolves thousands of posts never loaded
  (`server/src/library/bulk.ts`). Shift-click ranges read the ids snapshot (`lib/rowRange.ts`). The list shows the
  bulk bar in its header; the grid floats it at the bottom (`components/GridSelectionBar.tsx`), and a click on a tile
  ticks it once anything is ticked (`lib/tileClick.ts`).
- The Trash is `posts.trashed_at` (migration v6). Every view but Trash leaves trashed posts out (`NOT_TRASHED` in
  `server/src/library/query.ts`), and the sidebar counts subtract them (`counts.ts`). Nothing is ever deleted: the row
  stays, so an import or sync never brings a trashed post back, and Restore clears the column.

## Where the lock and privacy rules live

- Server: `server/src/http/authGuard.ts` (which routes need a session, the cookie), `server/src/http/security.ts`
  (Host allow-list, Origin and `Sec-Fetch-Site` checks, `fromThisMac`, `mayStore`), `server/src/auth/` (hashing,
  sessions, passkeys), `server/src/db/ownerOnly.ts` (files only the server's own user can read).
- Web: `web/src/api/auth.ts`, `authForget.ts` and `authOpen.ts` (the page's lock, and emptying the cache when it
  locks), `web/src/components/AuthGate.tsx` (nothing of the app is mounted while locked out), and the stores that
  forget on lock (`state/noteSessions.ts`, `state/collapsedGroups.ts`, `state/toasts.ts`), wired in `web/src/main.tsx`.
- The rules are the A rulings (the lock) and L rulings (phone access): read them before changing these files.

## Running and testing

| Command | What it does |
| --- | --- |
| `npm run dev` | Server with auto-restart plus the Vite dev server on 5173 (talks to port 4317). |
| `npm test` | Every test, with `node:test`: `server/test`, `shared`, `web/src`, `extension`. Types are stripped, not checked. |
| `npm run typecheck` | `tsc` over the server and shared code, then over the web app. |
| `npm run build` | Builds the web app into `web/dist/`, with source maps. |
| `npm run check` | Typecheck, tests and build in one go: run it before every commit. |

Component tests render with `react-dom/server` after importing `web/src/components/testTsx.ts`, which compiles `.tsx`
as it loads; there is no DOM. Pure logic is pulled out of components into `lib`/`state` so it can be tested without
rendering. Shared test posts are in `web/src/api/testFixtures.ts`; the fake server for the hooks is
`web/src/api/testHarness.ts`; the server's helpers are `server/test/helpers.ts` and `server/test/support/`. Tests that
listen on a port need local port binding (a sandboxed shell may refuse it with EPERM).

## Trying a change safely

Never point a change at a real library: `data/` and `media/` may hold your own posts, and ports 4317 and 5173 may be
your own running PostShelf. Use a throwaway library on another port (both folders are git-ignored):

```bash
npm run build
IGD_DATA_DIR=.dev-data IGD_MEDIA_DIR=.dev-media IGD_PORT=4417 node server/src/main.ts
```

Fill `.dev-data` with `IGD_DATA_DIR=.dev-data IGD_MEDIA_DIR=.dev-media npm run demo:seed`, by importing an export on the Import page, or with
`npm run import` and the same `IGD_DATA_DIR`. For Instagram features, `npm run mock:instagram -- --port 4417` stands in
for Instagram and PostShelf Bridge (see [Development](development.md#trying-instagram-features-without-instagram)); it
refuses 4317 and 5173.

## Ruling ids

Comments cite design decisions by id, for example `(A14)` or `P15`. The planning notes that defined them were not
published with the code, so the comment next to each id is the explanation. The prefixes tell you the area:

| Prefix | Subject |
| --- | --- |
| R | the first build: the library, import, list and search |
| P | PostShelf Bridge and everything that talks to Instagram |
| A | the password lock (and the logo) |
| L | phone access over Wi-Fi |
| G | grouping the library |
| M, MB | the phone layout and touch |
| UX | the shared keys of the post popup and triage |

A ruling with a letter after its number (A14b, L9a) refines that ruling. The passkey work and the later UI passes have
no ids; their decisions are in the comments of `shared/passkey.ts` and `server/src/auth/`.
