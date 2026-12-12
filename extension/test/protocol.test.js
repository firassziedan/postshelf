import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BRIDGE_PROTOCOL,
  CLOSE_NO_HELLO,
  CLOSE_REPLACED,
  CLOSE_UNPAIRED,
  isAllowedJobPath,
  JOB_PATH_PATTERN,
  parseServerMessage,
} from '../lib/protocol.js';

test('the job allow-list takes saved-feed pages and post info', () => {
  for (const path of [
    '/api/v1/feed/saved/posts/?count=50',
    '/api/v1/feed/saved/posts/?count=50&max_id=QVFE%2Babc',
    '/api/v1/feed/saved/posts/',
    '/api/v1/media/3544444444444444444/info/',
  ])
    assert.equal(isAllowedJobPath(path), true, path);
});

test('the job allow-list refuses writes, other pages, other hosts and tricks', () => {
  for (const path of [
    '/api/v1/web/save/1/',
    '/api/v1/web/likes/1/like/',
    '/accounts/edit/',
    'https://evil.com/api/v1/feed/saved/posts/',
    '//evil.com/api/v1/feed/saved/posts/',
    '/api/v1/feed/saved/posts/../../x',
    '/api/v1/feed/saved/posts/#x',
    '/api/v1/feed/saved/posts/?a=<script>',
    ' /api/v1/feed/saved/posts/',
    '/api/v1/media/abc/info/',
    '/api/v1/media/1/info',
    '/API/v1/media/1/info/',
    `/api/v1/feed/saved/posts/?${'a'.repeat(5000)}`,
    '',
  ])
    assert.equal(isAllowedJobPath(path), false, path);
  for (const value of [null, undefined, 42, {}, ['/api/v1/feed/saved/posts/']]) assert.equal(isAllowedJobPath(value), false);
});

test('the protocol name and close codes are the bridge v1 ones', () => {
  assert.equal(BRIDGE_PROTOCOL, 'ig-bridge.v1');
  assert.equal(JOB_PATH_PATTERN.flags, '');
  assert.deepEqual([CLOSE_REPLACED, CLOSE_NO_HELLO, CLOSE_UNPAIRED], [4000, 4001, 4002]);
});

test('server messages are read strictly: only welcome, job, ping and pong', () => {
  const job = { type: 'job', id: 'e3b0c442-98fc-1c14-9afb-f4c8996fb924', path: '/api/v1/media/1/info/' };
  for (const message of [{ type: 'welcome' }, job, { type: 'ping' }, { type: 'pong' }])
    assert.deepEqual(parseServerMessage(JSON.stringify(message)), message);
  // A job for a path off the allow-list is still read, so that it can be answered with a refusal.
  const write = { type: 'job', id: 'j2', path: '/api/v1/web/save/1/' };
  assert.deepEqual(parseServerMessage(JSON.stringify(write)), write);

  const refused = [
    { type: 'hello', version: '1', igUserId: null, userAgent: '', tabReady: false },
    { type: 'result', id: 'j', error: 'failed', message: '' },
    { type: 'status', igUserId: null, tabReady: false },
    { type: 'welcome', extra: 1 },
    { type: 'ping', id: 1 },
    { type: 'PING' },
    { ...job, id: '' },
    { ...job, id: 'x'.repeat(65) },
    { ...job, id: 7 },
    { type: 'job', id: 'j' },
    { ...job, path: 5 },
    { ...job, extra: true },
    ['ping'],
    null,
    'ping',
    42,
  ];
  for (const message of refused) assert.equal(parseServerMessage(JSON.stringify(message)), null, JSON.stringify(message));
  for (const raw of ['not json', '', '{"type":"welcome"', undefined, null, new ArrayBuffer(4)])
    assert.equal(parseServerMessage(raw), null, String(raw));
});
