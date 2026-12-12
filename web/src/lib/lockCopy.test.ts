import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../api/client.ts';
import {
  NEW_PASSWORD_HINT,
  UNSAVED_NOTES_WHILE_LOCKED,
  fileVaultLine,
  newPasswordCheck,
  notesDeletedByLock,
  refusalMessage,
  refusalTies,
  retryAtOf,
  tryAgainIn,
  unsavedNotesOnLock,
} from './lockCopy.ts';

const NOW = 1_800_000_000_000;

const tooMany = (retryAt?: number) => {
  const error = new ApiError(429, 'TOO_MANY_ATTEMPTS', 'Too many wrong tries. Try again later.');
  if (retryAt !== undefined) error.retryAt = retryAt;
  return error;
};

test('the wait reads as minutes and seconds, rounded up so it only reads 0:00 once it is over', () => {
  assert.equal(tryAgainIn(NOW + 90_000, NOW), '1:30');
  assert.equal(tryAgainIn(NOW + 30_000, NOW), '0:30');
  assert.equal(tryAgainIn(NOW + 1, NOW), '0:01');
  assert.equal(tryAgainIn(NOW + 15 * 60_000, NOW), '15:00', "the throttle's ceiling");
  assert.equal(tryAgainIn(NOW, NOW), '0:00');
  assert.equal(tryAgainIn(NOW - 5000, NOW), '0:00');
});

test('a refused password says why, in the lock screen\'s words, with the wait apart', () => {
  const line = (error: unknown) => {
    const message = refusalMessage(error, NOW);
    return message === null ? null : [message.text, message.wait].filter((part) => part !== null).join(' ');
  };
  assert.equal(line(null), null);
  assert.equal(line(new ApiError(401, 'BAD_PASSWORD', 'whatever the server said')), "That password isn't right.");
  assert.equal(line(tooMany(NOW + 61_000)), 'Too many wrong tries. Try again in 1:01.');
  assert.deepEqual(refusalMessage(tooMany(NOW + 61_000), NOW), { text: 'Too many wrong tries.', wait: 'Try again in 1:01.' });
  assert.equal(line(tooMany(NOW)), null, 'once the wait is over there is nothing to say');
  assert.equal(line(tooMany()), 'Too many wrong tries. Try again later.', "no time sent: the server's words");
  assert.equal(line(new ApiError(400, 'WEAK_PASSWORD', 'Use more different characters.')), 'Use more different characters.');
  assert.equal(line(new ApiError(502, 'HTTP_ERROR', 'Bad Gateway')), 'Cannot reach the dashboard server. Is it running?');
});

test('the wait is read from a refusal for too many tries only', () => {
  assert.equal(retryAtOf(tooMany(NOW + 1000)), NOW + 1000);
  assert.equal(retryAtOf(tooMany()), null);
  assert.equal(retryAtOf(new ApiError(401, 'BAD_PASSWORD', 'no')), null);
  assert.equal(retryAtOf(null), null);
});

test('a new password is checked as it is typed: the policy first, then the confirmation', () => {
  const HINT = 'Use at least 15 characters. A short phrase is easiest to remember.';
  assert.equal(NEW_PASSWORD_HINT, HINT);
  assert.deepEqual(newPasswordCheck('', ''), { ok: false, hint: HINT, refused: false, mismatch: null }, 'nothing typed: the hint');
  assert.deepEqual(newPasswordCheck('short one', ''), { ok: false, hint: HINT, refused: true, mismatch: null });
  assert.deepEqual(newPasswordCheck('saved posts dashboard', 'saved posts dashboard'), {
    ok: false,
    hint: 'This password is too easy to guess. Try a phrase of your own.',
    refused: true,
    mismatch: null,
  });
  const phrase = 'the kettle sings at dawn';
  assert.deepEqual(newPasswordCheck(phrase, ''), { ok: false, hint: null, refused: false, mismatch: null }, 'not confirmed yet');
  assert.deepEqual(newPasswordCheck(phrase, 'the kettle sings'), { ok: false, hint: null, refused: false, mismatch: "The passwords don't match." });
  assert.deepEqual(newPasswordCheck(phrase, phrase), { ok: true, hint: null, refused: false, mismatch: null });
  // The server compares passwords after NFKC (A4): the same phrase typed with Arabic presentation forms matches.
  assert.deepEqual(newPasswordCheck('كلمة سر طويلة جدا', 'ﻛﻠﻤﺔ ﺳﺮ ﻃﻮﻳﻠﺔ ﺟﺪا'), { ok: true, hint: null, refused: false, mismatch: null });
});

