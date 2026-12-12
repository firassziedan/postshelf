import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QueryClient } from '@tanstack/react-query';
import type { InstagramStatus } from '../../../shared/instagram.ts';
import { RECONNECT_FIRST_MS, RECONNECT_MAX_MS, cacheHandlers, connectServerEvents, streamHandlers } from './useServerEvents.ts';
import type { EventSourceLike } from './useServerEvents.ts';

// The live-events connection with a fake EventSource and fake timers: nothing here waits in real time.

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 2;

class FakeSource implements EventSourceLike {
  readyState = CONNECTING;
  closed = false;
  readonly url: string;
  private listeners = new Map<string, ((event: Event) => void)[]>();

  constructor(url: string) {
    this.url = url;
  }
  addEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close(): void {
    this.closed = true;
    this.readyState = CLOSED;
  }
  emit(type: string, data?: string): void {
    const event = data === undefined ? new Event(type) : new MessageEvent(type, { data });
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  /** The browser opened (or reopened) the stream. */
  open(): void {
    this.readyState = OPEN;
    this.emit('open');
  }
  /** A dropped connection the browser will retry by itself. */
  drop(): void {
    this.readyState = CONNECTING;
    this.emit('error');
  }
  /** A non-200 or non-event-stream answer: the browser gives up on this source for good. */
  giveUp(): void {
    this.readyState = CLOSED;
    this.emit('error');
  }
}

function setup() {
  const sources: FakeSource[] = [];
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let nextTimer = 1;
  const events: [string, unknown][] = [];
  let reopens = 0;
  let refusals = 0;
  const stop = connectServerEvents({
    open: (url) => {
      const source = new FakeSource(url);
      sources.push(source);
      return source;
    },
    onEvent: (type, data) => events.push([type, data]),
    onReopen: () => (reopens += 1),
    onRefused: () => (refusals += 1),
    setTimer: (fn, ms) => {
      const id = nextTimer++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimer: (id) => timers.delete(id as number),
  });
  /** Runs the one pending timer and returns how long it was set for. */
  const fire = (): number => {
    assert.equal(timers.size, 1, 'exactly one reconnect is pending');
    const [[id, { fn, ms }]] = [...timers];
    timers.delete(id);
    fn();
    return ms;
  };
  return {
    sources,
    timers,
    events,
    reopens: () => reopens,
    refusals: () => refusals,
    stop,
    fire,
    last: () => sources[sources.length - 1],
  };
}

test('one stream for /api/events; its events are handed on as parsed JSON, unreadable ones ignored', () => {
  const s = setup();
  assert.equal(s.sources.length, 1);
  assert.equal(s.last().url, '/api/events');
  s.last().open();
  s.last().emit('instagram', '{"bridge":1}');
  s.last().emit('cards', '[{"id":3}]');
  s.last().emit('sync', 'not json');
  assert.deepEqual(s.events, [
    ['instagram', { bridge: 1 }],
    ['cards', [{ id: 3 }]],
  ]);
  assert.equal(s.reopens(), 0, 'the first open is not a reconnect');
});

test('when the browser gives up on the stream, a new one is opened after a backoff', () => {
  const s = setup();
  s.last().open();
  s.last().giveUp();
  assert.equal(s.sources.length, 1, 'not at once');
  assert.equal(s.last().closed, true);
  assert.equal(s.fire(), RECONNECT_FIRST_MS);
  assert.equal(s.sources.length, 2);
  assert.equal(s.timers.size, 0);
});

test('the backoff doubles up to its cap while the server stays away, and starts over after an open', () => {
  const s = setup();
  const waits: number[] = [];
  for (let i = 0; i < 8; i++) {
    s.last().giveUp();
    waits.push(s.fire());
  }
  assert.deepEqual(waits, [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);
  assert.equal(RECONNECT_MAX_MS, 30_000);
  s.last().open();
  s.last().giveUp();
  assert.equal(s.fire(), RECONNECT_FIRST_MS);
});

test("the browser's own retry is left alone: no second stream while it is CONNECTING", () => {
  const s = setup();
  s.last().open();
  s.last().drop();
  s.last().drop();
  assert.equal(s.sources.length, 1);
  assert.equal(s.timers.size, 0);
  assert.equal(s.last().closed, false);
});

test('every reopen after the first one, by the browser or by a new stream, counts as a reconnect', () => {
  const s = setup();
  s.last().open();
  s.last().drop();
  s.last().open(); // the browser's own retry worked
  assert.equal(s.reopens(), 1);
  s.last().giveUp();
  s.fire();
  assert.equal(s.reopens(), 1, 'not before the new stream is open');
  s.last().open();
  assert.equal(s.reopens(), 2);
});

test('a stream that never opened is retried too, and its first open is not a reconnect', () => {
  const s = setup();
  s.last().giveUp(); // the server was down when the page loaded
  s.fire();
  s.last().open();
  assert.equal(s.reopens(), 0);
});

test('stopping closes the stream and the pending reconnect, and nothing reopens afterwards', () => {
  const s = setup();
  s.last().open();
  s.stop();
  assert.equal(s.last().closed, true);

  const t = setup();
  t.last().giveUp();
  assert.equal(t.timers.size, 1);
  t.stop();
  assert.equal(t.timers.size, 0, 'the pending reconnect is cleared');
  t.last().emit('error'); // a late event from the closed stream
  assert.equal(t.sources.length, 1);
  assert.equal(t.timers.size, 0);
});

test('a stream the browser gave up on asks for the lock status again; one it is still retrying does not', () => {
  const s = setup();
  s.last().open();
  // The server ended the stream (A13: a new password, the lock turned on): the browser reconnects by itself, later,
  // with the cookie it holds by then, so a check now could race the new cookie.
  s.last().drop();
  assert.equal(s.refusals(), 0);
  s.last().giveUp(); // the reconnect was refused: a 401 once the dashboard is locked
  assert.equal(s.refusals(), 1);
  s.fire();
  s.last().giveUp();
  assert.equal(s.refusals(), 2, 'each refused stream asks once');
  s.last().emit('error'); // a late event from the closed stream
  s.stop();
  assert.equal(s.refusals(), 2);
});

test('events from a stream that was replaced are ignored', () => {
  const s = setup();
  const first = s.last();
  first.giveUp();
  s.fire();
  first.emit('instagram', '{"old":true}');
  first.emit('open');
  first.emit('error');
  assert.deepEqual(s.events, []);
  assert.equal(s.reopens(), 0);
  assert.equal(s.refusals(), 1, 'only its own refusal, before it was replaced');
  assert.equal(s.timers.size, 0);
});

test('the cache: events replace the statuses, and a reconnect invalidates Instagram and downloads', () => {
  const qc = new QueryClient();
  const status = { bridge: {}, pacer: {} } as unknown as InstagramStatus;
  qc.setQueryData(['instagram', 'status'], status);
  qc.setQueryData(['instagram', 'sync'], { state: 'idle' });
  qc.setQueryData(['downloads'], { queued: 0 });
  qc.setQueryData(['counts'], { total: 1 });
  const { onEvent, onReopen } = cacheHandlers(qc);

  onEvent('sync', { state: 'running' });
  assert.deepEqual(qc.getQueryData(['instagram', 'sync']), { state: 'running' });
  onEvent('unknown', { x: 1 });

  onReopen();
  assert.equal(qc.getQueryState(['instagram', 'status'])?.isInvalidated, true);
  assert.equal(qc.getQueryState(['instagram', 'sync'])?.isInvalidated, true);
  assert.equal(qc.getQueryState(['downloads'])?.isInvalidated, true);
  assert.equal(qc.getQueryState(['counts'])?.isInvalidated, false, 'the library is not refetched');
  qc.clear();
});

test('a sync that has added posts refreshes the sidebar numbers and the profiles, not the lists', () => {
  const qc = new QueryClient();
  qc.setQueryData(['instagram', 'sync'], { state: 'running', added: 2 });
  for (const key of [['counts'], ['counts', 'profile', 'x'], ['profiles', 10], ['postIds']]) qc.setQueryData(key, {});
  const { onEvent } = cacheHandlers(qc);
  const stale = (key: unknown[]) => qc.getQueryState(key)?.isInvalidated;

  onEvent('sync', { state: 'running', added: 2 });
  assert.equal(stale(['counts']), false, 'nothing added since the last status');
  onEvent('sync', { state: 'running', added: 5 });
  assert.equal(stale(['counts']), true);
  assert.equal(stale(['counts', 'profile', 'x']), true);
  assert.equal(stale(['profiles', 10]), true);
  assert.equal(stale(['postIds']), false, 'the list on screen stays as it is');
  qc.clear();
});

test("a stream refused or opened again has the lock's status read again, and the cache is still refreshed", () => {
  const qc = new QueryClient();
  qc.setQueryData(['instagram', 'status'], { bridge: {}, pacer: {} });
  let reads = 0;
  const handlers = streamHandlers(qc, {
    refresh: async () => {
      reads += 1;
      return 'read';
    },
  });
  handlers.onEvent('sync', { state: 'running' });
  assert.equal(reads, 0, 'an event says nothing of the lock');
  handlers.onRefused();
  assert.equal(reads, 1, 'the dashboard may have locked');
  // The server ends every stream as the lock is turned on or off (A13): a page that missed the lock going off would
  // keep its mark while thumbnails are stored for good, and send no forget as it next sees the lock on (A12d).
  handlers.onReopen();
  assert.equal(reads, 2, 'the lock may have been turned on or off meanwhile');
  assert.deepEqual(qc.getQueryData(['instagram', 'sync']), { state: 'running' });
  assert.equal(qc.getQueryState(['instagram', 'status'])?.isInvalidated, true);
  qc.clear();
});
