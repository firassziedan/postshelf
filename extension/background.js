import { checkPairing, createConnection, DEFAULT_PORT, isPort, pairingMessage } from './lib/connection.js';
import { createJobRunner } from './lib/jobs.js';

// PostShelf Bridge's service worker. It keeps the WebSocket to the dashboard and runs the dashboard's jobs. Chrome stops an
// idle worker; the open socket keeps it alive (Chrome 116+), and a one-minute alarm starts it again when it was
// stopped anyway, so the connection comes back by itself. Every listener is registered at the top level, as MV3 needs.

const KEEPALIVE_ALARM = 'ig-bridge-keepalive';

const connection = createConnection({
  WebSocketImpl: WebSocket,
  storage: chrome.storage.local,
  session: chrome.storage.session,
  runner: createJobRunner({ chrome }),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (id) => clearTimeout(id),
  version: chrome.runtime.getManifest().version,
  userAgent: navigator.userAgent,
});

async function ensureAlarm() {
  if ((await chrome.alarms.get(KEEPALIVE_ALARM)) === undefined)
    await chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 1 });
}

/** Connects if not connected yet (a no-op while connected, connecting or waiting to retry). */
function ensureConnected() {
  ensureAlarm().catch((err) => console.error('PostShelf Bridge: could not set its alarm:', err));
  connection.start();
}

/** Starts the connection over with what is stored now. */
function reconnect() {
  connection.stop();
  connection.start();
}

async function getState(message) {
  if (message.refresh === true) await connection.refresh();
  const { port = DEFAULT_PORT, code } = await chrome.storage.local.get(['port', 'code']);
  return { ...connection.state(), port, paired: typeof code === 'string' && code !== '' };
}

/** Checks the code with the dashboard first, and keeps it (and connects with it) only when the dashboard agrees. */
async function pair(message) {
  const port = typeof message.port === 'string' && message.port.trim() !== '' ? Number(message.port) : message.port;
  const code = typeof message.code === 'string' ? message.code.trim() : '';
  if (!isPort(port))
    return { outcome: 'invalid', message: 'The port is a number from 1 to 65535. The dashboard uses 4317 unless you changed it.' };
  if (code === '') return { outcome: 'invalid', message: "Paste the pairing code from the dashboard's Settings." };
  const outcome = await checkPairing({ fetchImpl: (url, init) => fetch(url, init), port, code });
  if (outcome === 'ok') {
    const before = await chrome.storage.local.get(['port', 'code']);
    await chrome.storage.local.set({ port, code });
    // Storing the same values raises no change event, so the connection is restarted here (after a 4002, say).
    if (before.port === port && before.code === code) reconnect();
  }
  return { outcome, message: pairingMessage(outcome, port) };
}

async function forget() {
  await chrome.storage.local.remove('code'); // the change event closes the connection
  return { ok: true };
}

const HANDLERS = { getState, pair, forget };

/** Only PostShelf Bridge's own pages (the popup) may talk to the worker. */
const fromOwnPage = (sender) =>
  sender?.id === chrome.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL('/'));

chrome.runtime.onInstalled.addListener(() => ensureConnected());
chrome.runtime.onStartup.addListener(() => ensureConnected());
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM) ensureConnected();
});
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && ('code' in changes || 'port' in changes)) reconnect();
});
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const known = fromOwnPage(sender) && typeof message?.type === 'string' && Object.hasOwn(HANDLERS, message.type);
  if (!known) return false;
  HANDLERS[message.type](message).then(sendResponse, (err) => {
    console.error('PostShelf Bridge: the popup request failed:', err);
    sendResponse({ error: 'PostShelf Bridge could not do that. Try again.' });
  });
  return true; // the answer comes asynchronously
});

ensureConnected();