test('what is merely unfinished is not called wrong while it is typed, only once its field is left', () => {
  const typing = { next: false, confirm: false };
  // Too short while typing: the same words as the hint, neutral, the field not marked.
  assert.deepEqual(newPasswordCheck('k', '', typing), { ok: false, hint: NEW_PASSWORD_HINT, refused: false, mismatch: null });
  assert.deepEqual(newPasswordCheck('k', '', { next: true, confirm: false }).refused, true, 'left too short: now it is refused');
  // The other refusals are not a matter of finishing: they show at once.
  assert.equal(newPasswordCheck('qwertyuiopasdfghj', '', typing).refused, true);

  // The confirmation, typed after a 24-character phrase: different only once it is as long, or its field is left.
  const phrase = 'the kettle sings at dawn';
  assert.equal(newPasswordCheck(phrase, 'the kettle', typing).mismatch, null, 'still typing it');
  assert.equal(newPasswordCheck(phrase, 'the kettle sings at dusk', typing).mismatch, "The passwords don't match.", 'as long: done');
  assert.equal(newPasswordCheck(phrase, 'the kettle', { next: false, confirm: true }).mismatch, "The passwords don't match.", 'left');
  assert.equal(newPasswordCheck(phrase, 'the kettle', typing).ok, false, 'and it is never ok before it matches');
});

test('a field is tied to its refusal while something is said, and marked only when its password is refused', () => {
  assert.deepEqual(refusalTies(null, NOW, 'lock-refusal'), { invalid: false });
  assert.deepEqual(refusalTies(new ApiError(401, 'BAD_PASSWORD', 'no'), NOW, 'lock-refusal'), {
    describedBy: 'lock-refusal-text',
    invalid: true,
  });
  assert.deepEqual(refusalTies(tooMany(NOW + 61_000), NOW, 'lock-refusal'), {
    describedBy: 'lock-refusal-text lock-refusal-wait',
    invalid: true,
  });
  assert.deepEqual(refusalTies(tooMany(NOW), NOW, 'lock-refusal'), { invalid: false }, 'the wait is over: nothing said, nothing marked');
  assert.deepEqual(refusalTies(new ApiError(502, 'HTTP_ERROR', 'Bad Gateway'), NOW, 'lock-refusal'), {
    describedBy: 'lock-refusal-text',
    invalid: false,
  }, 'the server not reached says why, but the password is not wrong');
  assert.deepEqual(refusalTies(new Error('The password is right, but this browser did not keep the session.'), NOW, 'x'), {
    describedBy: 'x-text',
    invalid: false,
  });
});

test('the FileVault line says what the server found, and what to do when it is off', () => {
  assert.equal(fileVaultLine('on'), 'Disk encryption (FileVault): On');
  assert.equal(
    fileVaultLine('off'),
    "Disk encryption (FileVault): Off. Turn it on in System Settings → Privacy & Security → FileVault; until then anyone with this computer's disk can read your library.",
  );
  assert.equal(fileVaultLine('unknown'), 'Disk encryption (FileVault): Unknown');
  assert.equal(fileVaultLine(undefined), 'Disk encryption (FileVault): Unknown');
});

test('turning the lock on says first that it deletes the notes kept because their save failed, and how many', () => {
  assert.equal(unsavedNotesOnLock(0), null);
  assert.equal(
    unsavedNotesOnLock(1),
    "A note that couldn't be saved is kept in this browser, where anyone at it can read it. Turning the lock on deletes it.",
  );
  assert.equal(
    unsavedNotesOnLock(3),
    "3 notes that couldn't be saved are kept in this browser, where anyone at it can read them. Turning the lock on deletes them.",
  );
  assert.equal(
    UNSAVED_NOTES_WHILE_LOCKED,
    "While the lock is on, a note that couldn't be saved is kept only until this page is closed or locks, never on disk.",
  );
});

test('a browser whose unsaved notes the lock deleted is told how many as its app opens', () => {
  assert.equal(notesDeletedByLock(1), '1 unsaved note kept in this browser was deleted when the password lock turned on.');
  assert.equal(notesDeletedByLock(2), '2 unsaved notes kept in this browser were deleted when the password lock turned on.');
});
