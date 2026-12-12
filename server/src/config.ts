import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type AppConfig = {
  /** Where the server listens: this computer only, or every interface while phone access is on (L2). */
  host: '127.0.0.1' | '::';
  port: number;
  /**
   * Phone access over Wi-Fi (`IGD_LAN=1`): the server also answers by this computer's Wi-Fi and Ethernet addresses and its
   * `.local` name, to this computer and its own Wi-Fi or Ethernet network only (L9). Off by default.
   */
  lan: boolean;
  rootDir: string;
  dataDir: string;
  dbPath: string;
  backupsDir: string;
  importsDir: string;
  /** Thumbnails, one file per post: they are a cache of Instagram's images and live with the library. */
  thumbsDir: string;
  /** Where downloaded posts go; separate from the data dir because it can grow far larger than the library. */
  mediaDir: string;
  /**
   * Whether `mediaDir` is the dashboard's own, `<repo>/media` (`IGD_MEDIA_DIR` unset, blank or spelling it), and not a
   * folder the user named.
   */
  mediaDirIsDefault: boolean;
  webDistDir: string;
  allowedOrigins: string[];
  /**
   * A local stand-in for Instagram's CDN (`IGD_TEST_CDN_ORIGIN`, `http://127.0.0.1:<port>` only) that the CDN client
   * may fetch from as well, for tests and the dev mock; null in normal use.
   */
  testCdnOrigin: string | null;
};

const DEFAULT_PORT = 4317;
const DEV_SERVER_PORT = 5173;

// server/src/config.ts -> repo root
const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

function parsePort(raw: string | undefined): number {
  const text = raw?.trim();
  if (!text) return DEFAULT_PORT;
  const port = /^\d{1,5}$/.test(text) ? Number(text) : 0;
  if (port < 1 || port > 65535)
    throw new Error(`IGD_PORT must be an integer between 1 and 65535, got "${raw}"`);
  return port;
}

/** `IGD_LAN`: `1` turns phone access on; unset, blank or `0` leaves it off; anything else is refused (L1). */
function parseLan(raw: string | undefined): boolean {
  const text = raw?.trim() ?? '';
  if (text === '' || text === '0') return false;
  if (text === '1') return true;
  throw new Error(`IGD_LAN must be 1 (on) or 0 (off), got "${raw}"`);
}

/** `IGD_TEST_CDN_ORIGIN`: blank is none; anything but plain http on 127.0.0.1 with a port is refused. */
function parseTestCdnOrigin(raw: string | undefined): string | null {
  const text = raw?.trim();
  if (!text) return null;
  const match = /^http:\/\/127\.0\.0\.1:(\d{1,5})$/.exec(text);
  const port = match ? Number(match[1]) : 0;
  if (port < 1 || port > 65535)
    throw new Error(`IGD_TEST_CDN_ORIGIN must look like http://127.0.0.1:4418, got "${raw}"`);
  return `http://127.0.0.1:${port}`; // as a URL spells its origin, so "…:04418" still matches
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const port = parsePort(env.IGD_PORT);
  const lan = parseLan(env.IGD_LAN);
  const dataDir = env.IGD_DATA_DIR?.trim() ? resolve(ROOT_DIR, env.IGD_DATA_DIR) : join(ROOT_DIR, 'data');
  const defaultMediaDir = join(ROOT_DIR, 'media');
  const mediaDir = env.IGD_MEDIA_DIR?.trim() ? resolve(ROOT_DIR, env.IGD_MEDIA_DIR) : defaultMediaDir;
  return {
    host: lan ? '::' : '127.0.0.1', // on macOS, :: takes IPv4 connections too
    port,
    lan,
    rootDir: ROOT_DIR,
    dataDir,
    dbPath: join(dataDir, 'library.db'),
    backupsDir: join(dataDir, 'backups'),
    importsDir: join(dataDir, 'imports'),
    thumbsDir: join(dataDir, 'thumbs'),
    mediaDir,
    mediaDirIsDefault: mediaDir === defaultMediaDir, // resolve() has dropped any `./` and trailing slash by now
    webDistDir: join(ROOT_DIR, 'web', 'dist'),
    allowedOrigins: [
      `http://127.0.0.1:${port}`,
      `http://localhost:${port}`,
      `http://localhost:${DEV_SERVER_PORT}`,
      `http://127.0.0.1:${DEV_SERVER_PORT}`,
    ],
    testCdnOrigin: parseTestCdnOrigin(env.IGD_TEST_CDN_ORIGIN),
  };
}
