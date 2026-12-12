import { execFile } from 'node:child_process';

// Whether FileVault encrypts this computer's disk (A15), for Settings: the lock protects the dashboard, FileVault the files.

export type FileVaultState = 'on' | 'off' | 'unknown';

/**
 * What `fdesetup status` printed, read strictly: exactly "FileVault is On." or "FileVault is Off.". Anything else (an
 * encryption still in progress, a change waiting for a restart, no output) is unknown, so Settings never claims more.
 */
export function readFdesetupStatus(stdout: string): FileVaultState {
  const text = stdout.trim();
  if (text === 'FileVault is On.') return 'on';
  if (text === 'FileVault is Off.') return 'off';
  return 'unknown';
}

/** Runs `fdesetup status` for at most 3 s: what it printed, or null when it failed (not macOS, say). */
function runFdesetup(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('/usr/bin/fdesetup', ['status'], { timeout: 3000 }, (err, stdout) => resolve(err ? null : stdout));
  });
}

/** FileVault's state, asked the first time it is wanted and remembered from then on. `run` is replaced in tests. */
export function createFileVaultCheck(run: () => Promise<string | null> = runFdesetup): () => Promise<FileVaultState> {
  let answer: Promise<FileVaultState> | undefined;
  return () =>
    (answer ??= run().then(
      (stdout) => (stdout === null ? 'unknown' : readFdesetupStatus(stdout)),
      () => 'unknown' as const,
    ));
}
