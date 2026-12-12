import type { Database } from 'node:sqlite';
import type { IgRequestEntry, InstagramStatus } from '../../../shared/instagram.ts';
import { createBridgeHub } from '../bridge/hub.ts';
import type { BridgeHub } from '../bridge/hub.ts';
import type { AppConfig } from '../config.ts';
import { createServerEvents } from '../http/events.ts';
import type { ServerEvents } from '../http/events.ts';
import { createInstagramApi } from './api.ts';
import type { InstagramApi } from './api.ts';
import { systemClock } from './clock.ts';
import type { Clock } from './clock.ts';
import { createMediaRefresher } from './enrich.ts';
import type { MediaRefresher } from './enrich.ts';
import { createPacer } from './pacer.ts';
import type { Pacer } from './pacer.ts';
import { recentRequests } from './requestLog.ts';
import { createSync } from './sync.ts';
import type { Sync } from './sync.ts';

/** The shortest time between two `instagram` events: the pacer reports every activity ping, at most 4 a second go out. */
export const STATUS_PUSH_INTERVAL_MS = 250;

export type InstagramService = {
  hub: BridgeHub;
  pacer: Pacer;
  /** Instagram's endpoints, over the pacer: the only way the refresh and the sync ask Instagram anything. */
  api: InstagramApi;
  /** Asks Instagram about one post again and saves its thumbnail (see `MediaRefresher`). */
  refreshMedia: MediaRefresher['refreshMedia'];
  /** The saved-posts sync: it runs only once the user has turned it on, and goes on by itself from then on (P13). */
  sync: Sync;
  status(): InstagramStatus;
  events: ServerEvents;
  /** The service's time: the pacer's and the bridge's. */
  clock: Clock;
  /** The newest `limit` rows of the activity log, newest first. */
  recentRequests(limit: number): IgRequestEntry[];
  /** Stops the sync, the pacer and the bridge: every job is rejected and no timer is left. */
  close(): void;
};

type ServiceDeps = { db: Database; config: AppConfig; clock?: Clock; random?: () => number };

/**
 * Instagram for the whole app: the pacer, sending its requests through the bridge hub, which stops the pacer on a
 * wrong account and wakes it when the extension is back. Each change of either is published as an `instagram` event:
 * the first at once, then at most one every `STATUS_PUSH_INTERVAL_MS`, always with the latest status. The API adapter
 * and the media refresh sit on top of the pacer, and the refresh publishes `cards` events for the posts it changed.
 * The sync follows the `instagram` events and publishes `sync` and `cards` events. A server start creates it, so a
 * sync the user turned on goes on from its stored cursor once PostShelf Bridge connects.
 */
export function createInstagramService(deps: ServiceDeps): InstagramService {
  const { db } = deps;
  const clock = deps.clock ?? systemClock;
  const events = createServerEvents();
  let closed = false;
  let lastPush = -Infinity;
  let pending: AbortController | null = null;

  const hub = createBridgeHub({
    db,
    clock,
    pacerControls: {
      hardStop: (reason) => pacer.hardStop(reason),
      wake: () => pacer.wake(),
    },
    onChange: () => changed(),
  });
  const pacer = createPacer({ db, transport: hub.transport, clock, random: deps.random, onChange: () => changed() });
  const api = createInstagramApi(pacer);
  const refresher = createMediaRefresher({
    db,
    config: deps.config,
    api,
    events,
    clock,
    userAgent: () => hub.state().userAgent,
  });

  const status = (): InstagramStatus => ({ bridge: hub.state(), pacer: pacer.status() });
  const sync = createSync({ db, config: deps.config, svc: { api, hub, events, status }, clock });

  function push(): void {
    if (closed) return;
    lastPush = clock.now();
    let data: InstagramStatus;
    try {
      data = status();
    } catch (err) {
      return console.error('Instagram: could not read the status to publish it:', err);
    }
    events.publish({ type: 'instagram', data });
  }

  function changed(): void {
    if (closed || pending !== null) return; // a push is already on its way and will carry this change
    const wait = lastPush + STATUS_PUSH_INTERVAL_MS - clock.now();
    if (wait <= 0) return push();
    const timer = new AbortController();
    pending = timer;
    const later = () => {
      pending = null;
      push();
    };
    clock.sleep(wait, timer.signal).then(later, () => {});
  }

  return {
    hub,
    pacer,
    api,
    refreshMedia: (postId, opts) => refresher.refreshMedia(postId, opts),
    sync,
    status,
    events,
    clock,
    recentRequests: (limit) => recentRequests(db, limit),
    close() {
      if (closed) return;
      closed = true;
      pending?.abort();
      pending = null;
      sync.close(); // first, so the sync writes nothing once the pacer rejects its request
      refresher.close();
      pacer.close();
      hub.close();
    },
  };
}
