// Stand-ins for what the extension gets from Chrome: the `chrome` APIs it uses, a WebSocket class and timers. They
// follow the real MV3 shapes (promise-returning calls, `addListener` events) and never touch the network.

/** A `chrome.*` event: listeners are added and removed, and the test dispatches. */
export function createEvent() {
  const listeners = new Set();
  return {
    listeners,
    addListener: (listener) => listeners.add(listener),
    removeListener: (listener) => listeners.delete(listener),
    hasListener: (listener) => listeners.has(listener),
    /** Calls every listener with `args` and returns what they returned. */
    dispatch: (...args) => [...listeners].map((listener) => listener(...args)),
  };
}

/** A `chrome.storage` area over a Map. `onChanged` fires only for keys whose value really changed, as in Chrome. */
function createStorageArea(name, onChanged) {
  const values = new Map();
  const keysOf = (keys) => (keys === null || keys === undefined ? [...values.keys()] : Array.isArray(keys) ? keys : [keys]);
  const notify = (changes) => {
    if (Object.keys(changes).length > 0) onChanged.dispatch(changes, name);
  };
  return {
    values,
    async get(keys) {
      const out = {};
      for (const key of keysOf(keys)) if (values.has(key)) out[key] = structuredClone(values.get(key));
      return out;
    },
    async set(items) {
      const changes = {};
      for (const [key, value] of Object.entries(items)) {
        const old = values.get(key);
        if (values.has(key) && JSON.stringify(old) === JSON.stringify(value)) continue;
        changes[key] = values.has(key) ? { oldValue: old, newValue: value } : { newValue: value };
        values.set(key, structuredClone(value));
      }
      notify(changes);
    },
    async remove(keys) {
      const changes = {};
      for (const key of keysOf(keys))
        if (values.has(key)) {
          changes[key] = { oldValue: values.get(key) };
          values.delete(key);
        }
      notify(changes);
    },
  };
}

export const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop';

/**
 * A fake `chrome` with the APIs the extension uses. `tabs` is the browser's tab list (plain objects with `id`, `url`,
 * `status`); `execute(injection)` answers `chrome.scripting.executeScript` and may return a promise. Every call is
 * recorded in `calls`. A created tab finishes loading on the next macrotask unless `loadTabs` is false.
 */
export function createFakeChrome({ tabs = [], execute = () => undefined, loadTabs = true, createFails = false } = {}) {
  const calls = { query: [], get: [], create: [], update: [], execute: [], alarms: [] };
  const onChanged = createEvent();
  let nextTabId = 900;
  const copy = (tab) => ({ ...tab });
  const find = (id) => tabs.find((tab) => tab.id === id);
  const alarms = new Map();

  const chrome = {
    runtime: {
      id: EXTENSION_ID,
      getManifest: () => ({ manifest_version: 3, name: 'PostShelf Bridge', version: '0.2.0' }),
      getURL: (path) => `chrome-extension://${EXTENSION_ID}/${String(path).replace(/^\//, '')}`,
      onInstalled: createEvent(),
      onStartup: createEvent(),
      onMessage: createEvent(),
    },
    tabs: {
      async query(info) {
        calls.query.push(info);
        const pattern = typeof info?.url === 'string' ? info.url : null;
        const prefix = pattern?.endsWith('*') ? pattern.slice(0, -1) : pattern;
        return tabs.filter((tab) => prefix === null || String(tab.url).startsWith(prefix)).map(copy);
      },
      async get(id) {
        calls.get.push(id);
        const tab = find(id);
        if (tab === undefined) throw new Error(`No tab with id: ${id}.`);
        return copy(tab);
      },
      async create(props) {
        calls.create.push(props);
        if (createFails) throw new Error('No current window');
        const tab = { id: nextTabId++, url: props.url, status: 'loading', pinned: props.pinned, active: props.active };
        tabs.push(tab);
        if (loadTabs) setTimeout(() => finishLoading(tab.id));
        return copy(tab);
      },
      async update(id, props) {
        calls.update.push([id, props]);
        const tab = find(id);
        if (tab === undefined) throw new Error(`No tab with id: ${id}.`);
        Object.assign(tab, props);
        return copy(tab);
      },
      onUpdated: createEvent(),
      onRemoved: createEvent(),
    },
    scripting: {
      async executeScript(injection) {
        calls.execute.push(injection);
        if (find(injection?.target?.tabId) === undefined) throw new Error(`No tab with id: ${injection?.target?.tabId}`);
        return [{ documentId: 'doc-1', frameId: 0, result: await execute(injection) }];
      },
    },
    storage: {
      local: createStorageArea('local', onChanged),
      session: createStorageArea('session', onChanged),
      onChanged,
    },
    alarms: {
      async create(name, info) {
        calls.alarms.push([name, info]);
        alarms.set(name, { name, periodInMinutes: info.periodInMinutes, scheduledTime: Date.now() + 60_000 });
      },
      async get(name) {
        return alarms.get(name);
      },
      onAlarm: createEvent(),
    },
  };

  /** The tab finished loading: Chrome's `onUpdated` with `changeInfo.status === 'complete'`. */
  function finishLoading(id) {
    const tab = find(id);
    if (tab === undefined) return;
    tab.status = 'complete';
    chrome.tabs.onUpdated.dispatch(id, { status: 'complete' }, copy(tab));
  }

  return { chrome, tabs, calls, finishLoading };
}

