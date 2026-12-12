import { PAIRING_HINT, statusLine } from './lib/connection.js';

// The PostShelf Bridge popup: the connection's status, and pairing with the dashboard. The service worker does the work
// (the Pair check, storing the code, connecting); the popup only asks it and shows the answers.

const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const detailEl = $('detail');
const portEl = $('port');
const codeEl = $('code');
const pairEl = $('pair');
const forgetEl = $('forget');
const resultEl = $('result');
const hintEl = $('hint');

const WORKER_GONE = "PostShelf Bridge's background worker isn't answering. Reload PostShelf Bridge in chrome://extensions.";
const REFRESH_EVERY_MS = 2000;

let portEdited = false;

/** Asks the service worker; a worker that does not answer reads as an error answer. */
async function ask(message) {
  try {
    return (await chrome.runtime.sendMessage(message)) ?? { error: WORKER_GONE };
  } catch {
    return { error: WORKER_GONE };
  }
}

function showResult(text, tone, hint = '') {
  resultEl.textContent = text;
  resultEl.className = `result ${tone}`;
  hintEl.textContent = hint;
}

async function render(refresh = false) {
  const state = await ask({ type: 'getState', refresh });
  if (state.error !== undefined) {
    statusEl.textContent = 'Not connected';
    detailEl.textContent = state.error;
    return;
  }
  const line = statusLine(state);
  statusEl.textContent = line.text;
  detailEl.textContent = line.detail;
  if (!portEdited && document.activeElement !== portEl) portEl.value = String(state.port);
  forgetEl.disabled = !state.paired;
}

portEl.addEventListener('input', () => {
  portEdited = true;
});

$('pair-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  pairEl.disabled = true;
  showResult('Checking…', '');
  try {
    const answer = await ask({ type: 'pair', port: portEl.value.trim(), code: codeEl.value });
    if (answer.error !== undefined) return showResult(answer.error, 'bad');
    const ok = answer.outcome === 'ok';
    showResult(answer.message, ok ? 'ok' : 'bad', answer.outcome === 'bad_code' ? PAIRING_HINT : '');
    if (ok) {
      codeEl.value = '';
      portEdited = false;
    }
  } finally {
    pairEl.disabled = false;
    void render();
  }
});

forgetEl.addEventListener('click', async () => {
  const answer = await ask({ type: 'forget' });
  if (answer.error !== undefined) showResult(answer.error, 'bad');
  else showResult('Forgotten. Paste a code to pair again.', '');
  void render();
});

void render(true);
setInterval(() => void render(), REFRESH_EVERY_MS);
