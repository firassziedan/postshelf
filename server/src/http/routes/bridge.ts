import type { WebsocketPluginOptions } from '@fastify/websocket';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Database } from 'node:sqlite';
import type { BridgeHub } from '../../bridge/hub.ts';
import { checkPairing, isPairingCode } from '../../bridge/pairing.ts';
import { BRIDGE_PROTOCOL } from '../../bridge/protocol.ts';
import { BRIDGE_SOCKET_PATH, fromThisMac } from '../security.ts';

/** The largest message the extension may send: a result holds a whole Instagram answer (cut at 12 MiB there). */
const MAX_PAYLOAD = 16 * 1024 * 1024;

/**
 * `@fastify/websocket`'s options for the bridge socket. The server picks the bridge protocol, so the pairing code the
 * extension offered next to it is never sent back. A socket that fails is closed without logging what it carried.
 */
export const BRIDGE_SOCKET_OPTIONS: WebsocketPluginOptions = {
  options: {
    maxPayload: MAX_PAYLOAD,
    handleProtocols: (protocols) => (protocols.has(BRIDGE_PROTOCOL) ? BRIDGE_PROTOCOL : false),
  },
  errorHandler: (_err, socket) => socket.terminate(),
};

const headerText = (value: string | string[] | undefined): string => (typeof value === 'string' ? value : '');

/** The pairing code of a WebSocket handshake: the second of exactly two subprotocols, after the bridge's own. */
function protocolToken(header: string | string[] | undefined): string {
  const values = headerText(header)
    .split(',')
    .map((value) => value.trim());
  return values.length === 2 && values[0] === BRIDGE_PROTOCOL ? values[1] : '';
}

/**
 * Whether a request to a bridge path may go on: it comes from this computer, where PostShelf Bridge runs (L5: never from the network,
 * whatever it carries), with the pairing code (the WebSocket's second subprotocol, or the `x-bridge-token` header of the
 * check) and the paired extension's origin. The security guard calls it before routing goes any further, so a refused
 * WebSocket is never upgraded.
 *
 * The check is the one exception (P39): Chrome sends no Origin header on the extension's host-permitted GET, so a
 * check without one passes on the code alone, and pins nothing. A web page cannot send that: a request of its that
 * sets the custom `x-bridge-token` header is a CORS request, which carries its Origin and needs a preflight this server
 * never approves (a no-cors request may go without an Origin, but cannot set the header). A local process that holds
 * the code is already inside the trust boundary. A check that does carry an
 * Origin is held to the extension rules, and the WebSocket, whose handshake always has one, always is.
 */
export function bridgeGuard(db: Database): (req: FastifyRequest) => boolean {
  return (req) => {
    if (!fromThisMac(req)) return false; // before the code is looked at, so the network learns nothing about it
    const path = req.routeOptions.url ?? req.url.split('?', 1)[0];
    if (path === '/api/bridge/check') {
      const token = headerText(req.headers['x-bridge-token']);
      if (req.headers.origin === undefined) return isPairingCode(db, token);
      return checkPairing(db, token, headerText(req.headers.origin)) === 'ok';
    }
    const token = protocolToken(req.headers['sec-websocket-protocol']);
    return checkPairing(db, token, headerText(req.headers.origin)) === 'ok';
  };
}

/** The extension's two routes: the pairing check its popup calls, and the socket it keeps open. */
export function bridgeRoutes(app: FastifyInstance, hub: BridgeHub): void {
  app.get('/api/bridge/check', async () => ({ ok: true, app: 'postshelf' }));
  // No HEAD twin: a HEAD request cannot be upgraded, so the route would only ever answer it with a 404.
  app.get(BRIDGE_SOCKET_PATH, { websocket: true, exposeHeadRoute: false }, (socket, req) =>
    hub.attach(socket, headerText(req.headers.origin)),
  );
}
