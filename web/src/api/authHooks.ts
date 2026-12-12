import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useSyncExternalStore } from 'react';
import type { LockAfter } from '../../../shared/auth.ts';
import type { PasskeyInfo, PasskeyRegisterOptions } from '../../../shared/passkey.ts';
import { createPasskey, passkeyName } from '../lib/passkey.ts';
import type { Auth, AuthView } from './auth.ts';
import { api } from './client.ts';

// The password lock in React: the page's lock (see createAuth in auth.ts) given to every component, and its requests
// as mutations.

/** The page's lock, given by the gate to everything inside it. */
export const AuthContext = createContext<Auth | null>(null);

export function useAuth(): Auth {
  const auth = useContext(AuthContext);
  if (auth === null) throw new Error('useAuth is for components inside AuthGate');
  return auth;
}

export function useAuthView(): AuthView {
  const auth = useAuth();
  return useSyncExternalStore(auth.subscribe, auth.getSnapshot, auth.getSnapshot);
}

// The lock's requests as mutations. Each form shows its own error beside what was typed, so none raises a toast. None
// keeps the password it was sent once its form has let go of it: a finished mutation, its variables with it, is
// dropped at once (gcTime 0) rather than kept for React Query's five minutes.
const silent = { meta: { silent: true }, gcTime: 0 };

export function useLogin() {
  const auth = useAuth();
  return useMutation({ mutationFn: (password: string) => auth.login(password), ...silent });
}

export function useLockNow() {
  const auth = useAuth();
  return useMutation({ mutationFn: () => auth.lockNow(), ...silent });
}

export function useEnableLock() {
  const auth = useAuth();
  return useMutation({ mutationFn: (newPassword: string) => auth.enable(newPassword), ...silent });
}

export function useChangePassword() {
  const auth = useAuth();
  return useMutation({
    mutationFn: ({ currentPassword, newPassword }: { currentPassword: string; newPassword: string }) =>
      auth.changePassword(currentPassword, newPassword),
    ...silent,
  });
}

export function useSetLockAfter() {
  const auth = useAuth();
  return useMutation({
    mutationFn: ({ currentPassword, lockAfter }: { currentPassword: string; lockAfter: LockAfter }) =>
      auth.setLockAfter(currentPassword, lockAfter),
    ...silent,
  });
}

export function useDisableLock() {
  const auth = useAuth();
  return useMutation({ mutationFn: (currentPassword: string) => auth.disable(currentPassword), ...silent });
}

export function usePasskeyLogin() {
  const auth = useAuth();
  return useMutation({ mutationFn: () => auth.loginWithPasskey(), ...silent });
}

const PASSKEYS_KEY = ['passkeys'] as const;

/** The lock's passkeys, for Settings: read only while `enabled` (the lock on, this page unlocked, on this computer). */
export function usePasskeys(enabled: boolean) {
  return useQuery({
    queryKey: PASSKEYS_KEY,
    queryFn: ({ signal }) => api.get<{ passkeys: PasskeyInfo[] }>('/api/auth/passkeys', signal).then((r) => r.passkeys),
    enabled,
  });
}

/**
 * Adds a passkey: the current password, then the browser's prompt (Touch ID), then the server keeps it. The list and
 * the status (which says whether there is one) are read again either way.
 */
export function useAddPasskey() {
  const auth = useAuth();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (currentPassword: string) => {
      const options = await api.post<PasskeyRegisterOptions>('/api/auth/passkey/register/options', { currentPassword });
      const registration = await createPasskey(options, passkeyName(navigator.userAgent));
      return api.post<PasskeyInfo>('/api/auth/passkey/register', registration);
    },
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: PASSKEYS_KEY }), auth.refresh()]),
    ...silent,
  });
}

export function useRemovePasskey() {
  const auth = useAuth();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del(`/api/auth/passkeys/${encodeURIComponent(id)}`),
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: PASSKEYS_KEY }), auth.refresh()]),
    meta: { silent: true },
  });
}
