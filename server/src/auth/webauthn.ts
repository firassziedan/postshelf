import { createHash, createPublicKey, timingSafeEqual, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { PASSKEY_RP_ID } from '../../../shared/passkey.ts';

// WebAuthn's two checks, done with node:crypto alone (no CBOR): a new passkey (registration) and a sign-in with one
// (assertion), following the steps of WebAuthn Level 3, §7.1 and §7.2, for a relying party that asks for no
// attestation. The browser gives the new key as SubjectPublicKeyInfo (`getPublicKey()`), and the key it attested is
// checked to be that one by its raw numbers, which COSE carries as plain byte strings. Every check fails closed: a
// malformed input is a refusal, never a throw.

/** The authenticator data's flags (§6.1). */
const UP = 0x01; // the user was present (touched the sensor)
const UV = 0x04; // the user was verified (Touch ID, a PIN)
const AT = 0x40; // attested credential data follows

const RP_ID_HASH = createHash('sha256').update(PASSKEY_RP_ID).digest();

/** The origins a passkey ceremony may come from: the allowed ones whose host is the relying party's, localhost. */
export const passkeyOrigins = (allowedOrigins: readonly string[]): string[] =>
  allowedOrigins.filter((origin) => URL.parse(origin)?.hostname === PASSKEY_RP_ID);

const B64URL = /^[A-Za-z0-9_-]*$/;

/** The bytes of unpadded base64url, or null when `text` is not the canonical encoding of any. */
export function fromB64url(text: unknown): Buffer | null {
  if (typeof text !== 'string' || !B64URL.test(text)) return null;
  const bytes = Buffer.from(text, 'base64url');
  return bytes.toString('base64url') === text ? bytes : null;
}

export const toB64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');

type Expected = { challenge: string; origins: readonly string[] };
export type Refused = { ok: false; reason: string };
const refused = (reason: string): Refused => ({ ok: false, reason });

/** The client data's checks (§7.1 steps 7–11, §7.2 steps 11–15): its type, challenge and origin. */
function checkClientData(bytes: Buffer, type: 'webauthn.create' | 'webauthn.get', expected: Expected): Refused | null {
  let data: unknown;
  try {
    data = JSON.parse(bytes.toString('utf8'));
  } catch {
    return refused('client data is not JSON');
  }
  if (typeof data !== 'object' || data === null) return refused('client data is not an object');
  const { type: seen, challenge, origin, crossOrigin } = data as Record<string, unknown>;
  if (seen !== type) return refused('wrong ceremony');
  if (typeof challenge !== 'string' || challenge !== expected.challenge) return refused('wrong challenge');
  if (typeof origin !== 'string' || !expected.origins.includes(origin)) return refused('wrong origin');
  if (crossOrigin === true) return refused('made in a frame');
  return null;
}

/** The authenticator data's fixed part (§6.1): for this relying party, with the user present and verified. */
function checkAuthData(bytes: Buffer): { flags: number; signCount: number } | Refused {
  if (bytes.length < 37) return refused('authenticator data too short');
  if (!timingSafeEqual(bytes.subarray(0, 32), RP_ID_HASH)) return refused('wrong relying party');
  const flags = bytes[32];
  if ((flags & UP) === 0) return refused('user not present');
  if ((flags & UV) === 0) return refused('user not verified');
  return { flags, signCount: bytes.readUInt32BE(33) };
}

/**
 * The key, when it is one an algorithm asked for can use: a P-256 key for ES256, an RSA key of 2048 bits or more for
 * RS256. Otherwise null.
 */
function keyFor(spki: Buffer, algorithm: number): KeyObject | null {
  let key: KeyObject;
  try {
    key = createPublicKey({ key: spki, format: 'der', type: 'spki' });
  } catch {
    return null;
  }
  const details = key.asymmetricKeyDetails;
  if (algorithm === -7) return key.asymmetricKeyType === 'ec' && details?.namedCurve === 'prime256v1' ? key : null;
  if (algorithm === -257) return key.asymmetricKeyType === 'rsa' && (details?.modulusLength ?? 0) >= 2048 ? key : null;
  return null;
}

/** The key's raw numbers as COSE writes them: an EC key's x and y, an RSA key's modulus. */
function rawNumbers(key: KeyObject): Buffer[] {
  const jwk = key.export({ format: 'jwk' });
  const parts = key.asymmetricKeyType === 'ec' ? [jwk.x, jwk.y] : [jwk.n];
  return parts.map((part) => Buffer.from(part ?? '', 'base64url'));
}

export type NewCredential = { id: string; publicKey: Buffer; algorithm: number; signCount: number };

/**
 * A new passkey (§7.1), from what the browser gave: valid for this challenge, origin and relying party, made with the
 * user verified, its credential ID the one it is sent under, and its key the one the authenticator attested.
 */
export function verifyRegistration(
  input: { id: string; clientDataJSON: string; authenticatorData: string; publicKey: string; publicKeyAlgorithm: number },
  expected: Expected,
): ({ ok: true } & NewCredential) | Refused {
  const id = fromB64url(input.id);
  const clientData = fromB64url(input.clientDataJSON);
  const authData = fromB64url(input.authenticatorData);
  const spki = fromB64url(input.publicKey);
  if (id === null || id.length === 0 || clientData === null || authData === null || spki === null)
    return refused('malformed');
  const clientRefusal = checkClientData(clientData, 'webauthn.create', expected);
  if (clientRefusal !== null) return clientRefusal;
  const checked = checkAuthData(authData);
  if ('reason' in checked) return checked;
  const { flags, signCount } = checked;
  if ((flags & AT) === 0 || authData.length < 55) return refused('no attested credential');
  const idLength = authData.readUInt16BE(53);
  const attestedId = authData.subarray(55, 55 + idLength);
  if (attestedId.length !== idLength || !attestedId.equals(id)) return refused('credential ID mismatch');
  const key = keyFor(spki, input.publicKeyAlgorithm);
  if (key === null) return refused('unsupported key');
  const coseKey = authData.subarray(55 + idLength);
  if (!rawNumbers(key).every((part) => part.length > 0 && coseKey.includes(part))) return refused('key mismatch');
  return { ok: true, id: input.id, publicKey: spki, algorithm: input.publicKeyAlgorithm, signCount };
}

/**
 * A sign-in with a stored passkey (§7.2): valid for this challenge, origin and relying party, with the user verified,
 * and signed by its key. `storedCount` is the signature counter last seen: one that does not go up when either is
 * non-zero means a cloned authenticator, and is refused (§6.1.1). Apple's passkeys keep it at 0.
 */
export function verifyAssertion(
  input: { clientDataJSON: string; authenticatorData: string; signature: string },
  stored: { publicKey: Buffer; algorithm: number; signCount: number },
  expected: Expected,
): { ok: true; signCount: number } | Refused {
  const clientData = fromB64url(input.clientDataJSON);
  const authData = fromB64url(input.authenticatorData);
  const signature = fromB64url(input.signature);
  if (clientData === null || authData === null || signature === null || signature.length === 0)
    return refused('malformed');
  const clientRefusal = checkClientData(clientData, 'webauthn.get', expected);
  if (clientRefusal !== null) return clientRefusal;
  const checked = checkAuthData(authData);
  if ('reason' in checked) return checked;
  const key = keyFor(stored.publicKey, stored.algorithm);
  if (key === null) return refused('unsupported key');
  const signed = Buffer.concat([authData, createHash('sha256').update(clientData).digest()]);
  let valid = false;
  try {
    valid = verify('sha256', signed, stored.algorithm === -7 ? { key, dsaEncoding: 'der' } : key, signature);
  } catch {
    valid = false;
  }
  if (!valid) return refused('bad signature');
  const { signCount } = checked;
  if ((signCount !== 0 || stored.signCount !== 0) && signCount <= stored.signCount) return refused('counter went back');
  return { ok: true, signCount };
}
