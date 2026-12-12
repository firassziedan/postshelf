import { MutationCache, QueryClient } from '@tanstack/react-query';
import { ApiError, isLockedError } from './api/client.ts';
import type { Toasts } from './state/toasts.ts';

/**
 * What to tell the user about a failed request: the server's own message, or a plain fallback. A gateway
 * error with no message of ours (what the dev server's proxy answers when the API is stopped) means the
 * server cannot be reached, the same as a refused connection.
 */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError && error.code === 'HTTP_ERROR' && [502, 503, 504].includes(error.status))
    return 'Cannot reach the dashboard server. Is it running?';
  return error instanceof Error && error.message !== '' ? error.message : 'Something went wrong.';
}

/**
 * The app's query client. Every mutation that fails, whoever started it, raises an error toast here, so no
 * component needs its own handler: the optimistic edits have already put the screen back by the time this
 * runs, and the toast says why. A mutation whose caller shows the error itself, next to what the user was
 * doing, opts out with `meta: { silent: true }`, so a screen-reader user does not hear it twice. (Reads that
 * fail are shown by the lists that need them.) A request refused because the dashboard is locked raises no toast
 * and is not tried again: the client has already forgotten everything and the lock screen says it all (A14).
 */
export function createQueryClient(toasts: Toasts): QueryClient {
  return new QueryClient({
    mutationCache: new MutationCache({
      onError: (error, _variables, _onMutateResult, mutation) => {
        // A mutation marked `meta: { silent: true }` has its error shown where it happened (a form's alert).
        if (mutation.meta?.silent !== true && !isLockedError(error)) toasts.error(errorMessage(error));
      },
    }),
    defaultOptions: {
      queries: {
        // The server is on this machine, reachable with no network at all: a request must never wait for the
        // browser to say it is online again (the default), or a dropped Wi-Fi would freeze every list and edit.
        networkMode: 'always',
        // The library only changes through this app: nothing to catch up on when the tab regains focus.
        refetchOnWindowFocus: false,
        // A 4xx will be refused again (LOCKED among them); retry only when the server could not be reached or failed.
        retry: (failures, error) =>
          failures < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
      },
      mutations: { networkMode: 'always' },
    },
  });
}
