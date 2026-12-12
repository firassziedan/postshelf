import { igFetch, igUserIdOnly } from './igFetch.js';
import { accountOf, isAllowedJobPath, readAnswer } from './protocol.js';

// Runs the server's jobs in an instagram.com tab, one at a time. PostShelf Bridge uses a tab that is already open when it
// can, preferring the pinned one it opened itself, and opens that pinned background tab only when a job needs it.

/** The tabs PostShelf Bridge may run in (it has host permission for these and nothing else on Instagram). */
export const INSTAGRAM_TABS = 'https://www.instagram.com/*';
const INSTAGRAM_HOME = 'https://www.instagram.com/';
/** Where the id of the tab PostShelf Bridge opened is kept (session storage: forgotten when Chrome quits, as the tab is). */
const OPENED_TAB_KEY = 'igTabId';
/** A look at the tab for the hello must leave the server time to receive it (it waits 5 s). */
const PEEK_TIMEOUT_MS = 3000;

const REFUSED = 'PostShelf Bridge only runs saved-feed and post-info requests.';
const NO_TAB = 'PostShelf Bridge could not open an Instagram tab.';
const TIMED_OUT = 'Instagram did not answer in time.';
const NOT_RUN = 'PostShelf Bridge could not run the request in the Instagram tab.';
const UNREADABLE = 'The Instagram tab gave an answer PostShelf Bridge could not read.';

class TimedOut extends Error {}

/** Settles as `promise` does, or rejects with `TimedOut` once `ms` have passed. */
function within(promise, ms) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new TimedOut()), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

const ignore = () => {};

/**
 * @param {{ chrome: typeof globalThis.chrome, timeoutMs?: number }} deps `timeoutMs` bounds both the wait for a new
 *   tab to load and the request itself.
 */
export function createJobRunner({ chrome, timeoutMs = 30_000 }) {
  let queue = Promise.resolve();

  async function openedTabId() {
    try {
      const { [OPENED_TAB_KEY]: id } = await chrome.storage.session.get(OPENED_TAB_KEY);
      return Number.isInteger(id) ? id : null;
    } catch {
      return null;
    }
  }

  /** The loaded instagram.com tab to use (the one PostShelf Bridge opened first), and PostShelf Bridge's own tab if it is loading. */
  async function locateTabs() {
    const [tabs, opened] = await Promise.all([chrome.tabs.query({ url: INSTAGRAM_TABS }), openedTabId()]);
    const live = tabs.filter((tab) => Number.isInteger(tab.id) && tab.discarded !== true);
    const ready = live.filter((tab) => tab.status === 'complete');
    return {
      ready: ready.find((tab) => tab.id === opened) ?? ready[0] ?? null,
      loadingOwn: live.find((tab) => tab.id === opened && tab.status === 'loading') ?? null,
      opened,
    };
  }

  /** Keeps Chrome from discarding a tab (PostShelf Bridge's own only: the user's tabs are left as they are). */
  const keepLoaded = (tabId) => chrome.tabs.update(tabId, { autoDiscardable: false }).then(ignore, ignore);

  /** Resolves once the tab has loaded; rejects when it is closed first or takes longer than `timeoutMs`. */
  function loaded(tabId) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        chrome.tabs.onRemoved.removeListener(onRemoved);
        if (ok) resolve();
        else reject(new Error('The Instagram tab did not load.'));
      };
      const onUpdated = (id, changeInfo) => {
        if (id === tabId && changeInfo?.status === 'complete') finish(true);
      };
      const onRemoved = (id) => {
        if (id === tabId) finish(false);
      };
      timer = setTimeout(() => finish(false), timeoutMs);
      chrome.tabs.onUpdated.addListener(onUpdated);
      chrome.tabs.onRemoved.addListener(onRemoved);
      // It may have finished loading before the listener was added.
      chrome.tabs.get(tabId).then(
        (tab) => tab.status === 'complete' && finish(true),
        () => finish(false),
      );
    });
  }

  /** Opens PostShelf Bridge's pinned background tab, waits for it to load and keeps Chrome from discarding it. */
  async function openTab() {
    const tab = await chrome.tabs.create({ url: INSTAGRAM_HOME, pinned: true, active: false });
    await chrome.storage.session.set({ [OPENED_TAB_KEY]: tab.id }).catch(ignore);
    if (tab.status !== 'complete') await loaded(tab.id);
    await keepLoaded(tab.id);
    return tab.id;
  }

  /**
   * The tab a job runs in: a loaded one, PostShelf Bridge's own once it has loaded, or a new one. PostShelf Bridge's own tab is kept
   * from being discarded also when it finished loading only after an earlier job gave up waiting for it.
   */
  async function tabForJob() {
    const { ready, loadingOwn, opened } = await locateTabs();
    if (ready !== null) {
      if (ready.id === opened && ready.autoDiscardable !== false) await keepLoaded(ready.id);
      return ready.id;
    }
    if (loadingOwn !== null) {
      await loaded(loadingOwn.id);
      await keepLoaded(loadingOwn.id);
      return loadingOwn.id;
    }
    return openTab();
  }

  async function runInTab(path) {
    let tabId;
    try {
      tabId = await tabForJob();
    } catch {
      return { error: 'no_tab', message: NO_TAB };
    }
    let results;
    try {
      results = await within(chrome.scripting.executeScript({ target: { tabId }, func: igFetch, args: [path] }), timeoutMs);
    } catch (err) {
      return err instanceof TimedOut ? { error: 'timeout', message: TIMED_OUT } : { error: 'failed', message: NOT_RUN };
    }
    return readAnswer(results?.[0]?.result) ?? { error: 'failed', message: UNREADABLE };
  }

  /** Whether an instagram.com tab is loaded, and the account it is logged into. It never opens a tab. */
  async function peek() {
    try {
      const { ready } = await locateTabs();
      if (ready === null) return { tabReady: false, igUserId: null };
      const injection = chrome.scripting.executeScript({ target: { tabId: ready.id }, func: igUserIdOnly });
      const results = await within(injection, Math.min(timeoutMs, PEEK_TIMEOUT_MS));
      return { tabReady: true, igUserId: accountOf(results?.[0]?.result) };
    } catch {
      return { tabReady: false, igUserId: null };
    }
  }

  return {
    /**
     * Runs one job, after any job still running. A path off the allow-list is refused before Chrome is touched.
     * @param {string} path
     * @returns {Promise<JobAnswer | JobFailure>} (the shapes are in protocol.js)
     */
    run(path) {
      if (!isAllowedJobPath(path)) return Promise.resolve({ error: 'failed', message: REFUSED });
      const job = queue.then(() => runInTab(path));
      queue = job.then(ignore, ignore);
      return job;
    },
    peek,
    /** @returns {Promise<string | null>} */
    async peekUserId() {
      return (await peek()).igUserId;
    },
  };
}
