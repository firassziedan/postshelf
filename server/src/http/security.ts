import type { Socket } from 'node:net';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthService } from '../auth/service.ts';
import type { AppConfig } from '../config.ts';
import { networkCache, SYSTEM_NETWORK } from '../lan.ts';
import type { NetworkInfo, NetworkLookup } from '../lan.ts';
import type { ApiError } from './errors.ts';

const CSRF_HEADER = 'x-requested-by';
const CSRF_VALUE = 'postshelf';

// Sent with every response so no other website can frame the dashboard (clickjacking), have its files
// sniffed as another type, or load its responses cross-origin.
export const RESPONSE_HEADERS = {
  'x-frame-options': 'DENY',
  'content-security-policy': "frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
};

const forbidden = (error: string): ApiError => ({ error, code: 'FORBIDDEN' });
const BRIDGE_REFUSED = forbidden('Bridge not paired');
const STRAY_UPGRADE = forbidden('WebSocket not served here');
const NOT_ON_THIS_NETWORK: ApiError = { error: 'Not on this network', code: 'NOT_ON_THIS_NETWORK' };

/** True for the JSON API's paths (`/api`, `/api/...`, `/api?...`). */
export const isApiPath = (url: string): boolean => /^\/api(?:[/?]|$)/.test(url);

/** The one route that takes a WebSocket: PostShelf Bridge's socket. */
export const BRIDGE_SOCKET_PATH = '/api/bridge';

/** True exactly for the PostShelf Bridge's paths, `/api/bridge` (the WebSocket) and `/api/bridge/check`, with any query. */
export const isBridgePath = (url: string): boolean => /^\/api\/bridge(?:\/check)?(?:\?|$)/.test(url);

/**
 * Whether a request is for one of `isPath`'s routes. The route Fastify matched is checked as well as the URL, because the
 * router decodes the path first: `/%61pi/posts` is served by `/api/posts`, and `/api/%62ridge` by `/api/bridge`.
 */
export const routedTo = (req: FastifyRequest, isPath: (url: string) => boolean): boolean =>
  isPath(req.url) || (req.routeOptions.url !== undefined && isPath(req.routeOptions.url));

/** The socket addresses that are this computer itself (L4): IPv4 and IPv6 loopback, and IPv4 loopback as `::` sees it. */
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * Whether a request comes from this computer: by the address of its socket, which a client cannot choose. Only loopback
 * counts, not even a connection to and from this computer's own Wi-Fi address (L4). A proxy on this computer would make whatever
 * it passes on look like this computer's, though: the Vite dev server's does, and `vite --host` takes requests from the
 * network. So a request a proxy says it forwarded counts only when every address its `x-forwarded-for` names is
 * loopback too (the dev server's proxy names its client there); one with a `Forwarded` header, which nothing here
 * sends, never does. A server reached directly gets neither header.
 */
export const fromThisMac = (req: FastifyRequest): boolean => {
  if (!LOOPBACK.has(req.socket.remoteAddress ?? '') || req.headers.forwarded !== undefined) return false;
  const forwardedFor = req.headers['x-forwarded-for'];
  if (forwardedFor === undefined) return true;
  const hops = (Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor).split(',');
  return hops.every((hop) => LOOPBACK.has(hop.trim()));
};

/** The names a page on this computer is a secure context at, as a Host header names them without its port. */
const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** A Host header's name, lower-cased and without its port: `[::1]:4317` gives `[::1]`. */
const hostName = (host: string): string => host.trim().toLowerCase().replace(/:\d+$/, '');

/**
 * Whether the browser that made a request may keep the answer in its cache: only a browser on this computer (`fromThisMac`)
 * whose page is at a loopback name, `127.0.0.1`, `localhost` or `[::1]`, on any port. Only there is the page a secure
 * context, the one kind whose browser honours the Clear-Site-Data that makes it forget its copies when the lock goes on
 * (A12d). The socket alone cannot tell: macOS resolves this computer's own `.local` name to loopback first, so a page at
 * `http://<name>.local` reaches the server from `::1`, yet it is plain http on a network name. The name is the Host the
 * browser sent; through the dev server's proxy (it names its client in x-forwarded-for, and rewrites Host to the API's
 * own), the Host the browser sent the proxy, which the proxy names in x-forwarded-host. A forwarded request that does not
 * name it may store nothing.
 */
export const mayStore = (req: FastifyRequest): boolean => {
  if (!fromThisMac(req)) return false;
  const host = req.headers['x-forwarded-for'] === undefined ? req.headers.host : req.headers['x-forwarded-host'];
  if (host === undefined) return false;
  const names = (Array.isArray(host) ? host.join(',') : host).split(',');
  return names.every((name) => LOOPBACK_NAMES.has(hostName(name)));
};

/**
 * A route's `onRequest` hook that answers `403 refusal` to any request not from this computer. A route hook runs after the
 * security and lock guards and before the body is read, so a refused request's body (a password) is never parsed.
 */
export const onlyFromThisMac =
  (refusal: ApiError) =>
  async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!fromThisMac(req)) return reply.code(403).send(refusal);
  };

