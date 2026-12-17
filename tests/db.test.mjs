import { identity, seal, open } from '../src/services/pgp.js';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
test('upgrade, members, acknowledgements and storage', async () => {
  const db = new PGlite();
  await db.exec(`create role authenticated;create role anon;create role service_role;
 create schema auth;create schema storage;
 create table auth.users(id uuid primary key,email text,phone text,phone_confirmed_at timestamptz,raw_user_meta_data jsonb);
 create function auth.uid() returns uuid language sql stable as $$select current_setting('app.uid',true)::uuid$$;
 create function auth.role() returns text language sql stable as $$select current_user::text$$;
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint);
 create table storage.objects(bucket_id text,name text,owner uuid default auth.uid());
 alter table storage.objects enable row level security;
 grant usage on schema auth,storage to authenticated;
 grant select,insert,delete on storage.objects to authenticated;
 create publication supabase_realtime;`);
  for (const file of [
    'schema.sql',
    'policies.sql',
    'storage.sql',
    ...readdirSync('supabase/migrations')
      .filter((x) => x < '005')
      .sort()
      .map((f) => 'migrations/' + f),
  ]) {
    try {
      await db.exec(
        readFileSync('supabase/' + file, 'utf8').replace('create extension if not exists "pgcrypto";', ''),
      );
    } catch (e) {
      throw Error(file + ' ' + e.message + ' ' + e.position + ' ' + e.where);
    }
    if (file === 'schema.sql')
      await db.exec('grant select,insert,update,delete on all tables in schema public to authenticated');
  }
  const [a, b, c] = [1, 2, 3].map((i) => '00000000-0000-4000-8000-00000000000' + i);
  const as = (id) => db.exec("set role authenticated;set app.uid='" + id + "'");
  const q = async (sql) => (await db.query(sql)).rows;
  const val = async (sql) => Object.values((await q(sql))[0])[0];
  for (let id of [a, b, c])
    await db.query('insert into auth.users(id,email,phone,phone_confirmed_at) values($1,$2,$3,now())', [
      id,
      'user' + id.slice(-1) + '@example.org',
      '1415555010' + id.slice(-1),
    ]);
  await as(a);
  const sid = await val("select create_direct_space('" + b + "')");
  const post = (id, uid = a) =>
    "insert into messages(id,space_id,sender_id,sender_name,body) values('" +
    id +
    "','" +
    sid +
    "','" +
    uid +
    "','spoof','hello')";
  await q(post('1'));
  await q(post('2'));
  await q(post('3'));
  await assert.rejects(q("select stamp('1')"));
  await assert.rejects(q('update messages set stamped=true'));
  await assert.rejects(q("update space_members set role='owner'"));
  await assert.rejects(q('select active_mode from profiles'));
  await q("insert into storage.objects(bucket_id,name) values('oye-media','" + a + "/image')");
  await q(
    "insert into messages(id,space_id,sender_id,sender_name,attachments) values('4','" +
      sid +
      "','" +
      a +
      "','fake','[{\"storagePath\":\"" +
      a +
      '/image","storageBucket":"oye-media"}]\')',
  );
  await as(b);
  assert.equal(await val('select count(*)::int from storage.objects'), 1);
  assert.equal((await q("update messages set body='oops' returning id")).length, 0);
  await q("select stamp('1')");
  await q("select stamp('1')");
  assert.equal(await val("select cardinality(acknowledged_by) from messages where id='1'"), 1);
  await assert.rejects(q("select fold_messages('r','" + sid + "',array['1','2'],'title','{}')"));
  await q("select fold_messages('r','" + sid + "',array['2','3'],'title','{}')");
  await as(c);
  assert.deepEqual(await q('select * from messages'), []);
  assert.deepEqual(await q('select * from storage.objects'), []);
  await assert.rejects(q("select stamp('2')"));
  await assert.rejects(q(post('5', c)));
  await as(a);
  await q("update profiles set prefs='{\"discoverable\":true}' where id='" + a + "'");
  await as(b);
  assert.equal(await val("select id from find_contact('+14155550101')"), a);
  await q("update profiles set active_mode='deep' where id='" + b + "'");
  await as(a);
  await q(
    "insert into parked_drops(id,space_id,sender_id,trigger_type,sealed_payload) values ('p','" +
      sid +
      "','" +
      a +
      '\',\'when_free\',\'{"text":"parked","attachments":[]}\' )',
  );
  await db.exec('reset role; select oye_tick()');
  assert.equal(await val("select released from parked_drops where id='p'"), false);
  await as(b);
  await q("update profiles set active_mode='open' where id='" + b + "'");
  await db.exec('reset role;select oye_tick();select oye_tick()');
  assert.equal(await val("select count(*)::int from messages where body='parked'"), 1);
  await as(a);
  const cid = await val("select dial('" + sid + "',true,'0123456789')");
  const accept = "select call_action('" + cid + "','accept','1234567890')";
  await assert.rejects(q(accept));
  await as(c);
  assert.deepEqual(await q('select * from calls'), []);
  await assert.rejects(q(accept));
  await as(b);
  await q(accept);
  await assert.rejects(q(accept));
  await as(a);
  await q("select call_action('" + cid + "','end')");
  assert.equal(await val('select offer from calls'), null);
  const room = await val("select create_group_space('finite','Trip',null,array['" + b + "'::uuid],1)");
  const invite = await val("select invite_code from spaces where id='" + room + "'");
  await as(b);
  await assert.rejects(q("select manage_group('" + room + "','finish')"));
  await as(a);
  await q("select manage_group('" + room + "','finish')");
  await as(c);
  await assert.rejects(q("select join_finite_room('" + invite + "')"));
  await db.exec('reset role;select oye_tick()');
  assert.equal(await val("select dissolved from spaces where id='" + room + "'"), true);
  await as(a);
  await q(
    "insert into mode_windows(user_id,mode,starts,ends) values('" +
      a +
      "','deep',now()-interval '1 hour',now()+interval '1 hour')",
  );
  await db.exec('reset role;select advance_modes()');
  assert.equal(await val("select active_mode from profiles where id='" + a + "'"), 'deep');
  await db.exec("update mode_windows set ends=now()-interval '1 minute'; select advance_modes()");
  assert.equal(await val("select active_mode from profiles where id='" + a + "'"), 'open');
  await as(a);
  await q(
    "insert into parked_drops(id,space_id,sender_id,trigger_type,scheduled_at,sealed_payload) values('scheduled','" +
      sid +
      "','" +
      a +
      "','scheduled',now()-interval '2 minutes','{\"text\":\"scheduled\",\"attachments\":[]}')",
  );
  await db.exec('reset role;select oye_tick();select oye_tick()');
  assert.equal(await val("select count(*)::int from messages where body='scheduled'"), 1);
  for (const file of readdirSync('supabase/migrations')
    .filter((x) => x >= '005')
    .sort())
    await db.exec(readFileSync('supabase/migrations/' + file, 'utf8'));
  await as(a);
  await assert.rejects(q(post('legacy')));
  const [A, B] = await Promise.all([identity(), identity()]);
  const fa = A.publicKey.getFingerprint(),
    fb = B.publicKey.getFingerprint();
  for (const [uid, k] of [
    [a, A],
    [b, B],
  ]) {
    await as(uid);
    await db.query('select register_device($1,$2)', [k.publicKey.getFingerprint(), k.publicKey.armor()]);
  }
  await as(a);
  const audience = [fa, fb].sort();
  const context = (id, p = 'normal') => [1, sid, id, 'post/' + p, a, fa, audience];
  const envelope = async (id, p) =>
    JSON.stringify({
      v: 1,
      fp: fa,
      audience,
      box: await seal(A.privateKey, [A.publicKey, B.publicKey], context(id, p), {
        text: 'private content',
        attachments: [],
      }),
    });
  const secure = async (id, p = 'normal') =>
    db.query(
      'insert into messages(id,space_id,sender_id,sender_name,body,priority) values($1,$2,$3,$4,$5,$6)',
      [id, sid, a, 'fake', await envelope(id, p), p],
    );
  const path = a + '/' + b;
  await q("select reserve_upload('" + path + "','oye-media')");
  await as(c);
  await assert.rejects(q("select reserve_upload('" + path + "','oye-media')"));
  await q("select drop_upload('" + path + "')");
  await as(a);
  assert.equal(await val('select count(*)::int from my_uploads()'), 1);
  await db.query(
    "insert into messages(id,space_id,sender_id,sender_name,body,attachments) values('media',$1,$2,'test',$3,$4)",
    [sid, a, await envelope('media'), JSON.stringify([{ storageBucket: 'oye-media', storagePath: path }])],
  );
  assert.equal(await val('select count(*)::int from my_uploads()'), 0);
  await db.exec("reset role;insert into media_cleanup(bucket,path) values('oye-media','" + path + "')");
  assert.equal(await val("select count(*)::int from cleanup_batch() where path='" + path + "'"), 0);
  await as(a);
  await q("delete from messages where id='media'");
  await db.exec('reset role');
  assert.equal(await val("select count(*)::int from cleanup_batch() where path='" + path + "'"), 1);
  await as(a);
  await secure('protected');
  await assert.rejects(secure('protected'));
  await q("delete from messages where id='protected'");
  assert.equal(await val("select count(*)::int from messages where id='protected'"), 0);
  await assert.rejects(secure('protected'));
  for (let i = 0; i < 3; i++) await secure('priority' + i, 'oye');
  await assert.rejects(secure('priority3', 'oye'));
  await db.query(
    "insert into parked_drops(id,space_id,sender_id,trigger_type,scheduled_at,sealed_payload) values('later',$1,$2,'scheduled',now()-interval '1 minute',$3)",
    [sid, a, JSON.stringify({ text: await envelope('later'), attachments: [] })],
  );
  await as(c);
  await assert.rejects(q("select send_now('later')"));
  await db.exec('reset role;select oye_tick();select oye_tick()');
  await as(b);
  const rows = await q("select body,priority from messages where id='later'");
  assert.equal(rows.length, 1);
  assert.ok(!rows[0].body.includes('private content'));
  assert.equal(
    (await open(B.privateKey, A.publicKey, context('later', rows[0].priority), JSON.parse(rows[0].body).box))
      .text,
    'private content',
  );
  await as(a);
  await db.query(
    "insert into parked_drops(id,space_id,sender_id,trigger_type,moment_label,sealed_payload) values('arrival1',$1,$2,'moment','arrival',$3)",
    [sid, a, JSON.stringify({ text: await envelope('arrival1'), attachments: [] })],
  );
  await as(b);
  await q("insert into moments(sid,kind)values('" + sid + "','recipient')");
  await db.exec('reset role;select oye_tick()');
  assert.equal(await val("select count(*)::int from messages where id='arrival1'"), 0);
  await as(b);
  await q("insert into moments(sid,kind)values('" + sid + "','arrival')");
  await db.exec('reset role;select oye_tick()');
  assert.equal(await val("select count(*)::int from messages where id='arrival1'"), 1);
  await as(a);
  await q("select catch_up_to('" + sid + "')");
  const finite = await val("select create_group_space('finite','Trip 2',null,array['" + b + "'::uuid],1)");
  await db.query(
    "insert into messages(id,space_id,sender_id,sender_name,body,ink_mode,ink_duration_ms) values('roomink',$1,$2,'a',$3,'room',1000)",
    [finite, a, await envelope('roomink')],
  );
  await q("update space_members set remind=false where space_id='" + finite + "' and user_id='" + a + "'");
  await db.exec('reset role;select room_reminders();select room_reminders()');
  assert.equal(
    await val("select count(*)::int from alerts where kind='ending' and space_id='" + finite + "'"),
    1,
  );
  await as(a);
  await q("select manage_group('" + finite + "','finish')");
  await db.exec('reset role;select oye_tick();select purge_expired_inked_messages()');
  assert.equal(await val("select count(*)::int from messages where id='roomink'"), 0);
  await as(a);
  const group = await val("select create_group_space('circle','Crew',null,array['" + b + "'::uuid],72)");
  const groupId = await val("insert into group_calls(space_id)values('" + group + "')returning id");
  await as(c);
  assert.equal(await val("select group_access('" + groupId + "')"), null);
  await as(b);
  assert.equal(await val("select group_access('" + groupId + "')"), groupId);
  await assert.rejects(q("select manage_group('" + group + "','promote','" + b + "')"));
  await q("insert into contacts(peer,blocked)values('" + a + "',true)");
  await as(a);
  await assert.rejects(secure('blocked'));
  await q("select manage_group('" + group + "','remove','" + b + "')");
  await as(b);
  assert.equal(await val("select group_access('" + groupId + "')"), null);
  await q('delete from contacts');
  await q("select register_device('" + 'c'.repeat(64) + "','new')");
  await assert.rejects(q("select device_status('" + 'c'.repeat(64) + "',true)"));
  await db.exec("reset role;select signed_action('" + b + "','" + fb + "','" + 'c'.repeat(64) + "',true)");
  await as(a);
  await assert.rejects(secure('obsolete'));
  await as(a);
  await q("select contact_action('" + b + "','send')");
  await as(c);
  assert.equal(await val('select count(*)::int from contact_requests'), 0);
  await assert.rejects(q("select contact_action('" + a + "','accept')"));
  await as(b);
  await q("select contact_action('" + a + "','accept')");
  await assert.rejects(q("select contact_action('" + a + "','accept')"));
  assert.equal(await val("select count(*)::int from contacts where peer='" + a + "'"), 1);
  await q("select device_seen('" + fa + "','fake','spoof')");
  await as(a);
  assert.equal(await val("select label from devices where fp='" + fa + "'"), null);
  await as(c);
  assert.equal(await val("select group_heartbeat('" + groupId + "')"), false);
  await assert.rejects(q("select reconcile_group('" + groupId + "')"));
  await as(a);
  assert.equal(await val("select group_heartbeat('" + groupId + "')"), true);
  await db.exec('reset role');
  assert.deepEqual(await val("select reconcile_group('" + groupId + "')"), [a]);
  await db.exec("update group_calls set host_seen=now()-interval '5 minutes' where id='" + groupId + "'");
  assert.deepEqual(await val("select reconcile_group('" + groupId + "')"), []);
  assert.equal(
    await val("select count(*)::int from group_events where cid='" + groupId + "' and member='" + b + "'"),
    1,
  );
  await as(a);
  await assert.rejects(
    q(
      "insert into mode_windows(user_id,mode,starts,ends,zone) values('" +
        a +
        "','deep',now(),now()+interval '1 hour','unknown/timezone')",
    ),
  );
  await q(
    "insert into mode_windows(user_id,mode,starts,ends,zone,repeat_days) values('" +
      a +
      "','deep',now()-interval '10 days',now()-interval '10 days'+interval '1 hour','Asia/Kolkata',1)",
  );
  await db.exec('reset role;select advance_modes()');
  assert.equal(await val('select ends>now() from mode_windows limit 1'), true);
  await db.exec(
    "create table auth.sessions(id uuid,user_id uuid,created_at timestamptz,user_agent text);insert into auth.sessions values('" +
      b +
      "','" +
      a +
      "',now(),'test'),('" +
      c +
      "','" +
      c +
      "',now(),'other');set request.jwt.claims='{\"session_id\":\"" +
      b +
      '"}\'',
  );
  await as(a);
  await q('select observe_login()');
  await q('select observe_login()');
  assert.equal(await val('select count(*)::int from session_inventory()'), 1);
  assert.equal(await val("select count(id)::int from alerts where kind='login'"), 1);
  await db.close();
});
