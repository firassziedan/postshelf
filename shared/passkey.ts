// Passkeys: a second way to open the password lock, with Touch ID (or another platform authenticator) instead of the
// password. The password stays: it adds a passkey, and it is the way back in when no passkey can be used. The server
// verifies, the web app asks the browser. Every binary value crosses as base64url without padding.

/**
 * The relying party passkeys belong to. Browsers refuse an IP address as one, so a passkey works only at
 * `http://localhost:<port>`: a page at `127.0.0.1` sends you there for it.
 */
export const PASSKEY_RP_ID = 'localhost';
export const PASSKEY_RP_NAME = 'Saved posts';

/** COSE algorithms asked for, most preferred first: ES256 (what Apple's and Chrome's passkeys use), then RS256. */
export const PASSKEY_ALGORITHMS = [-7, -257] as const;

/** How long the browser's prompt may wait for Touch ID, and how long its challenge lives on the server. */
export const PASSKEY_TIMEOUT_MS = 120_000;

/** One passkey, as Settings lists it. Times in epoch ms. */
export type PasskeyInfo = { id: string; name: string; createdAt: number; lastUsedAt: number | null };

/** `POST /api/auth/passkey/login/options`: what `navigator.credentials.get` is given. */
export type PasskeyLoginOptions = {
  challenge: string;
  rpId: string;
  timeout: number;
  allowCredentials: { id: string; transports: string[] }[];
};

/** `POST /api/auth/passkey/login`: what the browser's assertion says. */
export type PasskeyAssertion = {
  id: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
};

/** `POST /api/auth/passkey/register/options`: what `navigator.credentials.create` is given. */
export type PasskeyRegisterOptions = {
  challenge: string;
  rp: { id: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: { type: 'public-key'; alg: number }[];
  timeout: number;
  excludeCredentials: { id: string; transports: string[] }[];
};

/**
 * `POST /api/auth/passkey/register`: the new credential. `publicKey` is its SubjectPublicKeyInfo (DER), as
 * `AuthenticatorAttestationResponse.getPublicKey()` gives it, so the server needs no CBOR.
 */
export type PasskeyRegistration = {
  name: string;
  id: string;
  clientDataJSON: string;
  authenticatorData: string;
  publicKey: string;
  publicKeyAlgorithm: number;
  transports: string[];
};

/** The most passkeys kept, and the longest name. */
export const MAX_PASSKEYS = 20;
export const MAX_PASSKEY_NAME = 64;
