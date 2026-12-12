import { PASSKEY_RP_ID } from '../../../shared/passkey.ts';
import type {
  PasskeyAssertion,
  PasskeyLoginOptions,
  PasskeyRegisterOptions,
  PasskeyRegistration,
} from '../../../shared/passkey.ts';

// Passkeys in the browser (shared/passkey.ts): where one can be used, and the two WebAuthn ceremonies, turned into and
// out of the base64url the server speaks. A passkey belongs to `localhost`: browsers refuse an IP address as a
// relying party, so a page at 127.0.0.1 (or [::1]) offers to open itself at localhost instead.

/** Whether this browser has WebAuthn at all. */
const hasWebAuthn = (): boolean =>
  typeof globalThis.PublicKeyCredential === 'function' && typeof globalThis.navigator?.credentials?.get === 'function';

/** Whether a passkey can be used on this page: it is at localhost, in a secure context, in a browser with WebAuthn. */
export const passkeysHere = (): boolean =>
  globalThis.location?.hostname === PASSKEY_RP_ID && globalThis.isSecureContext === true && hasWebAuthn();

/** Whether this page is at this computer's loopback address, where a passkey cannot be used but localhost is a step away. */
export const passkeysAtLocalhost = (): boolean =>
  ['127.0.0.1', '[::1]'].includes(globalThis.location?.hostname ?? '') && hasWebAuthn();

/** This page's address with localhost for its host: the same server, where a passkey works. */
export function atLocalhost(href: string): string {
  const url = new URL(href);
  url.hostname = PASSKEY_RP_ID;
  return url.toString();
}

const toBytes = (b64url: string): Uint8Array<ArrayBuffer> => {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
};

const toB64url = (buffer: ArrayBuffer | ArrayBufferView): string => {
  const bytes = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const descriptor = ({ id, transports }: { id: string; transports: string[] }): PublicKeyCredentialDescriptor => ({
  type: 'public-key',
  id: toBytes(id),
  transports: transports as AuthenticatorTransport[],
});

/** Why a ceremony did not finish, in words for the person: cancelled and timed out read the same in every browser. */
export class PasskeyError extends Error {}

function explain(err: unknown, adding: boolean): Error {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'AbortError')
    return new PasskeyError(adding ? 'No passkey was added: it was cancelled or timed out.' : 'Cancelled or timed out. Try again, or use the password.');
  if (name === 'InvalidStateError' && adding) return new PasskeyError('This passkey is already added.');
  if (name === 'SecurityError') return new PasskeyError('This page cannot use passkeys. Open the dashboard at localhost.');
  return err instanceof Error ? err : new PasskeyError('The passkey did not work.');
}

/** Signs in: Touch ID (or the browser's own passkey picker) answers the server's challenge. */
export async function getAssertion(options: PasskeyLoginOptions): Promise<PasskeyAssertion> {
  let credential: Credential | null;
  try {
    credential = await navigator.credentials.get({
      publicKey: {
        challenge: toBytes(options.challenge),
        rpId: options.rpId,
        timeout: options.timeout,
        allowCredentials: options.allowCredentials.map(descriptor),
        userVerification: 'required',
      },
    });
  } catch (err) {
    throw explain(err, false);
  }
  if (!(credential instanceof PublicKeyCredential)) throw new PasskeyError('The passkey did not work.');
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    id: toB64url(credential.rawId),
    clientDataJSON: toB64url(response.clientDataJSON),
    authenticatorData: toB64url(response.authenticatorData),
    signature: toB64url(response.signature),
  };
}

/** Makes a new passkey for the server's challenge, named `name` in Settings. */
export async function createPasskey(options: PasskeyRegisterOptions, name: string): Promise<PasskeyRegistration> {
  let credential: Credential | null;
  try {
    credential = await navigator.credentials.create({
      publicKey: {
        challenge: toBytes(options.challenge),
        rp: options.rp,
        user: { ...options.user, id: toBytes(options.user.id) },
        pubKeyCredParams: options.pubKeyCredParams,
        timeout: options.timeout,
        excludeCredentials: options.excludeCredentials.map(descriptor),
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
        attestation: 'none',
      },
    });
  } catch (err) {
    throw explain(err, true);
  }
  if (!(credential instanceof PublicKeyCredential)) throw new PasskeyError('No passkey was added.');
  const response = credential.response as AuthenticatorAttestationResponse;
  const publicKey = response.getPublicKey();
  if (publicKey === null) throw new PasskeyError('This browser cannot add a passkey here. Try Chrome or Safari.');
  return {
    name,
    id: toB64url(credential.rawId),
    clientDataJSON: toB64url(response.clientDataJSON),
    authenticatorData: toB64url(response.getAuthenticatorData()),
    publicKey: toB64url(publicKey),
    publicKeyAlgorithm: response.getPublicKeyAlgorithm(),
    transports: response.getTransports(),
  };
}

/** A name for a new passkey, from the browser that adds it: "Chrome on Mac", "Safari on iPhone". */
export function passkeyName(userAgent: string): string {
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /Firefox\//.test(userAgent)
      ? 'Firefox'
      : /Chrome\//.test(userAgent)
        ? 'Chrome'
        : /Safari\//.test(userAgent)
          ? 'Safari'
          : 'Browser';
  const device = /iPhone/.test(userAgent) ? 'iPhone' : /iPad/.test(userAgent) ? 'iPad' : /Mac OS X/.test(userAgent) ? 'Mac' : null;
  return device === null ? browser : `${browser} on ${device}`;
}
