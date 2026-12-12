import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { acquireDataDirLock, DataDirLockedError } from '../src/db/dataDirLock.ts';
import { tempDir } from './helpers.ts';

const lockPath = (dir: string) => join(dir, 'server.lock');
const readLock = (dir: string) => JSON.parse(readFileSync(lockPath(dir), 'utf8')) as { pid: number; startedAt: number };
const writeLock = (dir: string, content: unknown) =>
  writeFileSync(lockPath(dir), typeof content === 'string' ? content : JSON.stringify(content));

/** The pid of a process that has just exited, so nothing is running under it. */
function deadPid(): number {
  const finished = spawnSync(process.execPath, ['-e', '']);
  assert.ok(finished.pid > 0);
  return finished.pid;
}

test('the lock is a server.lock file holding this pid; releasing removes it', () => {
  const dir = tempDir();
  const lock = acquireDataDirLock(dir);
  const held = readLock(dir);
  assert.equal(held.pid, process.pid);
  assert.equal(typeof held.startedAt, 'number');
  lock.release();
  assert.equal(existsSync(lockPath(dir)), false);
});

test('a data dir that does not exist yet is created for the lock', () => {
  const dir = join(tempDir(), 'nested', 'data');
  const lock = acquireDataDirLock(dir);
  assert.equal(existsSync(lockPath(dir)), true);
  lock.release();
});

test('a lock held by a live process refuses a second server and names the pid and the folder', () => {
  const dir = tempDir();
  const first = acquireDataDirLock(dir);
  try {
    assert.throws(
      () => acquireDataDirLock(dir),
      (err: unknown) => {
        assert.ok(err instanceof DataDirLockedError);
        assert.equal(err.message, `Another dashboard server (pid ${process.pid}) is using ${dir}. Stop it first.`);
        assert.equal(err.otherUser, false, 'a process of this user, as a dashboard on its library is');
        return true;
      },
    );
    assert.equal(readLock(dir).pid, process.pid, 'the refused attempt leaves the holder\'s lock alone');
  } finally {
    first.release();
  }
});

test("a process we may not signal still counts as running, and is known to be another user's", () => {
  // pid 1 always exists; for a user without the rights to signal it, kill(…, 0) fails with EPERM instead.
  const dir = tempDir();
  writeLock(dir, { pid: 1, startedAt: 1 });
  assert.throws(
    () => acquireDataDirLock(dir),
    (err: unknown) => {
      assert.ok(err instanceof DataDirLockedError);
      assert.equal(err.otherUser, true);
      // No dashboard of this user's to stop: most likely the file was left behind (A16a), as password:reset says too.
      assert.equal(
        err.message,
        `Another process holds ${lockPath(dir)}. If no dashboard is running, delete that file and try again.`,
      );
      return true;
    },
  );
  assert.equal(readLock(dir).pid, 1);
});

test('a lock left by a dead process is taken over', () => {
  const dir = tempDir();
  writeLock(dir, { pid: deadPid(), startedAt: 1 });
  const lock = acquireDataDirLock(dir);
  assert.equal(readLock(dir).pid, process.pid);
  lock.release();
  assert.equal(existsSync(lockPath(dir)), false);
});

test('a lock file that is empty, garbled or has no usable pid is replaced', () => {
  // A pid of 0 or below would address a whole process group, never a single server: it must not read as alive.
  for (const content of ['', '{"pid":', 'null', '[]', { pid: 0 }, { pid: -1 }, { pid: '1' }, { pid: 1.5 }, {}]) {
    const dir = tempDir();
    writeLock(dir, content);
    const lock = acquireDataDirLock(dir);
    assert.equal(readLock(dir).pid, process.pid, JSON.stringify(content));
    lock.release();
  }
});

test('release is idempotent, and a released lock cannot remove a later one', () => {
  const dir = tempDir();
  const first = acquireDataDirLock(dir);
  first.release();
  first.release();
  const second = acquireDataDirLock(dir);
  first.release(); // same pid, but this handle already let go
  assert.equal(readLock(dir).pid, process.pid);
  second.release();
  assert.equal(existsSync(lockPath(dir)), false);
});

test('release removes the file only while it still holds this pid', () => {
  const dir = tempDir();
  const lock = acquireDataDirLock(dir);
  writeLock(dir, { pid: process.pid + 1, startedAt: 1 }); // someone else's lock now
  lock.release();
  assert.equal(readLock(dir).pid, process.pid + 1);
});

test('release does not fail when the lock file has already gone', () => {
  const dir = tempDir();
  const lock = acquireDataDirLock(dir);
  rmSync(lockPath(dir));
  assert.doesNotThrow(() => lock.release());
});

test('the lock names the machine that holds it', () => {
  const dir = tempDir();
  const lock = acquireDataDirLock(dir, 'this-mac');
  assert.equal((readLock(dir) as { host?: string }).host, 'this-mac');
  lock.release();
});

test("another machine's lock is held even when its pid means nothing here, and says how to stop it", () => {
  // The computer and the dashboard's Docker container share the library but cannot see each other's processes.
  const dir = tempDir();
  writeLock(dir, { pid: deadPid(), startedAt: 1, host: 'postshelf-docker' });
  assert.throws(
    () => acquireDataDirLock(dir, 'this-mac'),
    (err: unknown) => {
      assert.ok(err instanceof DataDirLockedError);
      assert.equal(err.host, 'postshelf-docker');
      assert.equal(
        err.message,
        `A dashboard on "postshelf-docker" (another machine, or a Docker container) is using ${dir}. Stop it first ` +
          `(for Docker: docker compose down). If none is running, delete ${lockPath(dir)} and try again.`,
      );
      return true;
    },
  );
  assert.equal((readLock(dir) as { host?: string }).host, 'postshelf-docker', 'the holder\'s lock is left alone');
});

test("this machine's lock left by a dead process is still taken over", () => {
  const dir = tempDir();
  writeLock(dir, { pid: deadPid(), startedAt: 1, host: 'this-mac' });
  const lock = acquireDataDirLock(dir, 'this-mac');
  assert.equal(readLock(dir).pid, process.pid);
  lock.release();
});

test('a lock naming this pid from before this process started is stale, as a restarted container leaves one', () => {
  // A container's server gets the same pid on every start; one killed without releasing must not block the next.
  const dir = tempDir();
  writeLock(dir, { pid: process.pid, startedAt: performance.timeOrigin - 60_000, host: 'this-mac' });
  const lock = acquireDataDirLock(dir, 'this-mac');
  assert.ok(readLock(dir).startedAt >= performance.timeOrigin);
  lock.release();
});
