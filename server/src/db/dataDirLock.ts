import { mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';

/** The lock's file name in the data dir. */
export const LOCK_FILE = 'server.lock';

/**
 * Another running dashboard server already holds the lock on this data dir. Its message says what to do: stop that
 * dashboard, or, when the pid is another user's (`otherUser`), delete the lock file if no dashboard is running.
 */
export class DataDirLockedError extends Error {
  override name = 'DataDirLockedError';
  readonly pid: number;
  /**
   * The pid belongs to another macOS user, whose process this one may not signal: most likely not a dashboard on this
   * user's library but one that got the pid after the dashboard that wrote the lock stopped, leaving its file behind
   * (A16a). There is no dashboard to stop then, so the message names the file instead.
   */
  readonly otherUser: boolean;
  /**
   * The host name of the machine whose dashboard wrote the lock, when it is not this one's: the computer when this server runs
   * in a Docker container, or the container when it runs on the computer. Its pid means nothing here, so the lock is taken
   * to be held. Null when the lock is this machine's.
   */
  readonly host: string | null;

  constructor(pid: number, dataDir: string, otherUser = false, host: string | null = null) {
    super(
      host !== null
        ? `A dashboard on "${host}" (another machine, or a Docker container) is using ${dataDir}. Stop it first ` +
            `(for Docker: docker compose down). If none is running, delete ${join(dataDir, LOCK_FILE)} and try again.`
        : otherUser
          ? `Another process holds ${join(dataDir, LOCK_FILE)}. If no dashboard is running, delete that file and try again.`
          : `Another dashboard server (pid ${pid}) is using ${dataDir}. Stop it first.`,
    );
    this.pid = pid;
    this.otherUser = otherUser;
    this.host = host;
  }
}

/** What a lock file says. */
type LockInfo = {
  /** The pid; null when the file is missing, empty, not JSON or has no usable pid. */
  pid: number | null;
  /** When its server started, in ms since the epoch; null when the file does not say. */
  startedAt: number | null;
  /** The host name of the machine that wrote it; null in a lock from before host names were recorded. */
  host: string | null;
};

function readLock(path: string): LockInfo {
  try {
    const { pid, startedAt, host } = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    return {
      // Only a plain positive pid names one process: kill(0, …) and kill(-n, …) address whole process groups.
      pid: typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0 ? pid : null,
      startedAt: typeof startedAt === 'number' && Number.isFinite(startedAt) ? startedAt : null,
      host: typeof host === 'string' && host !== '' ? host : null,
    };
  } catch {
    return { pid: null, startedAt: null, host: null };
  }
}

const readPid = (path: string): number | null => readLock(path).pid;

/**
 * Whose process runs under `pid`, or null when none does. Signal 0 only checks that the process exists; EPERM means it
 * does, but belongs to another user.
 */
function runningAs(pid: number): 'this user' | 'another user' | null {
  try {
    process.kill(pid, 0);
    return 'this user';
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM' ? 'another user' : null;
  }
}

/** Creates the lock file, or returns false when one is already there. */
function createLock(path: string, host: string): boolean {
  try {
    writeFileSync(path, JSON.stringify({ pid: process.pid, startedAt: Date.now(), host }), { flag: 'wx' });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
}

/**
 * Takes the exclusive lock on a data dir: `<dataDir>/server.lock`, holding this process's pid. Whoever migrates
 * or serves a library holds it, so a second `npm start` cannot migrate under a running server.
 * Throws {@link DataDirLockedError} while the pid in an existing lock is a running process; the lock of a dead
 * process (a crash or kill -9 leaves it behind), or a file that holds no pid at all, is replaced.
 * `release()` is idempotent and removes the file only while it still holds this pid.
 *
 * The lock also names the machine (`host`, its host name) whose dashboard wrote it. A lock from another machine is
 * always held: the library is shared between this computer and the dashboard's Docker container, and neither can see the
 * other's processes, so a pid from the other side would look dead and the lock be taken over while both used the
 * library. Such a lock must be removed by hand when its dashboard died without releasing it.
 *
 * A lock of this machine naming this very process's pid but written before it started is stale: a container's
 * server gets the same pid on every start, so one killed without releasing its lock would otherwise block the next.
 */
export function acquireDataDirLock(dataDir: string, ownHost: string = hostname()): { release(): void } {
  mkdirSync(dataDir, { recursive: true });
  const path = join(dataDir, LOCK_FILE);

  // A few rounds: removing a stale lock and creating ours are two steps, and another starter can slip in between.
  for (let attempt = 0; attempt < 3; attempt++) {
    if (createLock(path, ownHost)) return { release: releaseOnce(path) };
    const { pid: holder, startedAt, host } = readLock(path);
    if (holder !== null && host !== null && host !== ownHost) throw new DataDirLockedError(holder, dataDir, false, host);
    const earlierLife = holder === process.pid && startedAt !== null && startedAt < performance.timeOrigin;
    const runner = holder === null || earlierLife ? null : runningAs(holder);
    if (holder !== null && runner !== null) throw new DataDirLockedError(holder, dataDir, runner === 'another user');
    rmSync(path, { force: true });
  }
  throw new Error(`Could not take ${path}: another process keeps creating it`);
}

function releaseOnce(path: string): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    try {
      if (readPid(path) === process.pid) unlinkSync(path);
    } catch {
      // Already gone. A lock that cannot be removed is no worse: it names a process that has exited, so the
      // next start replaces it.
    }
  };
}
