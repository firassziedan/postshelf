import { execFile } from 'node:child_process';
import { BlockList, createServer, isIP } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import type { NetworkInterfaceInfo } from 'node:os';

// Phone access over Wi-Fi (IGD_LAN=1): this computer's own Wi-Fi or Ethernet network, the only one served (L9), the names a
// phone on it opens the dashboard by, and the lines the server prints about them at startup.

/** Network interfaces, as `os.networkInterfaces()` lists them. */
export type Interfaces = NodeJS.Dict<NetworkInterfaceInfo[]>;

/**
 * Where this computer's addresses and names are read (`node:os` and macOS, or fixed values in tests), and the clock, in ms,
 * that says how old a reading is (a monotonic one, so a change of the computer's time cannot keep a reading forever).
 * `localHostName` is this computer's Bonjour name as macOS keeps it, or null when it cannot be read (L3a).
 */
export type NetworkInfo = {
  interfaces: () => Interfaces;
  hostname: () => string;
  localHostName: () => Promise<string | null>;
  now: () => number;
};

/** Runs `scutil --get LocalHostName` for at most 3 s: what it printed, or null when it failed (not macOS, say). */
function runScutil(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('/usr/sbin/scutil', ['--get', 'LocalHostName'], { timeout: 3000 }, (err, stdout) => resolve(err ? null : stdout));
  });
}

/** This computer's Bonjour name, asked the first time it is wanted and remembered from then on. `run` is replaced in tests. */
export function createLocalHostNameCheck(run: () => Promise<string | null> = runScutil): () => Promise<string | null> {
  let answer: Promise<string | null> | undefined;
  return () => (answer ??= run().catch(() => null));
}

export const SYSTEM_NETWORK: NetworkInfo = {
  interfaces: networkInterfaces,
  hostname,
  localHostName: createLocalHostNameCheck(),
  now: () => performance.now(),
};

/**
 * A `.local` name made of a host name (`.local` added when missing). Null when the host name is an address or blank, as
 * macOS gives when no host name is set: `192.168.1.107.local` would name nothing.
 */
export function bonjourName(name: string): string | null {
  const text = name.trim();
  if (text === '' || isIP(text) !== 0) return null;
  return text.toLowerCase().endsWith('.local') ? text : `${text}.local`;
}

/**
 * This computer's `.local` name (L3a) from its Bonjour name as macOS keeps it; when that cannot be read or is blank, from its
 * host name, which on a Mac with no host name set is its Wi-Fi address, and so gives none.
 */
const pickLocalName = (localHostName: string | null, host: string): string | null =>
  bonjourName(localHostName ?? '') ?? bonjourName(host);

/** This computer's `.local` name, which a phone may open it by and the startup lines give first; null when it has none. */
export const localName = async (network: NetworkInfo): Promise<string | null> =>
  pickLocalName(await network.localHostName(), network.hostname());

/**
 * Whether an interface is one of this computer's Wi-Fi or Ethernet ones (`en0`, `en1`, …): the only network phone access
 * answers (L9). VPNs and tunnels (`utun`, `ipsec`, `ppp`, `tun`, `tap`, `gif`, `stf`), AirDrop's (`awdl`, `llw`) and the
 * bridges of virtual machines and Internet Sharing (`bridge`) are not.
 */
const isLanInterface = (name: string): boolean => /^en\d+$/.test(name);

/** An address without its IPv6 zone id, and that zone: `fe80::1%en0` gives `fe80::1` and `en0`. */
function splitZone(address: string): [string, string | undefined] {
  const at = address.indexOf('%');
  return at === -1 ? [address, undefined] : [address.slice(0, at), address.slice(at + 1)];
}

/**
 * An address (no zone) and its family, as a BlockList checks it; null for none. A BlockList compares IPv4-mapped IPv6
 * (`::ffff:192.168.1.50`, as a server on `::` sees IPv4) with its IPv4 subnets.
 */
