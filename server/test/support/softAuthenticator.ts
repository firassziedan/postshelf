import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

// A software passkey for the tests: a P-256 key, and the authenticator data, client data and signatures a browser and
// Touch ID would give for it. Flags default to user present and verified.

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest();
const b64url = (bytes: Buffer) => bytes.toString('base64url');

export const FLAGS = { UP: 0x01, UV: 0x04, AT: 0x40 };

export function softAuthenticator({ rpId = 'localhost' } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const rawId = randomBytes(16);
  const jwk = publicKey.export({ format: 'jwk' });
  const x = Buffer.from(jwk.x ?? '', 'base64url');
  const y = Buffer.from(jwk.y ?? '', 'base64url');
  // The COSE key, as CBOR: {1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y}.
  const cose = Buffer.concat([Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]), x, Buffer.from([0x22, 0x58, 0x20]), y]);
  let counter = 0;
  const header = (flags: number, count: number) => {
    const fixed = Buffer.alloc(37);
    sha256(rpId).copy(fixed, 0);
    fixed[32] = flags;
    fixed.writeUInt32BE(count, 33);
    return fixed;
  };
  const clientData = (type: string, challenge: string, origin: string) =>
    Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));

  return {
    id: b64url(rawId),
    publicKey: b64url(publicKey.export({ format: 'der', type: 'spki' })),
    /** What `navigator.credentials.create` would give, ready to send to the register route. */
    create(challenge: string, { origin = 'http://localhost:4317', flags = FLAGS.UP | FLAGS.UV | FLAGS.AT } = {}) {
      const idLength = Buffer.alloc(2);
      idLength.writeUInt16BE(rawId.length);
      const authData = Buffer.concat([header(flags, 0), Buffer.alloc(16), idLength, rawId, cose]);
      return {
        name: 'Test passkey',
        id: b64url(rawId),
        clientDataJSON: b64url(clientData('webauthn.create', challenge, origin)),
        authenticatorData: b64url(authData),
        publicKey: b64url(publicKey.export({ format: 'der', type: 'spki' })),
        publicKeyAlgorithm: -7,
        transports: ['internal', 'hybrid'],
      };
    },
    /** What `navigator.credentials.get` would give. `count`: the signature counter (by default 0, as Apple's). */
    get(challenge: string, { origin = 'http://localhost:4317', flags = FLAGS.UP | FLAGS.UV, count = counter } = {}) {
      counter = count;
      const authData = header(flags, count);
      const client = clientData('webauthn.get', challenge, origin);
      const signature = sign('sha256', Buffer.concat([authData, sha256(client)]), privateKey);
      return {
        id: b64url(rawId),
        clientDataJSON: b64url(client),
        authenticatorData: b64url(authData),
        signature: b64url(signature),
      };
    },
  };
}