/** Whether a name (lower-cased, no port) is one of this computer's network names. */
type NameLookup = NetworkLookup['isName'];
/** Phone access off: no network name is this computer's, and no connection is refused here (the server listens on 127.0.0.1). */
const MAC_ONLY: NetworkLookup = { isName: () => false, serves: () => true };

/**
 * Keeps other websites from using the API through the user's browser, and with phone access on, other networks out.
 * - With phone access on (`config.lan`), only this computer and its own Wi-Fi or Ethernet network are served (L9): a
 *   connection from any other address (a VPN peer, the internet over IPv6, a virtual machine, even one whose bridge's
 *   subnet lies inside the Wi-Fi's) is dropped before any of its HTTP is read, and a request from one is refused first
 *   of all (`403 NOT_ON_THIS_NETWORK`), so that a keep-alive connection made before this computer left a network is not
 *   served from it after. When every session ends (`auth`: the lock turned on or off, a new password, a new
 *   lock-after), every open connection from the network ends too (L13): a video streaming to a phone stops at once, as
 *   the event streams do (A13), and what the phone asks next meets the lock. This computer's own connections stay.
 * - The Host header must be this server's own address, which defeats DNS rebinding (an attacker's domain
 *   that resolves to 127.0.0.1 still arrives with the attacker's name as Host). With phone access on, the addresses of
 *   this computer's Wi-Fi and Ethernet interfaces and its `.local` name count as well, read from `network` at most every
 *   two seconds and at once for a name not among them (a DHCP change needs no restart); a page's own domain can still
 *   not be one of those.
 * - Origins follow the hosts: `config.allowedOrigins` (loopback and the dev server), and with phone access on,
 *   `http://` and one of this computer's network names.
 * - The browser marks a request another site's page made (`Sec-Fetch-Site: cross-site`); the API refuses
 *   those, reads included: such a page cannot read the answer anyway, but it could keep the server busy
 *   with searches. A link from elsewhere to the app itself still opens it.
 * - Anything that is not a plain read needs the custom `x-requested-by` header, which a cross-site page
 *   cannot send without a CORS preflight that this server never approves, and a browser-supplied Origin
 *   must be one of ours.
 * - Every response forbids being framed by another site, so the dashboard cannot be clickjacked.
 * - The PostShelf Bridge extension is the one client from another origin (`chrome-extension://…`), on its two paths only.
 *   There `bridgeAllowed` replaces the cross-site refusal and the Origin allow-list. Both paths require the pairing
 *   code. The WebSocket also requires the paired extension's origin, and a refused one gets its 403 before any upgrade.
 *   The check refuses any Origin but the paired extension's, and takes a request that has none on the code alone (P39:
 *   Chrome may send the extension's fetch without one, and a web page cannot). The Host check still applies, and every
 *   other path keeps the rules above unchanged.
 * - A WebSocket handshake (any request that came as an HTTP upgrade) is refused with a 403 before it is upgraded,
 *   unless the route it reached is the bridge socket's. Otherwise `@fastify/websocket` would complete the handshake on
 *   every route that answers a GET (the app shell, static files, the API) and only then close the socket, leaving `ws`
 *   to read frames from it during the close; with phone access on, from the network. The answer is the same for
 *   every other path, existing or not, so it tells nothing about which routes exist (A11). A handshake to a path the
 *   router cannot decode never gets here: `answerUnroutable` refuses it, and closes it.
 */
