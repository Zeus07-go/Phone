import { identity, seal, open, randomSecret, lockBytes, unlockBytes } from '../src/services/pgp.js';
import assert from 'node:assert/strict';
import test from 'node:test';
test('independent device keys, signed content, revocation and replay context', async () => {
  const [a, b, c, d] = await Promise.all(Array.from({ length: 4 }, () => identity()));
  const context = ['chat', 'space', 'sender', 'id'];
  const cipher = await seal(a.privateKey, [a.publicKey, b.publicKey, d.publicKey], context, 'hidden test');
  assert.ok(!cipher.includes('hidden test'));
  for (const device of [a, b, d])
    assert.equal(await open(device.privateKey, a.publicKey, context, cipher), 'hidden test');
  await assert.rejects(open(c.privateKey, a.publicKey, context, cipher));
  await assert.rejects(open(b.privateKey, c.publicKey, context, cipher));
  await assert.rejects(open(b.privateKey, a.publicKey, [...context, 'another'], cipher));
  await assert.rejects(
    open(b.privateKey, a.publicKey, context, cipher.slice(0, 130) + 'AAAA' + cipher.slice(134)),
  );
  const second = await seal(a.privateKey, [a.publicKey, d.publicKey], context, 'after revocation');
  await assert.rejects(open(b.privateKey, a.publicKey, context, second));
  assert.notEqual(a.publicKey.getFingerprint(), b.publicKey.getFingerprint());
});
test('media and backup encryption and integrity', async () => {
  const key = randomSecret(),
    input = new TextEncoder().encode('voice file');
  const blob = await lockBytes(input, key);
  assert.deepEqual([...(await unlockBytes(blob, key))], [...input]);
  await assert.rejects(unlockBytes(blob, randomSecret()));
  blob[blob.length - 1] ^= 1;
  await assert.rejects(unlockBytes(blob, key));
});
