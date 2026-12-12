import { Socket } from 'node:net';
import type { NetworkInterfaceInfo } from 'node:os';
import type { TestContext } from 'node:test';
import type { FastifyInstance, HTTPMethods } from 'fastify';
import type { AuthService } from '../../src/auth/service.ts';
import type { AppConfig } from '../../src/config.ts';
import type { NetworkInfo } from '../../src/lan.ts';
import { buildTestApp } from '../helpers.ts';

// Phone access over Wi-Fi (IGD_LAN): a fake network for this computer, an app on it, and requests from a phone.

export const PORT = 4321; // only the config's: nothing listens on it
export const PHONE = '192.168.1.50'; // another device on the same Wi-Fi
export const MAC_IP = '192.168.1.107';
export const LINK_LOCAL = 'fe80::1'; // en0's (and lo0's, as on a real Mac)
export const MAC_IPV6 = '2001:db8:1::5'; // en0's global address
export const VPN_IP = '10.8.0.2'; // utun3's
export const BRIDGE_IP = '192.168.2.1'; // bridge100's (a virtual machine's, or Internet Sharing's)
export const LOOPBACK_HOST = `127.0.0.1:${PORT}`;
export const MAC_HOST = `${MAC_IP}:${PORT}`;
/** A request from a browser on this computer itself. */
export const ON_MAC = { host: LOOPBACK_HOST, from: '127.0.0.1' };
export const OPEN = 'On a phone on the same Wi-Fi, open:';
export const KEEP_USING = `On this computer, keep using http://127.0.0.1:${PORT}.`;
export const WARNING = 'Anyone on this network can open the dashboard while the password lock is off. Use phone access only on a network you trust.';
export const LOCK_ON = 'The password lock is on, so only this computer can open the dashboard.';
export const UNEXPECTED_HOST = { error: 'Unexpected Host header', code: 'FORBIDDEN' };
export const LOCKED = { error: 'The dashboard is locked.', code: 'LOCKED' };

/** A prefix length as a netmask, in groups of 8 bits (IPv4) or 16 (IPv6): 22 gives `255.255.252.0`. */
function netmask(prefix: number, v6: boolean): string {
  const width = v6 ? 16 : 8;
  const groups = Array.from({ length: v6 ? 8 : 4 }, (_, i) => {
    const ones = Math.min(width, Math.max(0, prefix - i * width));
    return 2 ** width - 2 ** (width - ones);
  });
  return v6 ? groups.map((group) => group.toString(16)).join(':') : groups.join('.');
}

/** One address of a network interface, as `os.networkInterfaces()` lists it (by default a /24 for IPv4, a /64 for IPv6). */
export function iface(address: string, internal = false, prefix?: number): NetworkInterfaceInfo {
  const mac = '00:00:00:00:00:00';
  if (address.includes(':')) {
    const bits = prefix ?? 64;
    return { address, netmask: netmask(bits, true), family: 'IPv6', mac, internal, cidr: `${address}/${bits}`, scopeid: 0 };
  }
  const bits = prefix ?? 24;
  return { address, netmask: netmask(bits, false), family: 'IPv4', mac, internal, cidr: `${address}/${bits}` };
}

/**
 * This computer as the tests see it: its loopback; one Wi-Fi interface (en0) with an IPv4, a link-local and a global IPv6
 * address; and interfaces that are not its Wi-Fi or Ethernet: a VPN (utun3), AirDrop's (awdl0) and a bridge (bridge100).
 */
export const macInterfaces = (): Record<string, NetworkInterfaceInfo[]> => ({
  lo0: [iface('127.0.0.1', true, 8), iface('::1', true, 128), iface('fe80::1%lo0', true)],
  en0: [iface(`${LINK_LOCAL}%en0`), iface(MAC_IP), iface(MAC_IPV6)],
  utun3: [iface(VPN_IP)],
  awdl0: [iface('fe80::2')],
  bridge100: [iface(BRIDGE_IP), iface('fd07::5')],
});

export type LanAppOptions = {
  lan?: boolean;
  hostname?: string;
  /** What `scutil --get LocalHostName` gives (null: it failed); as macOS answers with no name of its own by default. */
  localHostName?: () => Promise<string | null>;
  config?: Partial<AppConfig>;
  /** Called with the password lock before the app is built over it. */
  watchAuth?: (auth: AuthService) => void;
};

/**
 * A test app with phone access on (or off), on a fake network whose interfaces the test may change as it goes. `clock`
 * holds the time the server reads (`now`, ms, which the test may move on) and how many times it read the interfaces.
 */
export async function lanApp(
  t: TestContext,
  { lan = true, hostname = 'Test-Mac', localHostName = async () => null, config, watchAuth }: LanAppOptions = {},
) {
  const interfaces = macInterfaces();
  const clock = { now: 0, reads: 0 };
  const network: NetworkInfo = {
    interfaces: () => {
      clock.reads++;
      return interfaces;
    },
    hostname: () => hostname,
    localHostName,
    now: () => clock.now,
  };
  const ctx = await buildTestApp({ port: PORT, config: { lan, ...config }, network, watchAuth });
  t.after(() => ctx.app.close());
  return { ...ctx, interfaces, clock, network };
}

export type Req = {
  method?: HTTPMethods;
  url: string;
  host?: string;
  from?: string;
  headers?: Record<string, string>;
  payload?: object | string;
};

/** A request from the phone (by default) to this computer's Wi-Fi address, carrying the CSRF header. */
export const request = (app: FastifyInstance, { method = 'GET', url, host = MAC_HOST, from = PHONE, headers = {}, payload }: Req) =>
  app.inject({ method, url, payload, remoteAddress: from, headers: { host, 'x-requested-by': 'postshelf', ...headers } });

/** A socket as the server gets it from `remoteAddress`, never connected: the test reads whether it was destroyed. */
export function standIn(t: TestContext, remoteAddress: string | undefined): Socket {
  const socket = new Socket();
  Object.defineProperty(socket, 'remoteAddress', { value: remoteAddress });
  t.after(() => socket.destroy());
  return socket;
}
