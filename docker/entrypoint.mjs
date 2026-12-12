// Container entrypoint: hands the library's folders to an unprivileged user and becomes that user (privileges.mjs),
// seeds the demo library when asked to, then runs the PostShelf server unchanged on 127.0.0.1 inside the container and
// relays 0.0.0.0:4318 to it so Docker's port mapping can reach it.
//
// Why a relay instead of listening on 0.0.0.0: the server trusts only loopback sockets as "this computer" (passwords,
// PostShelf Bridge pairing, browser caching — see server/src/http/security.ts). Through the relay every request reaches
// the server from 127.0.0.1, so the container must be published on the host's loopback only (127.0.0.1:4317:4318) to
// keep that guarantee: then only this computer can reach it, exactly as when the server runs natively.
//
// The relay also accepts only the container's default gateway, the address Docker's published-port traffic arrives
// from. Another container on the same Docker network connects from its own address and is refused: otherwise it could
// skip the port mapping and be treated as this computer too.
//
// The server listens on the same port number the host publishes (IGD_PORT, 4317 unless set): it accepts only
// `127.0.0.1:<its port>` and `localhost:<its port>` as the Host header and Origin, and the browser sends the host's.
//
// Environment (see docker-compose.yml): IGD_PORT, the host port the app is opened on; PUID / PGID, the user the server
// runs as; POSTSHELF_DEMO=1, seed the made-up demo library on first start. The library is always /app/data and the
// downloads /app/media: mount other folders there to move them.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { dropPrivileges, prepareDirs, resolveTarget } from './privileges.mjs';

const APP_DIR = '/app';
const DATA_DIR = `${APP_DIR}/data`;
const MEDIA_DIR = `${APP_DIR}/media`;
/** The container port Docker publishes; the server itself listens on IGD_PORT, on loopback. */
const RELAY_PORT = 4318;
/** What the server is given as its data and media folders: the image's own, never a path from the environment. */
const LIBRARY_ENV = { IGD_DATA_DIR: DATA_DIR, IGD_MEDIA_DIR: MEDIA_DIR };

function fail(message) {
  console.error(`entrypoint: error: ${message}`);
  process.exit(1);
}

/** IGD_PORT: the host port, which the server must listen on too (see above); 4317 when unset. */
function serverPort(raw) {
  const text = raw?.trim() || '4317';
  const port = /^\d{1,5}$/.test(text) ? Number(text) : 0;
  if (port < 1 || port > 65535) fail(`IGD_PORT must be a port number, got "${raw}"`);
  // Browsers leave :80 out of the Host header, and the server only answers a Host that names its port.
  if (port === 80) fail('IGD_PORT (POSTSHELF_PORT with docker compose) cannot be 80; publish the app on another port');
  if (port === RELAY_PORT)
    fail(
      `IGD_PORT (POSTSHELF_PORT with docker compose) cannot be ${RELAY_PORT}, the relay's own port in the container; ` +
        'publish the app on another host port',
    );
  return port;
}

/** The default IPv4 gateway from /proc/net/route (little-endian hex), or null when there is none or it cannot be read. */
function defaultGateway() {
  try {
    const row = readFileSync('/proc/net/route', 'utf8')
      .split('\n')
      .map((line) => line.trim().split(/\s+/))
      .find((cols) => cols[1] === '00000000' && /^[0-9A-F]{8}$/i.test(cols[2] ?? ''));
    if (!row) return null;
    return row[2].match(/../g).reverse().map((byte) => parseInt(byte, 16)).join('.');
  } catch {
    return null;
  }
}

const port = serverPort(process.env.IGD_PORT);
for (const name of Object.keys(LIBRARY_ENV))
  if (process.env[name]?.trim() && process.env[name].trim() !== LIBRARY_ENV[name])
    console.error(`entrypoint: ignoring ${name}: in the container the library is always ${LIBRARY_ENV[name]}; mount a folder there instead`);

// Root only long enough to give the library's folders to the server's user. Started as another user already
// (`docker run --user`, compose `user:`), there is nothing to give and nothing to drop.
if (process.getuid() === 0) {
  let target;
  try {
    target = resolveTarget(process.env, DATA_DIR);
  } catch (err) {
    fail(err.message);
  }
  prepareDirs([DATA_DIR, MEDIA_DIR], target);
  try {
    dropPrivileges(target);
  } catch (err) {
    fail(`could not stop being root: ${err.message}`);
  }
  console.log(`entrypoint: running as ${target.uid}:${target.gid} (${target.why})`);
}

const childEnv = {
  ...process.env,
  ...LIBRARY_ENV,
  HOME: '/tmp', // root's home is not this user's; nothing the server does needs one
  IGD_PORT: String(port),
  IGD_LAN: '0', // phone access is for a server on the computer itself; the relay already serves the host's loopback
};

/** The child running right now (the demo seed, then the server): Docker's stop signal goes to it. */
let child = null;
let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT']) {
  // Docker sends SIGTERM to PID 1 (this process); the server closes the database and releases its lock on it.
  process.on(signal, () => {
    stopping = true;
    if (child) child.kill(signal);
    else process.exit(0);
  });
}

/** Runs `node <args>` as the current child; resolves with its exit code (1 when a signal ended it). */
function run(args) {
  return new Promise((resolve) => {
    child = spawn(process.execPath, args, { cwd: APP_DIR, stdio: 'inherit', env: childEnv });
    child.on('error', (err) => {
      console.error(`entrypoint: error: ${err.message}`);
      resolve(1);
    });
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

if (process.env.POSTSHELF_DEMO?.trim() === '1') {
  // Runs on every demo start: the first writes the made-up demo library into the demo's own volume, later ones find it
  // there and change nothing. A volume the seed refuses (not empty and not the demo library, such as one left half
  // written by a stop during the first start) stops the demo instead of serving it.
  const code = await run(['server/scripts/seed-demo.ts']);
  child = null;
  if (stopping) process.exit(0);
  if (code !== 0)
    fail(
      `the demo library could not be seeded (exit ${code}); to start the demo afresh, run: ` +
        'docker compose --profile demo down -v && docker compose --profile demo up -d demo',
    );
}

const gateway = defaultGateway();
// Fail closed: with no gateway known, nothing is relayed.
if (!gateway) console.error('relay: no default gateway found; refusing every connection');
const allowed = (address = '') => gateway !== null && address.replace(/^::ffff:/, '') === gateway;

const relay = createServer((client) => {
  if (!allowed(client.remoteAddress)) {
    client.destroy();
    return;
  }
  const upstream = createConnection({ host: '127.0.0.1', port });
  client.pipe(upstream).pipe(client);
  const close = () => {
    client.destroy();
    upstream.destroy();
  };
  client.on('error', close);
  upstream.on('error', close);
});
// A relay that cannot listen leaves the app unreachable: stop the server (cleanly) and the container with it.
relay.on('error', (err) => {
  console.error(`relay: error: cannot listen on 0.0.0.0:${RELAY_PORT}: ${err.message}`);
  process.exitCode = 1;
  child?.kill('SIGTERM');
});
relay.listen(RELAY_PORT, '0.0.0.0');

const code = await run(['server/src/main.ts']);
relay.close();
process.exit(process.exitCode || code);
