import './testTsx.ts';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { AuthStatus } from '../../../shared/auth.ts';
import type { AuthView, ReadOutcome } from '../api/auth.ts';
import { resetAuthHarness, started, unreachable } from '../api/authHarness.ts';
import { fakeServer, flush } from '../api/testHarness.ts';
import type { Answer, CheckState, Checked } from './LockScreen.tsx';

// A press of Check again on the phone's lock screen, from the button to the status region (L12): it says it is
// checking first, then gives its answer with the view its read left, which is what the region shows it beside, and
// only the latest press answers. Beside lockUi.test.ts, which tests the answers and the region on their own.

afterEach(resetAuthHarness);

const { checkStep, MacOnlyStatus, pressCheckAgain } = await import('./LockScreen.tsx');

const shut: AuthStatus = { enabled: true, unlocked: false };
const error = 'Cannot reach the dashboard server. Is it running?';
const STILL = {
  unreachable: "Still can't reach the server.",
  on: 'The password lock is still on. Turn it off in Settings on the computer, then check again.',
};

type Lock = Parameters<typeof pressCheckAgain>[0];
/** Where Check again is before any press. */
const idle: CheckState = { checking: false, answer: null };

/** A lock that shows `before`, and once its read has ended as `outcome`, a new view with `after` (as auth.ts makes). */
function reading(outcome: ReadOutcome, before: Partial<AuthView>, after: Partial<AuthView> = {}): Lock {
  let view: AuthView = { status: null, veiled: false, error: null, logoutOwed: false, ...before };
  return {
    getSnapshot: () => view,
    refresh: async () => {
      view = { ...view, ...after };
      return outcome;
    },
  };
}

/** One press, from a page whose presses so far are `presses`: what it reported, in order. */
async function press(auth: Lock, presses = { current: 0 }): Promise<Checked[]> {
  const reported: Checked[] = [];
  await pressCheckAgain(auth, presses, (checked) => reported.push(checked));
  return reported;
}

/** What the region says, as the page shows it after the press: beside the view the page then holds. */
const region = (auth: Lock, answer: Answer | null) =>
  renderToString(createElement(MacOnlyStatus, { view: auth.getSnapshot(), answer }));

/** The answer a press reported last, which is not 'checking'. */
function answerOf(reported: Checked[]): Answer | null {
  const last = reported.at(-1);
  assert.notEqual(last, 'checking');
  return last === 'checking' || last === undefined ? null : last;
}

test('a press of Check again says it is checking first, then answers with the view its read left, which the region shows (L12)', async () => {
  for (const [auth, text] of [
    [reading('failed', { status: shut, error }, { error }), STILL.unreachable],
    [reading('read', { status: shut, error }, { error: null }), STILL.on],
  ] as const) {
    const before = auth.getSnapshot();
    const reported = await press(auth, { current: 4 });
    assert.equal(reported[0], 'checking', 'first: the button turns busy, and what the region says stays');
    assert.equal(reported.length, 2);
    const answer = answerOf(reported);
    assert.ok(answer !== null);
    assert.equal(answer.text, text);
    assert.equal(answer.press, 5, 'numbered after the presses before it');
    assert.equal(answer.view, auth.getSnapshot(), 'the view the read left, the one the page shows next');
    assert.notEqual(answer.view, before, 'not the one the page showed when pressed');
    assert.ok(region(auth, answer).includes(text.replace("'", '&#x27;')), text);
    const after = reported.reduce(checkStep, idle);
    assert.deepEqual(after, { checking: false, answer }, 'then the button is no longer busy');
  }
  // A first failure has no answer of its own: the read's error says it, in the region.
  const first = reading('failed', { status: shut }, { error });
  const reported = await press(first);
  assert.deepEqual(reported, ['checking', null]);
  assert.match(region(first, null), /<p[^>]*>Cannot reach the dashboard server/);
});

test('a press of Check again with the page\'s real lock: the server still out of reach, then the lock still on (L12)', async () => {
  const { auth } = await started(shut);
  unreachable();
  assert.deepEqual(await press(auth), ['checking', null], 'a first failure: its error says it');
  assert.equal(auth.getSnapshot().error, error);
  const presses = { current: 1 };
  const out = answerOf(await press(auth, presses));
  assert.ok(out !== null);
  assert.equal(out.text, STILL.unreachable);
  assert.ok(region(auth, out).includes('Still can&#x27;t reach the server.'), 'shown beside the view it left');

  const server = fakeServer(); // the server can be reached again
  const still = press(auth, presses);
  await flush();
  server.waiting('GET', '/api/auth/status').respond(200, shut);
  const on = answerOf(await still);
  assert.ok(on !== null);
  assert.equal(on.view, auth.getSnapshot());
  assert.ok(region(auth, on).includes(STILL.on), 'the lock still on');
  assert.notEqual(on.press, out.press);
});

test('a press of Check again that a later press overtook says only that it is checking: the later one answers (L12)', async () => {
  const ends: ((outcome: ReadOutcome) => void)[] = [];
  const view: AuthView = { status: shut, veiled: false, error: null, logoutOwed: false };
  const slow: Lock = { getSnapshot: () => view, refresh: () => new Promise((end) => ends.push(end)) };
  const presses = { current: 0 };
  const first: Checked[] = [];
  const second: Checked[] = [];
  const one = pressCheckAgain(slow, presses, (checked) => first.push(checked));
  const two = pressCheckAgain(slow, presses, (checked) => second.push(checked));
  ends[0]('read');
  await one;
  assert.deepEqual(first, ['checking'], 'overtaken');
  ends[1]('read');
  await two;
  assert.deepEqual(second, ['checking', { text: STILL.on, view, press: 2 }]);
  const all = [first[0], second[0], second[1]].reduce(checkStep, idle);
  assert.deepEqual(all, { checking: false, answer: second[1] }, 'then the button is no longer busy');
});
