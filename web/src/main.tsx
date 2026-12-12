import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App.tsx';
import { createAuth } from './api/auth.ts';
import { forgetCacheOnLock, markCacheForgotten } from './api/authForget.ts';
import { eachOpen, whenOpen } from './api/authOpen.ts';
import { AuthGate } from './components/AuthGate.tsx';
import { ErrorScreen } from './components/ErrorScreen.tsx';
import { createQueryClient } from './queryClient.ts';
import { collapsedGroups } from './state/collapsedGroups.ts';
import { announceNotesDeletedByLock, announceUnsavedNotes, loadPostForDraft, noteDrafts } from './state/noteDrafts.ts';
import { noteSessions } from './state/noteSessions.ts';
import { toasts } from './state/toasts.ts';
import { forgetImport } from './state/useImportActions.ts';
import './index.css';

/** How long the app is on screen before it tells of the drafts the lock deleted (see below). */
const NOTICE_AFTER_OPEN_MS = 1_000;

const queryClient = createQueryClient(toasts);
// The password lock, for as long as the page is open: it decides what the page shows, and the moment the dashboard
// locks it empties the query client and everything else that holds some of the library (A14): the toasts (which can
// name posts), the notes still being saved, the import page's job, and which groups are collapsed (they name accounts
// and days).
const auth = createAuth(queryClient, {
  forget: () => {
    toasts.clear();
    noteSessions.clear();
    forgetImport();
    collapsedGroups.clear();
  },
  // Settings said, before this tab turned the lock on, that doing so deletes the note drafts: no second word of it.
  turnedOn: () => noteSessions.turnedOnHere(),
  // This tab's enable or login cleared this origin's cache: it needs no forget (A12d).
  cacheCleared: () => markCacheForgotten(),
});
// While the lock is on, a note whose save failed is kept in memory only, and the drafts already on disk are deleted
// (noteSessions.ts): on disk, anyone at this browser could read them while it is locked. Heard before the
// announcement below, which then never names a draft the lock is about to delete.
auth.subscribe(() => noteSessions.lockIs(auth.getSnapshot().status?.enabled ?? null));
// The collapsed groups follow the same rule: on disk only while the lock is known to be off (collapsedGroups.ts).
auth.subscribe(() => collapsedGroups.lockIs(auth.getSnapshot().status?.enabled ?? null));
// Thumbnails stored for good while the lock was off stay in this origin's cache until it logs in, where a script on
// its lock screen could read them: the first time the lock is seen on here, they are dropped (A12d).
forgetCacheOnLock(auth);
// Notes whose save failed in an earlier visit are waiting for a retry: once the server has confirmed which
// really are, say so once, as the app opens (a locked dashboard is asked nothing until it is open).
whenOpen(auth, () => void announceUnsavedNotes(noteDrafts, toasts, loadPostForDraft));
// The drafts the lock deleted, here or in another tab, are never deleted silently (A14b): how many is said once the
// app has opened, also when it opens again in this tab after the lock shut it. Not at once: the toast region mounts
// with the app, and a screen reader hears only a live region it already knows, so the app is on screen a while first.
eachOpen(auth, () => announceNotesDeletedByLock(noteDrafts, toasts), NOTICE_AFTER_OPEN_MS);
// A note whose text is in memory only (the lock on, its save failed or on its way) is lost by a reload: the browser
// asks first (A14b). Here and not in the note field, since its popup may have closed. The field still sends it.
window.addEventListener('beforeunload', (event) => {
  if (!noteSessions.unsavedInMemory()) return;
  event.preventDefault();
  event.returnValue = '';
});

// The gate is above the router and the app: while this browser is locked out, neither is mounted, so no page, query
// or event stream runs, and the app reads the address afresh once it opens. The error screen is inside the gate, so a
// part of the app that fails to draw shows a Reload screen instead of a blank page, and the lock still works over it.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthGate auth={auth}>
        <ErrorScreen>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </ErrorScreen>
      </AuthGate>
    </QueryClientProvider>
  </StrictMode>,
);
