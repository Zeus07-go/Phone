import { validate } from '../scripts/configure.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
test('public settings reject privileged keys, paths and insecure origins', () => {
  const valid = {
    environment: 'staging',
    supabaseUrl: 'https://example.supabase.co',
    supabaseAnonKey: 'sb_publishable_' + 'x'.repeat(28),
    appDomain: 'https://example.org',
    relayOnly: false,
  };
  validate(valid);
  for (const patch of [
    { supabaseAnonKey: 'sb_secret_' + 'x'.repeat(32) },
    { supabaseAnonKey: 'a.' + Buffer.from('{"role":"service_role"}').toString('base64url') + '.z' },
    { appDomain: 'http://localhost' },
    { appDomain: 'https://example.org/key' },
    { vapidPublic: 'secret' },
  ])
    assert.throws(() => validate({ ...valid, ...patch }));
});
