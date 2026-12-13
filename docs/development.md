# Development

How to work on PostShelf: the repository layout, the scripts, the tests, and how to try changes without touching a real
library. For how the code fits together, read [Architecture](architecture.md).

## Requirements

- Node.js 26.12 or newer. The server runs its TypeScript directly, by stripping types, so there is no server build.
- npm (comes with Node).
- Optional: Docker, to test the image; Chrome, to test PostShelf Bridge.

```bash
git clone https://github.com/FirassZiedan/postshelf.git
cd postshelf
npm install
```

## Repository layout

| Path | What it is |
| --- | --- |
| `server/src/` | The Fastify server and the SQLite library. `main.ts` starts it; `config.ts` reads the environment. |
| `server/src/cli/` | The command-line tools: `import.ts`, `backup.ts`, `resetPassword.ts`. |
| `server/scripts/` | Development scripts: the mock Instagram and the demo seed. |
| `server/test/` | Server tests, with helpers in `helpers.ts` and `support/`. |
| `web/` | The React app (Vite, Tailwind). Built into `web/dist/`, which the server serves. |
| `shared/` | Types and pure functions both sides import. |
| `extension/` | PostShelf Bridge, a plain-JavaScript Chrome extension, with its tests in `extension/test/`. |
| `docker/` | The container's entrypoint, relay, privilege drop and health check. |
| `docs/` | This documentation. |

## Scripts

