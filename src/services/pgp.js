import * as pgp from 'openpgp';
const config = { aeadProtect: true, v6Keys: true };
export const identity = async () =>
  pgp.generateKey({ type: 'curve25519', userIDs: [{ name: 'OYE Device' }], format: 'object', config });
export async function seal(privateKey, keys, context, payload) {
  if (!keys.length) throw Error('Missing keys');
  const ciphertext = await pgp.encrypt({
    message: await pgp.createMessage({ text: JSON.stringify({ context, payload }) }),
    encryptionKeys: keys,
    signingKeys: privateKey,
    config,
  });
  const signature = await pgp.sign({
    message: await pgp.createMessage({ text: ciphertext }),
    signingKeys: privateKey,
    detached: true,
  });
  return ciphertext + signature;
}
export async function open(privateKey, publicKey, context, text) {
  const i = text.indexOf('-----BEGIN PGP SIGNATURE-----');
  if (i < 0) throw Error('Missing signature');
  const outer = await pgp.verify({
    message: await pgp.createMessage({ text: text.slice(0, i) }),
    signature: await pgp.readSignature({ armoredSignature: text.slice(i) }),
    verificationKeys: publicKey,
    expectSigned: true,
  });
  await outer.signatures[0].verified;
  text = text.slice(0, i);
  const result = await pgp.decrypt({
    message: await pgp.readMessage({ armoredMessage: text }),
    decryptionKeys: privateKey,
    verificationKeys: publicKey,
    expectSigned: true,
  });
  await result.signatures[0].verified;
  const value = JSON.parse(result.data);
  if (JSON.stringify(context) !== JSON.stringify(value.context)) throw Error('Context mismatch');
  return value.payload;
}
export const randomSecret = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) => x.toString(16).padStart(2, '0')).join('');
export async function lockBytes(data, password) {
  return pgp.encrypt({
    message: await pgp.createMessage({ binary: data }),
    passwords: [password],
    format: 'binary',
    config,
  });
}
export async function unlockBytes(data, password) {
  return (
    await pgp.decrypt({
      message: await pgp.readMessage({ binaryMessage: data }),
      passwords: [password],
      format: 'binary',
    })
  ).data;
}
export const readPublic = (armoredKey) => pgp.readKey({ armoredKey });
export const readSecret = (armoredKey) => pgp.readPrivateKey({ armoredKey });

export async function signAction(privateKey, uid, target, approve) {
  const actor = privateKey.getFingerprint(),
    time = Date.now();
  const text = JSON.stringify(['oye-device-1', uid, actor, target, approve, time]);
  const signature = await pgp.sign({
    message: await pgp.createMessage({ text }),
    signingKeys: privateKey,
    detached: true,
  });
  return { actor, target, approve, time, signature };
}
