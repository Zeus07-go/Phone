import { transformSync } from 'esbuild';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';
import * as pgp from 'openpgp';
import { identity, signAction } from '../src/services/pgp.js';
const root = 'supabase/functions/';
const source = (name) => readFileSync(root + name + '/index.ts', 'utf8');
test('all Edge entrypoints transpile', () => {
  for (const dir of readdirSync(root))
    if (existsSync(root + dir + '/index.ts')) transformSync(source(dir), { loader: 'ts' });
  transformSync(readFileSync(root + '_shared/user.ts', 'utf8'), {
    loader: 'ts',
  });
});
function load(name, context) {
  let handler;
  const code = transformSync(source(name).replace(/^import [^;]*;/gm, ''), {
    loader: 'ts',
  }).code;
  runInNewContext(code, {
    serve: (f) => (handler = f),
    env: (k) => (k === 'SFU_URL' ? 'wss://example.invalid' : 'test'),
    ...context,
  });
  return handler;
}
test('device authorization binds the authenticated account, decision and target', async () => {
  const { privateKey, publicKey } = await identity();
  let mutations = 0;
  const handler = load('device-action', {
    ...pgp,
    createClient: () => ({
      rpc: () => ({
        throwOnError() {
          mutations++;
        },
      }),
    }),
  });
  const sb = {
    from: () => sb,
    select: () => sb,
    eq: () => sb,
    single: () => sb,
    throwOnError: () => ({ data: { armour: publicKey.armor() } }),
  };
  const proof = await signAction(privateKey, 'alice', 'target', true);
  const invoke = (changes = {}, id = 'alice') =>
    handler({ json: async () => ({ ...proof, ...changes }) }, sb, { id });
  await invoke();
  for (const change of [{ approve: false }, { target: 'another' }, { time: 1 }])
    await assert.rejects(invoke(change));
  await assert.rejects(invoke({}, 'eve'));
  assert.equal(mutations, 1);
});
test('group token binds membership result and identity before issuing a grant', async () => {
  let access = null,
    grant,
    options;
  class AccessToken {
    constructor(k, s, opts) {
      options = opts;
    }
    addGrant(g) {
      grant = g;
    }
    toJwt() {
      return 'simulated';
    }
  }
  const handler = load('group-token', { AccessToken });
  const invoke = () =>
    handler(
      { json: async () => ({ cid: 'client-input' }) },
      { rpc: () => ({ throwOnError: () => ({ data: access }) }) },
      { id: 'alice' },
    );
  await assert.rejects(invoke());
  assert.equal(grant, undefined);
  access = 'authorized';
  await invoke();
  assert.equal(options.identity, 'alice');
  assert.equal(grant.room, 'oye-authorized');
  assert.equal(grant.canPublishData, false);
});

test('group sweep requires secret and removes only stale peers in verified rooms', async () => {
  const names = [
    'oye-00000000-0000-4000-8000-000000000001',
    'oye-00000000-0000-4000-8000-000000000002',
    'other',
  ];
  let handler;
  const actions = [];
  class RoomServiceClient {
    listRooms() {
      return names.map((name) => ({ name }));
    }
    listParticipants() {
      return [{ identity: 'alice' }, { identity: 'removed' }];
    }
    removeParticipant(n, id) {
      actions.push(id);
    }
    deleteRoom(n) {
      actions.push(n);
    }
  }
  const db = {
    from: () => db,
    select: () => db,
    eq: () => db,
    maybeSingle: () => db,
    throwOnError: () => ({ data: { id: 'id' } }),
    rpc: (_, p) => ({ throwOnError: () => ({ data: p.cid.endsWith('1') ? ['alice'] : [] }) }),
  };
  load('group-sweep', {
    Deno: {
      serve: (f) => (handler = f),
      env: { get: (k) => (k === 'SFU_URL' ? 'wss://example.invalid' : 'test') },
    },
    RoomServiceClient,
    Response,
    createClient: () => db,
  });
  const invoke = (secret) =>
    handler(new Request('https://example.invalid', { method: 'POST', headers: { 'x-oye-secret': secret } }));
  assert.equal((await invoke('bad')).status, 403);
  assert.deepEqual(actions, []);
  assert.equal((await invoke('test')).status, 200);
  assert.deepEqual(actions, ['removed', names[1]]);
});