function comparable(ip: string): { ip: string; family: 'ipv4' | 'ipv6' } | null {
  const version = isIP(ip);
  return version === 0 ? null : { ip, family: version === 4 ? 'ipv4' : 'ipv6' };
}

/** This computer itself: IPv4 loopback (127.0.0.0/8) and IPv6's `::1`. */
const LOOPBACK = new BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK.addAddress('::1', 'ipv6');

/** An interface address as a Host header names it: IPv4 as is, IPv6 in brackets without its zone id (`%en0`). */
const hostForm = (address: string): string => (address.includes(':') ? `[${splitZone(address)[0]}]` : address);

/**
 * The subnet of one of this computer's interface addresses: the interface, whether it is a LAN one, and the prefix length in
 * IPv6's terms (an IPv4 /24 is a /120), since a BlockList also matches IPv4 addresses with IPv6 subnets, as `::ffff:…`.
 */
type Subnet = { iface: string; lan: boolean; bits: number; list: BlockList };

/** One reading of this computer's network: the names a phone may open it by, and the subnets of every interface. */
type Reading = { hosts: Set<string>; subnets: Subnet[] };

/**
 * Reads the names (lower-cased, no port) of this computer's LAN interfaces, adds its `.local` name, and reads the subnets of
 * all its interfaces. An address whose `cidr` Node could not make (an odd netmask) still names this computer, but opens no
 * subnet.
 */
function readNetwork(interfaces: Interfaces, name: string | null): Reading {
  const hosts = new Set<string>();
  const subnets: Subnet[] = [];
  for (const [iface, addresses] of Object.entries(interfaces)) {
    const lan = isLanInterface(iface);
    for (const { address, cidr } of addresses ?? []) {
      if (lan) hosts.add(hostForm(address).toLowerCase());
      const [base = '', bits = ''] = cidr?.split('/') ?? [];
      const subnet = comparable(splitZone(base)[0]);
      const prefix = /^\d{1,3}$/.test(bits) ? Number(bits) : -1;
      if (subnet === null || prefix < 0 || prefix > (subnet.family === 'ipv4' ? 32 : 128)) continue;
      const list = new BlockList();
      list.addSubnet(subnet.ip, prefix, subnet.family);
      subnets.push({ iface, lan, bits: subnet.family === 'ipv4' ? prefix + 96 : prefix, list });
    }
  }
  if (name !== null) hosts.add(name.toLowerCase());
  return { hosts, subnets };
}

/**
 * Whether a remote address is on this computer's Wi-Fi or Ethernet network: the most specific subnet it lies inside, of any
 * interface, is a LAN interface's, as the route of this computer's answer would be. So a virtual machine's bridge or a VPN
 * inside a wider Wi-Fi subnet (a /16 at an office, say) keeps its peers out, and a VPN's wider subnet does not keep out
 * the Wi-Fi's; a subnet just as specific on another interface leaves it in doubt, so it is not. A link-local one names
 * the interface it came in on (`fe80::99%en0`): then only that interface's subnets count, since every interface has the
 * same `fe80::/64` and a peer on AirDrop's `awdl0` must not pass for one on the Wi-Fi.
 */
function onLan(reading: Reading, address: string): boolean {
  const [plain, zone] = splitZone(address);
  const remote = comparable(plain);
  if (remote === null) return false;
  const inside = reading.subnets.filter(
    (subnet) => (zone === undefined || subnet.iface === zone) && subnet.list.check(remote.ip, remote.family),
  );
  const longest = Math.max(...inside.map((subnet) => subnet.bits));
  return inside.length > 0 && inside.every((subnet) => subnet.lan || subnet.bits < longest);
}

/** Whether a remote address is this computer itself, by loopback. */
const isLoopback = (address: string): boolean => {
  const remote = comparable(splitZone(address)[0]);
  return remote !== null && LOOPBACK.check(remote.ip, remote.family);
};

/** How long a reading of this computer's network (its names and subnets) is kept before it is read again. */
export const NETWORK_HOSTS_TTL_MS = 2000;

