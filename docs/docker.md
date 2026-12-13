# Docker

Docker is the easiest way to run PostShelf on any operating system. You do not need Node on your computer.

The image runs the same server as `npm start`, behind a small relay that keeps it reachable from your own computer
only. Your library lives in two folders next to `docker-compose.yml`: `./data` and `./media`.

## Quick start

```bash
git clone https://github.com/FirassZiedan/postshelf.git
cd postshelf
docker compose up -d
```

Open <http://127.0.0.1:4317>. The first start builds the `postshelf` image, which takes a few minutes.

| Command | What it does |
| --- | --- |
| `docker compose up -d` | Start PostShelf in the background (and build the image the first time). |
| `docker compose ps` | Show whether it is running and healthy. |
| `docker compose logs -f postshelf` | Follow the server's log. |
| `docker compose stop` | Stop it. The library stays. |
| `docker compose down` | Stop and remove the container. The library in `./data` and `./media` stays. |
| `docker compose up -d --build` | Rebuild the image after an update, and restart. |

## Where your data lives

| In the container | On your computer | What it is |
| --- | --- | --- |
| `/app/data` | `./data` | The library: `library.db`, automatic backups, thumbnails. |
| `/app/media` | `./media` | Downloaded posts. |

To keep them somewhere else, change the left-hand side of the `volumes:` entries in `docker-compose.yml`, for example
`- /Volumes/Big/postshelf-media:/app/media`. In the container, the library is always `/app/data` and downloads are
always `/app/media`; `IGD_DATA_DIR` and `IGD_MEDIA_DIR` are ignored there.

