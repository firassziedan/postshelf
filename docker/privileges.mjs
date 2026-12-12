// The container starts as root only to hand the library's folders to the user the server runs as, then drops to that
// user for good: the relay and the server never run as root.
//
// Why not just `USER node` in the image: a bind-mounted ./data and ./media belong to whoever owns them on the host. On
// macOS (Docker Desktop, OrbStack) that does not matter, every container user may write there. On Linux it does: a host
// user whose uid is not 1000, or a folder Docker created itself (as root, when ./data did not exist yet), would leave
// the server unable to open its own library. So the entrypoint picks the user, gives it the folders when they are not
// already its own, and only then starts anything.
import { lchownSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** The image's own unprivileged user, `node` (1000:1000): the fallback when nothing else names one. */
const DEFAULT_ID = 1000;

/**
 * `PUID` / `PGID`: blank or unset is "not given" (null); anything but a positive integer is refused. 0 (root) is
 * refused too: the server must not run as root, whatever the environment says.
 */
export function parseId(name, raw) {
  const text = raw?.trim() ?? '';
  if (text === '') return null;
  const id = /^\d{1,10}$/.test(text) ? Number(text) : NaN;
  if (!Number.isSafeInteger(id) || id < 0 || id > 0xfffffffe) throw new Error(`${name} must be a number, got "${raw}"`);
  if (id === 0) throw new Error(`${name}=0 would run the server as root; pick another user (for example ${DEFAULT_ID})`);
  return id;
}

/** The owner of `path` (not followed), or null when it is not there. */
function ownerOf(path) {
  try {
    const { uid, gid } = lstatSync(path);
    return { uid, gid };
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * The user and group the server runs as:
 * 1. `PUID` (and `PGID`, else the same number) when given;
 * 2. else the owner of the data folder, when it is not root: a Linux user's own ./data keeps its owner. Its group too,
 *    unless that is root's group (0), which `PGID=0` may not ask for either: then the group with the user's number;
 * 3. else 1000:1000, the image's `node` user (a folder Docker created as root, and every macOS bind mount, which
 *    shows as root's to root).
 */
export function resolveTarget(env, dataDir) {
  const puid = parseId('PUID', env.PUID);
  const pgid = parseId('PGID', env.PGID);
  if (puid !== null) return { uid: puid, gid: pgid ?? puid, why: 'PUID' };
  const owner = ownerOf(dataDir);
  if (owner && owner.uid !== 0)
    return { uid: owner.uid, gid: pgid ?? (owner.gid !== 0 ? owner.gid : owner.uid), why: `the owner of ${dataDir}` };
  return { uid: DEFAULT_ID, gid: pgid ?? DEFAULT_ID, why: 'the default' };
}

const owns = (found, { uid, gid }) => found !== null && found.uid === uid && found.gid === gid;

/** Whether `dir` or anything directly in it is not `target`'s yet: a cheap look, a handful of stats on most starts. */
function needsChown(dir, target) {
  if (!owns(ownerOf(dir), target)) return true;
  for (const name of readdirSync(dir)) if (!owns(ownerOf(join(dir, name)), target)) return true;
  return false;
}

/** Gives `dir` and everything in it to `target`, symlinks themselves included but never followed. */
function chownTree(dir, { uid, gid }) {
  const pending = [dir];
  while (pending.length > 0) {
    const path = pending.pop();
    lchownSync(path, uid, gid);
    if (!lstatSync(path).isDirectory()) continue;
    for (const entry of readdirSync(path, { withFileTypes: true })) pending.push(join(path, entry.name));
  }
}

/**
 * Makes `dirs` (created when missing) `target`'s own. A folder whose top level is already the target's is left alone,
 * so a large media folder is not walked on every start. Some file systems ignore chown altogether (a macOS folder
 * mounted into the container): the first chown then changes nothing, which is fine there, and nothing more is tried.
 * A failure is reported, never fatal: the server says itself what it cannot open.
 */
export function prepareDirs(dirs, target, log = console.error) {
  for (const dir of dirs) {
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (!needsChown(dir, target)) continue;
      lchownSync(dir, target.uid, target.gid);
      if (!owns(ownerOf(dir), target)) continue; // ownership is not kept here (a macOS bind mount): nothing to do
      log(`entrypoint: giving ${dir} to ${target.uid}:${target.gid}`);
      chownTree(dir, target);
    } catch (err) {
      log(`entrypoint: warning: could not give ${dir} to ${target.uid}:${target.gid}: ${err.message}`);
    }
  }
}

/**
 * Becomes `target` for good: no supplementary groups, then the group, then the user (as root, setuid sets the real,
 * effective and saved ids at once, so there is no way back, and the capabilities go with it).
 */
export function dropPrivileges({ uid, gid }) {
  process.setgroups([]);
  process.setgid(gid);
  process.setuid(uid);
  if (process.getuid() !== uid || process.geteuid() !== uid || process.getgid() !== gid)
    throw new Error(`could not switch to ${uid}:${gid}`);
}