| Command | What it does |
| --- | --- |
| `npm start` | Build the web app, then run the server on <http://127.0.0.1:4317>. |
| `npm run dev` | The server with auto-restart, plus the Vite dev server on <http://localhost:5173> (open this one; `/api` is proxied to port 4317). |
| `npm run start:lan` | Like `npm start`, with [phone access](security.md#phone-access-over-your-network). |
| `npm run demo` | Seed a demo library in `.demo/` (if it is empty), build, and serve it on <http://127.0.0.1:4320>. |
| `npm run demo:seed` | Only write the demo library (into `IGD_DATA_DIR` and `IGD_MEDIA_DIR`, default `.demo/`). |
| `npm run import -- <file...> [--yes]` | Import an export from the terminal. |
| `npm run backup -- [--to <folder>] [--keep <n>]` | A full backup. See [Backup and restore](backup-and-restore.md). |
| `npm run password:reset` | Turn the password lock off (stop the server first). |
| `npm test` | Every test. |
| `npm run typecheck` | Type-check the server and shared code, then the web app. |
| `npm run build` | Build the web app into `web/dist/`. |
| `npm run check` | Typecheck, tests and build in one go. Run it before every pull request. |
| `npm run mock:instagram -- --port <port>` | A stand-in for Instagram and PostShelf Bridge. Development only. |

`npm run dev` talks to the API on port 4317, and the API accepts the dev server only on port 5173. Both ports are
fixed in [`web/vite.config.ts`](../web/vite.config.ts) and [`server/src/config.ts`](../server/src/config.ts). So `npm run dev`
cannot start while your own PostShelf is running on 4317, and on its own it opens your real `data/` and `media/`.
Give it a throwaway library instead:

```bash
IGD_DATA_DIR=.dev-data IGD_MEDIA_DIR=.dev-media npm run dev
```

Commands that set variables in front (`NAME=value command`) need a macOS or Linux shell. On Windows, use Git Bash or
WSL, or set them first in PowerShell (`$env:IGD_DATA_DIR = ".dev-data"`).

## Never use a real library for development

`data/` and `media/` hold your real posts. Try changes on a throwaway library on another port instead. Both folder
names below are git-ignored:

```bash
npm run build
IGD_DATA_DIR=.dev-data IGD_MEDIA_DIR=.dev-media IGD_PORT=4417 node server/src/main.ts
```

Open <http://127.0.0.1:4417>. Fill it by importing an export, or with the demo library (stop the server first):

```bash
IGD_DATA_DIR=.dev-data IGD_MEDIA_DIR=.dev-media npm run demo:seed
```

## The demo library

`npm run demo:seed` writes a made-up library: invented accounts (every username ends in `_demo`), captions in English
and Arabic, labels, folders, notes and generated thumbnails, and a few downloaded posts: about 120 posts from 16 accounts, with no network access. It writes the library
into `IGD_DATA_DIR` (default `.demo/data`) and the downloads into `IGD_MEDIA_DIR` (default `.demo/media`). It refuses to
touch a library that already has anything in it: it exits quietly when that library is already the demo, and fails
otherwise.

`npm run demo` seeds `.demo/data` if needed, builds the web app, and serves the demo at <http://127.0.0.1:4320>, with
`IGD_DATA_DIR=.demo/data` and `IGD_MEDIA_DIR=.demo/media`. Set `IGD_PORT` to use another port. Delete `.demo/` to start
over.

The screenshots in [`docs/screenshots/`](screenshots/) are taken from the demo library, so they show no real data.

## Trying Instagram features without Instagram

`npm run mock:instagram` pairs with a test server as a fake PostShelf Bridge, and answers with made-up details for the
posts that library holds (every 7th post from a private account, every 5th post a carousel). Their pictures come from a fake media
server it runs on the next port. Nothing goes to Instagram.

The first answer links the library to a fake Instagram account, so run it only against a throwaway library. It refuses
ports 4317 and 5173.

```bash
npm run build
IGD_DATA_DIR=.dev-data IGD_MEDIA_DIR=.dev-media IGD_TEST_CDN_ORIGIN=http://127.0.0.1:4418 IGD_PORT=4417 node server/src/main.ts
# in another terminal; IGD_MOCK_VIDEO is optional (without it, videos answer 404)
IGD_MOCK_VIDEO=/path/to/some.mp4 npm run mock:instagram -- --port 4417
```

Options:

- `--checkpoint`: the next answer is Instagram's "verify it's you", to see the red bar.
- `--429`: the next answer is "slow down".
- `--expire-now`: every media link has already expired.

`IGD_TEST_CDN_ORIGIN` (`http://127.0.0.1:<port>` only) lets the server fetch media from the fake server as well as from
Instagram's.

## Tests

```bash
npm test
```

Tests use Node's built-in test runner (`node:test`), over `server/test`, `shared`, `web/src` and `extension`. Types are
stripped, not checked, while tests run: run `npm run typecheck` too, or simply `npm run check`.

- Many server tests start a real server on a free local port. A sandboxed shell may refuse that with `EPERM`; run
  them where local ports may be opened.
- Component tests render with `react-dom/server` after importing `web/src/components/testTsx.ts`. There is no DOM, so
  logic lives in `web/src/lib` and `web/src/state`, where it can be tested without rendering.
- Shared test posts are in `web/src/api/testFixtures.ts`; the fake server for hooks is `web/src/api/testHarness.ts`.

Run one file with:

```bash
node --test server/test/query.test.ts
```

## Code style

- **No new runtime dependencies** without discussing it in an issue first. The server leans on Node's built-ins
  (`node:sqlite`, `node:test`, `node:http`).
- **TypeScript that Node can strip**: only erasable syntax, so no `enum`, no parameter properties, no `namespace`.
  Import local files with their `.ts` extension.
- **Explicit types** on exported functions, and comments that explain *why*. Many comments cite a decision by an id,
  such as `(A14)`; see [Architecture](architecture.md#ruling-ids).
- **Keep files under about 500 lines.** Split by responsibility when one grows.
- **Text in the UI**: plain, short sentences. Elements that show user content (captions, names, notes) use
  `dir="auto"`, so Arabic and other right-to-left text displays correctly.
- **Privacy**: nothing new may contact a third party, and the server must never contact instagram.com itself. Logs
  and the request log never hold captions, links or account names.
- Match the formatting of the files around your change: 2-space indents, single quotes, semicolons, and lines of
  about 120 characters at most. There is no formatter config, so read the neighbouring code.

## Working on PostShelf Bridge

Load `extension/` unpacked in Chrome (see [PostShelf Bridge](bridge-extension.md#install-it)), and reload it on
`chrome://extensions` after each change. `extension/lib/protocol.js` must match `server/src/bridge/protocol.ts`; the
test `server/test/bridgeParity.test.ts` checks that it does. The allow-list of Instagram requests lives there: keep it
read-only.

## Docker

Test the image with the demo service. It has its own named volumes, so it never touches the `./data` and `./media`
folders that the main service mounts:

```bash
POSTSHELF_DEMO_PORT=4450 docker compose -p postshelf-dev --profile demo up -d --build demo
```

Use your own project name (`-p`) and a free port, so a test never touches a real PostShelf container. Clean up with
`docker compose -p postshelf-dev --profile demo down -v`. See [Docker](docker.md).