`./data` and `./media` are the same folders `npm start` uses. Do not run both on the same library at once: each refuses
to start while the other holds it. See [Troubleshooting](#troubleshooting).

## Change the port

Set `POSTSHELF_PORT` in your shell or in a `.env` file next to `docker-compose.yml`:

```bash
POSTSHELF_PORT=8080 docker compose up -d
```

Then open <http://127.0.0.1:8080>. The Compose file passes the same number to the server inside the container, which
it needs: the server accepts only requests addressed to the port it is opened at.

| Variable | Default | What it does |
| --- | --- | --- |
| `POSTSHELF_PORT` | `4317` | The port PostShelf is published on, on `127.0.0.1`. Any port but `80` and `4318` (the relay's own port in the container). |
| `POSTSHELF_DEMO_PORT` | `4320` | The same for the [demo](#demo-library). |
| `PUID` / `PGID` | see below | The user and group the server runs as. |
| `TZ` | `UTC` | The time zone for dates in the logs. |

If you change the port, use the same port in [PostShelf Bridge](bridge-extension.md)'s popup.

## File ownership: PUID and PGID

The container starts as root only to give `/app/data` and `/app/media` to an unprivileged user, then switches to that
user before the server starts. The server never runs as root.

The user is chosen like this:

1. `PUID` (and `PGID`, or the same number) when you set them;
2. otherwise the owner of `./data`, when it is not root;
3. otherwise `1000:1000`.

**On Linux**, run Compose as yourself with your own ids, so the files stay yours:

```bash
PUID=$(id -u) PGID=$(id -g) docker compose up -d
```

Or create `./data` and `./media` yourself before the first start: the container then uses their owner.

**On macOS** (Docker Desktop, OrbStack) and **Windows**, you can usually leave them unset: the bind mount maps files to
your own user anyway.

`PUID=0` is refused, because the server must not run as root.

## Health check

The image has a health check: every 30 seconds it asks the server for `/api/health` inside the container. `docker
compose ps` shows the result as `healthy` or `unhealthy`. `/api/health` needs no password, and returns nothing but
`{"ok":true}`.

## Plain `docker run`

Without Compose:

```bash
docker build -t postshelf .
docker run -d --name postshelf \
  --hostname postshelf-docker \
  -p 127.0.0.1:4317:4318 \
  -e IGD_PORT=4317 \
  -v "$PWD/data:/app/data" \
  -v "$PWD/media:/app/media" \
  --restart unless-stopped \
  postshelf
```

Two rules for the port mapping:

- **Publish on `127.0.0.1` only.** See [LAN access](#lan-access) for why.
- **Keep `IGD_PORT` equal to the host port.** The container listens on 4318 for the relay; the server inside listens
  on `IGD_PORT` and accepts only requests addressed to that port. With `-p 127.0.0.1:8080:4318`, set `-e IGD_PORT=8080`.

Add `-e PUID=$(id -u) -e PGID=$(id -g)` on Linux.

## Importing your data

Use the **Import** page in the app: drop your Instagram export ZIP on it. See [Importing](importing.md).

## Updating

```bash
git pull
docker compose up -d --build
```

Your library is upgraded on the first start of the new version, and PostShelf copies the database to
`data/backups/` before any upgrade.

## Backups

Your library is in `./data` and `./media` on your computer, so you can back those folders up directly.

**Simple and safe**: stop the container, copy the folders, start it again.

```bash
docker compose stop
cp -a data media /path/to/backup/
docker compose start
```

**While it runs**: run the backup script in the container, then copy the result out.

```bash
docker compose exec -u node postshelf node server/src/cli/backup.ts --to /tmp/postshelf-backup
docker compose cp postshelf:/tmp/postshelf-backup ./postshelf-backup
```

`-u` must name the user the server runs as, or the script cannot read the library: `node` (1000:1000) is the default.
If you set `PUID`/`PGID`, or `./data` belongs to someone else, use the ids from the log line
`entrypoint: running as <uid>:<gid>` (`docker compose logs postshelf | grep 'running as'`), for example
`-u 1001:1001`. Always pass `--to`: in the container, the default backup
folder is not on a volume, so it would be lost with the container. See [Backup and restore](backup-and-restore.md) for
what a backup holds and how to restore it.

To restore, stop the container, put the files back into `./data` and `./media` as described in
[Backup and restore](backup-and-restore.md#restore-a-full-backup), and start it again.

## Reset a forgotten password

The reset must run while PostShelf is stopped, and as the server's user (or it leaves files owned by root in your
library):

```bash
docker compose stop postshelf
docker compose run --rm -u node postshelf npm run password:reset
docker compose start postshelf
```

As with backups, `-u` must name the user the server runs as: use the ids from the `entrypoint: running as …` log line
if they are not 1000:1000.

## Demo library

The Compose file has a second service, `demo`, with a made-up library: fake accounts, captions in English and Arabic,
and generated thumbnails. It is seeded on its first start, needs no network, and has its own Docker volumes, so it
never touches `./data`.

```bash
docker compose --profile demo up -d demo
```

Open <http://127.0.0.1:4320> (or `POSTSHELF_DEMO_PORT`).

To stop it, and to throw it away with its volumes:

```bash
docker compose --profile demo stop demo
docker compose --profile demo down -v
```

`down -v` removes the demo's named volumes. It also stops the main `postshelf` service, but your library in `./data`
and `./media` is a bind mount and is not removed.

## LAN access

PostShelf in Docker is reachable from your own computer only, and it should stay that way.

Inside the container, a relay ([`docker/entrypoint.mjs`](../docker/entrypoint.mjs)) passes every connection to the
server from loopback. So the server treats whatever reaches the container as "this computer": the one place allowed
to set or remove the password and to pair PostShelf Bridge. Published on `127.0.0.1`, only you can reach it.

If you published the port on all interfaces (`"4317:4318"` or `0.0.0.0`), **everyone on your network** could read and
change your library, set a password that locks you out, and pair their own extension. Do not do that.

Phone access (`IGD_LAN`) is a feature of the server running natively on macOS, and it is always off in the
container. To open PostShelf on your phone, run it with `npm run start:lan` on a Mac instead. See
[Security](security.md#phone-access-over-your-network).

The relay also accepts connections only from the container's Docker gateway, so other containers on the same Docker
network cannot reach the server directly.

## Troubleshooting

**The page does not load at `http://127.0.0.1:4317`**
Check `docker compose ps` and `docker compose logs postshelf`. The first start builds the image; wait for it.

**`port is already allocated`**
Another program uses the port, perhaps PostShelf started with `npm start`. Stop it, or pick another port with
`POSTSHELF_PORT`.

**`A dashboard on "…" (another machine, or a Docker container) is using /app/data`**
The same library is held by PostShelf running natively (`npm start`). Stop that one first. If nothing else runs, the
lock was left behind: delete `data/server.lock` and start again.

**`Forbidden` or `Unexpected Host header` after changing the port**
The host port and the server's port differ. With Compose, set only `POSTSHELF_PORT`. With `docker run`, set
`IGD_PORT` to the host port.

**Permission errors on Linux (`EACCES`, `could not give /app/data to …`)**
Set `PUID` and `PGID` to your own ids (`id -u`, `id -g`), or `chown` the `./data` and `./media` folders to the user
the log names.

**The health check says `unhealthy`**
Run `docker compose logs postshelf`. The server failed to start or stopped answering; the log says why.

**FileVault shows as unknown in Settings**
That check is macOS only. In the container, it always shows as unknown.