/** A WebSocket class whose instances the test drives: `open()`, `receive(message)`, `serverClose(code)`. */
export function createFakeSocketClass() {
  const instances = [];
  class FakeSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(url, protocols) {
      this.url = url;
      this.protocols = protocols;
      this.readyState = 0;
      this.frames = [];
      this.closedWith = null;
      this.listeners = new Map();
      instances.push(this);
    }

    addEventListener(type, listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(listener);
    }

    removeEventListener(type, listener) {
      this.listeners.get(type)?.delete(listener);
    }

    send(data) {
      if (this.readyState !== 1) throw new Error('send() on a socket that is not open');
      this.frames.push(data);
    }

    close(code = 1000, reason = '') {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.closedWith = { code, reason };
      this.emit('close', { code, reason, wasClean: true });
    }

    /** Every message sent so far, parsed. */
    get sent() {
      return this.frames.map((frame) => JSON.parse(frame));
    }

    emit(type, event) {
      for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
    }

    open() {
      this.readyState = 1;
      this.emit('open', {});
    }

    receive(message) {
      this.emit('message', { data: typeof message === 'string' ? message : JSON.stringify(message) });
    }

    receiveBinary(bytes) {
      this.emit('message', { data: bytes });
    }

    /** The server (or the network) ended the connection; an upgrade refusal looks like an error and then 1006. */
    serverClose(code) {
      if (code === 1006) this.emit('error', {});
      this.readyState = 3;
      this.emit('close', { code, reason: '', wasClean: code !== 1006 });
    }
  }
  return { FakeSocket, instances };
}

/** `setTimer`/`clearTimer` over a list the test fires by hand. */
export function createFakeTimers() {
  const pending = new Map();
  let nextId = 1;
  return {
    setTimer(fn, ms) {
      const id = nextId++;
      pending.set(id, { fn, ms });
      return id;
    },
    clearTimer(id) {
      pending.delete(id);
    },
    /** The delays of the timers waiting now, in the order they were set. */
    delays: () => [...pending.values()].map((timer) => timer.ms),
    /** Runs (and removes) every timer waiting with this delay. Returns how many ran. */
    fire(ms) {
      const due = [...pending.entries()].filter(([, timer]) => timer.ms === ms);
      for (const [id] of due) pending.delete(id);
      for (const [, timer] of due) timer.fn();
      return due.length;
    },
  };
}

/** Lets pending promise callbacks and immediate-queued work run. */
export async function flush(rounds = 5) {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setImmediate(resolve));
}

const originals = new WeakMap();

/** Replaces a global for one test (as often as it likes) and puts the original back once the test ends. */
export function stubGlobal(t, name, value) {
  let saved = originals.get(t);
  if (saved === undefined) {
    saved = new Map();
    originals.set(t, saved);
    t.after(() => {
      for (const [key, original] of saved) {
        if (original === undefined) delete globalThis[key];
        else Object.defineProperty(globalThis, key, original);
      }
    });
  }
  if (!saved.has(name)) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true, enumerable: true });
}

/** A promise and the function that resolves it. */
export function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}
