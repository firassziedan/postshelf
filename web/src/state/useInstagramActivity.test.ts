import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACTIVITY_EVERY_MS, createActivityPinger } from './useInstagramActivity.ts';

test('activity pings go out at most every 30 s, except the one when the viewer opens', () => {
  let now = 1_000_000;
  let sent = 0;
  const pinger = createActivityPinger(() => (sent += 1), () => now);
  pinger.ping(true);
  assert.equal(sent, 1);
  for (let i = 0; i < 50; i++) {
    now += 500; // key and pointer input, or a playing video, every half second for 25 s
    pinger.ping();
  }
  assert.equal(sent, 1);
  now += ACTIVITY_EVERY_MS - 25_000;
  pinger.ping();
  assert.equal(sent, 2, '30 s after the last one');
  pinger.ping(true);
  assert.equal(sent, 3, 'a forced ping is never held back');
});