export function registerSecurity(
  app: FastifyInstance,
  config: AppConfig,
  bridgeAllowed: (req: FastifyRequest) => boolean,
  auth: Pick<AuthService, 'onSessionsEnded'>,
  network: NetworkInfo = SYSTEM_NETWORK,
): void {
  const hosts = new Set([`127.0.0.1:${config.port}`, `localhost:${config.port}`]);
  const origins = new Set(config.allowedOrigins);
  const port = `:${config.port}`;
  const lan = networkCache(network);
  if (config.lan) {
    app.addHook('onReady', lan.ready); // the .local name, from macOS, before the first request
    /** The open connections served that are not from this computer's loopback, until each closes. */
    const fromNetwork = new Set<Socket>();
    // First of the server's own listeners, so that a connection from another network is gone before any HTTP is read.
    // A reading that fails drops the connection too: an error thrown here would end the server.
    app.server.prependListener('connection', (socket: Socket) => {
      let served = false;
      try {
        served = lan.lookup().serves(socket.remoteAddress);
      } catch {}
      if (!served) socket.destroy();
      else if (!LOOPBACK.has(socket.remoteAddress ?? '')) {
        fromNetwork.add(socket);
        socket.once('close', () => fromNetwork.delete(socket));
      }
    });
    const stopListening = auth.onSessionsEnded((ended) => {
      if (ended === 'all') for (const socket of [...fromNetwork]) socket.destroy();
    });
    app.addHook('onClose', async () => stopListening());
  }
  /** Whether `host` (lower-cased, with its port) is one of this computer's network names, by `isName`, on this port. */
  const onNetwork = (isName: NameLookup, host: string): boolean =>
    host.endsWith(port) && isName(host.slice(0, -port.length));
  const hostAllowed = (isName: NameLookup, header: string): boolean => {
    const host = header.toLowerCase();
    return hosts.has(host) || onNetwork(isName, host);
  };
  const originAllowed = (isName: NameLookup, origin: string): boolean =>
    origins.has(origin) || (origin.startsWith('http://') && onNetwork(isName, origin.slice('http://'.length).toLowerCase()));

  app.addHook('onRequest', async (req, reply) => {
    // This computer's network while phone access is on, read at most once for this request: every check below shares it.
    const mac = config.lan ? lan.lookup() : MAC_ONLY;
    if (!mac.serves(req.socket.remoteAddress)) return reply.code(403).send(NOT_ON_THIS_NETWORK);
    if (!hostAllowed(mac.isName, req.headers.host ?? '')) return reply.code(403).send(forbidden('Unexpected Host header'));
    // `req.ws` is the plugin's mark for a request that came as an upgrade (its hook runs before this one). The route is
    // the one the router matched, so an encoded path that reaches the socket counts, and `/api/bridge/check` does not.
    if (req.ws && req.routeOptions.url !== BRIDGE_SOCKET_PATH) return reply.code(403).send(STRAY_UPGRADE);
    const bridge = routedTo(req, isBridgePath);
    if (bridge) {
      if (!bridgeAllowed(req)) return reply.code(403).send(BRIDGE_REFUSED);
    } else if (req.headers['sec-fetch-site'] === 'cross-site' && routedTo(req, isApiPath))
      return reply.code(403).send(forbidden('Cross-site request'));
    if (req.method === 'GET' || req.method === 'HEAD') return;
    if (req.headers[CSRF_HEADER] !== CSRF_VALUE)
      return reply.code(403).send(forbidden(`Missing ${CSRF_HEADER} header`));
    if (bridge) return;
    const { origin } = req.headers;
    if (origin !== undefined && !originAllowed(mac.isName, origin)) return reply.code(403).send(forbidden('Origin not allowed'));
  });

  app.addHook('onSend', async (_req, reply, payload) => {
    reply.headers(RESPONSE_HEADERS);
    return payload;
  });
}