/** What phone access asks of this computer's network, in one request or connection. */
export type NetworkLookup = {
  /** Whether a name (lower-cased, no port) is one of this computer's network names. */
  isName: (name: string) => boolean;
  /**
   * Whether a connection from this remote address is served (L9): this computer itself, or inside a LAN interface's subnet
   * and no more specific one of another interface.
   */
  serves: (address: string | undefined) => boolean;
};

/**
 * This computer's network, kept for NETWORK_HOSTS_TTL_MS: reading the interfaces holds up the server for some 120 µs, and a
 * phone asks for every thumbnail. `ready` asks macOS for the `.local` name once, before the server takes requests. Each
 * request or connection takes a lookup of its own, which reads the interfaces at most once: when the reading kept is
 * that old, or the first time a name is not among it. So an address from a DHCP change passes at its first request and
 * needs no restart; an address the computer lost may pass until the reading is that old. A remote address outside every
 * subnet is no reason to read again: one from a network the computer just joined is served once the reading is that old, and
 * a refused connection costs no reading.
 */
export function networkCache(network: NetworkInfo): { ready: () => Promise<void>; lookup: () => NetworkLookup } {
  let localHostName: string | null = null;
  let reading: Reading = { hosts: new Set(), subnets: [] };
  let readAt = -Infinity;
  return {
    ready: async () => {
      localHostName = await network.localHostName();
    },
    lookup: () => {
      let fresh = false; // read during this lookup
      const read = (): void => {
        reading = readNetwork(network.interfaces(), pickLocalName(localHostName, network.hostname()));
        readAt = network.now();
        fresh = true;
      };
      const current = (): Reading => {
        if (!fresh && network.now() - readAt >= NETWORK_HOSTS_TTL_MS) read();
        return reading;
      };
      return {
        isName: (name) => {
          if (!current().hosts.has(name) && !fresh) read();
          return reading.hosts.has(name);
        },
        serves: (address) => address !== undefined && (isLoopback(address) || onLan(current(), address)),
      };
    },
  };
}

/** This computer's own loopback addresses: its browser and PostShelf Bridge reach the dashboard by them. */
const LOOPBACK_ADDRESSES = ['127.0.0.1', '::1'];

/**
 * Fails with EADDRINUSE when another process already listens on `port` of a loopback address. Phone access listens on
 * `::`, which macOS lets share a port with a more specific address: the server would start, and this computer's browser and
 * PostShelf Bridge would reach the other process. A loopback address this computer does not have (no IPv6) is passed over.
 */
export async function loopbackPortFree(port: number): Promise<void> {
  for (const host of LOOPBACK_ADDRESSES) {
    const failed = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
      const probe = createServer();
      probe.once('error', resolve);
      probe.listen({ host, port }, () => probe.close(() => resolve(null)));
    });
    if (failed?.code === 'EADDRINUSE') throw failed;
  }
}

/**
 * What the server prints after its usual banner while phone access is on (L7, L9): the addresses to open on a phone (the
 * `.local` one first, then each IPv4 address of this computer's Wi-Fi and Ethernet interfaces), then the address this computer
 * keeps using (L13: on this computer too those are plain http, where the lock cannot open), and the warning, plus a line
 * while the lock is on.
 */
export function phoneBanner(port: number, name: string | null, interfaces: Interfaces, lockOn: boolean): string[] {
  const ipv4 = new Set<string>();
  for (const [iface, addresses] of Object.entries(interfaces))
    if (isLanInterface(iface))
      for (const { address, family, internal } of addresses ?? []) if (family === 'IPv4' && !internal) ipv4.add(address);
  const names = name === null ? [...ipv4] : [name, ...ipv4];
  return [
    'On a phone on the same Wi-Fi, open:',
    ...names.map((name) => `  http://${name}:${port}`),
    `On this computer, keep using http://127.0.0.1:${port}.`,
    'Anyone on this network can open the dashboard while the password lock is off. Use phone access only on a network you trust.',
    ...(lockOn ? ['The password lock is on, so only this computer can open the dashboard.'] : []),
  ];
}
