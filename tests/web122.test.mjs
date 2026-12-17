import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { runInNewContext } from 'node:vm';
import { Index } from '../src/services/search.js';
import { sendFile } from '../src/services/transfer.js';
import { topics, catchUp, resources, completion } from '../src/services/insights.js';

test('persistent postings survive restore and remove edits, Ink, removed messages and replies', () => {
  const idx = new Index(),
    sp = { name: 'Arun' },
    m = {
      id: 'm',
      text: 'Pune',
      createdAt: 12,
      senderName: 'Ravi',
      acknowledgedBy: ['me'],
      attachments: [{ name: 'ticket.pdf' }],
      threads: [{ text: 'Confirm seats' }],
      ribbonId: 'r',
      transcript: 'TAXI',
    };
  const ribbons = { r: { summary: { overview: 'Trip decisions' } } };
  idx.sync(sp, [m], ribbons, 'me');
  const restored = new Index(JSON.parse(JSON.stringify(idx.snapshot())));
  restored.sync(sp, [m], ribbons, 'me');
  for (const term of ['pu', 'ravi', 'ARUN', 'Taxi', 'ticket', 'seats', 'decisions'])
    assert.equal(restored.query(term, true).length, 1);
  m.text = 'Mumbai';
  m.threads = [];
  restored.sync(sp, [m], {}, 'me');
  for (const term of ['Pune', 'seats', 'decisions']) assert.equal(restored.query(term).length, 0);
  m.inked = {};
  restored.sync(sp, [m], {}, 'me');
  assert.equal(restored.query('Mumbai').length, 0);
  restored.sync(sp, [], {}, 'me');
  assert.equal(restored.terms.size, 0);
});
test('resumable encrypted transfer reports bytes and aborts in flight', async () => {
  let sent,
    stopped = false,
    opts;
  class Upload {
    constructor(file, o) {
      opts = o;
    }
    start() {
      opts.onProgress(7, 30);
    }
    abort() {
      stopped = true;
      return Promise.resolve();
    }
  }
  const ctrl = new AbortController(),
    origin = 'https://example.invalid',
    resume = origin + '/storage/v1/upload/resumable/id';
  const promise = sendFile({
    Upload,
    blob: new Blob(['cipher']),
    origin,
    resume,
    report: (a, b) => (sent = [a, b]),
    signal: ctrl.signal,
  });
  assert.equal(opts.uploadUrl, resume);
  assert.deepEqual(sent, [7, 30]);
  assert.throws(() => opts.onBeforeRequest({ getURL: () => 'https://other.invalid/' }));
  ctrl.abort();
  await assert.rejects(promise);
  assert.ok(stopped);
});
function handler(env, fetch, allowed = true) {
  let run;
  const source = readFileSync('supabase/functions/summarize-ribbon/index.ts', 'utf8').replace(
    /^import .*?;\s*/,
    '',
  );
  runInNewContext(transformSync(source, { loader: 'ts' }).code, {
    Deno: { env: { get: (k) => env[k] }, serve: (f) => (run = f) },
    console: { info() {} },
    Response,
    AbortSignal,
    setTimeout,
    fetch,
    createClient: () => ({ rpc: () => ({ data: allowed, throwOnError: () => {} }) }),
  });
  return (body = {}, secret) =>
    run(
      new Request('https://example.invalid', {
        method: 'POST',
        headers: secret ? { 'x-oye-diagnostic': secret } : {},
        body: JSON.stringify(body),
      }),
    );
}
const messages = ['Confirmed: Meet at noon.', 'Action: Sam will reserve the room by Friday.'];
const response = () => ({
  decisions: [messages[0]],
  actions: [messages[1]],
  questions: [],
  dates: [],
  locations: [],
  suggestions: [],
  files: [],
  unresolved: [],
  links: [],
  annotations: [
    { source: 1, related: 0, owner: 'Sam', deadline: 'Friday', kind: 'Action', topic: 'room', relevance: 4 },
  ],
});
const provider = (obj) => Response.json({ choices: [{ message: { content: JSON.stringify(obj) } }] });
test('server settings alone activate Gemini-compatible primary, strict diagnostic and fallback', async () => {
  const env = { AI_DIAGNOSTIC_SECRET: 'synthetic' },
    calls = [];
  const run = handler(env, async (url, opts) => {
    calls.push([url, JSON.parse(opts.body).model, opts.headers.Authorization]);
    const obj = response();
    if (env.PRIMARY_MODEL === 'invalid' && url.includes('googleapis')) obj.annotations[0].owner = 'Invented';
    return provider(obj);
  });
  const input = { texts: messages, sid: 's' };
  assert.equal((await run(input)).status, 503);
  assert.equal((await run({}, 'bad')).status, 403);
  Object.assign(env, { PRIMARY_MODEL: 'selected-model', PRIMARY_KEY: 'test-only' });
  assert.equal((await (await run(input)).json()).provider, 'PRIMARY');
  assert.deepEqual(calls[0], [
    'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    'selected-model',
    'Bearer test-only',
  ]);
  assert.equal((await (await run({}, 'synthetic')).json()).PRIMARY, 'Verified');
  Object.assign(env, {
    PRIMARY_MODEL: 'invalid',
    FALLBACK_MODEL: 'alternate',
    FALLBACK_KEY: 'test-alt',
    FALLBACK_URL: 'https://other.invalid/chat',
  });
  assert.equal((await (await run(input)).json()).provider, 'FALLBACK');
  assert.deepEqual(calls.at(-1), ['https://other.invalid/chat', 'alternate', 'Bearer test-alt']);
  let invoked = false;
  assert.equal(
    (
      await handler(
        env,
        () => {
          invoked = true;
        },
        false,
      )(input)
    ).status,
    403,
  );
  assert.equal(invoked, false);
});
test('semantic source links rank deadlines and distinguish proposed events', () => {
  const sp = { id: 'x', kind: 'finite', owner: true, name: 'Event' };
  const m = (id, text, ai) => ({
    id,
    spaceId: sp.id,
    senderId: 'other',
    text,
    createdAt: id,
    semantic: { text, ...ai },
  });
  const list = [
    { ...m(1, 'Booking', { kind: 'Discussion' }), ribbonId: 't' },
    m(2, 'Consider noon', { kind: 'Proposed event', related: 1 }),
    m(3, 'Friday cutoff', { kind: 'Deadline', related: 1 }),
    m(4, 'Everyone finished', { kind: 'Goal evidence' }),
  ];
  assert.equal(topics(list, { t: {} }).get('t').items.length, 2);
  assert.match(resources(list, '', 'events')[0].title, /Proposed/);
  assert.equal(completion(sp, list).id, 4);
  assert.equal(catchUp({ spaces: [sp], user: { id: 'me' }, messages: { x: list } })[0].items[0].id, 3);
});
test('entire public bundle excludes server credential variables', () => {
  for (const path of readdirSync('www', { recursive: true }).filter((x) =>
    /\.(js|html|json|css|mjs)$/.test(x),
  )) {
    const text = readFileSync('www/' + path, 'utf8');
    assert.ok(
      !/SUPABASE_SERVICE_ROLE_KEY|PRIMARY_KEY|FALLBACK_KEY|STT_KEY|TURN_SECRET|VAPID_PRIVATE|SFU_SECRET|GROUP_SWEEP_SECRET|AI_DIAGNOSTIC_SECRET/.test(
        text,
      ),
      path,
    );
  }
});

test('transcription checks settings, consent, language and actual format before invoking provider', async () => {
  const env = {},
    requests = [];
  let run,
    diagnose,
    allow = false;
  const source = readFileSync('supabase/functions/transcribe/index.ts', 'utf8')
    .split('\n')
    .slice(1)
    .join('\n');
  runInNewContext(transformSync(source, { loader: 'ts' }).code, {
    serve: (handler, diagnostic) => {
      run = handler;
      diagnose = diagnostic;
    },
    File,
    FormData,
    AbortSignal,
    env: (k) => env[k],
    fetch: async (url, opt) => {
      requests.push([url, opt.body.get('language'), opt.body.get('file').name]);
      return Response.json({ text: 'Tuesday at ten' });
    },
  });
  const sb = { rpc: () => ({ data: allow, throwOnError: () => {} }) };
  const form = new FormData();
  form.set('file', new File(['mock audio'], 'test.wav', { type: 'audio/wav' }));
  form.set('language', 'hi');
  form.set('sid', 's');
  const req = () => new Request('https://test.invalid', { method: 'POST', body: form });
  assert.match((await run(req(), sb)).error, /key/);
  Object.assign(env, { STT_MODEL: 'chosen', STT_KEY: 'dummy', STT_URL: 'https://example.invalid/audio' });
  await assert.rejects(run(req(), sb));
  assert.equal(requests.length, 0);
  allow = true;
  assert.equal((await run(req(), sb)).text, 'Tuesday at ten');
  assert.deepEqual(requests[0], [env.STT_URL, 'hi', 'note.wav']);
  assert.equal(
    (
      await diagnose(
        new Request('https://test.invalid', {
          method: 'POST',
          body: new Blob(['sample'], { type: 'audio/wav' }),
        }),
      )
    ).STT,
    'Verified',
  );
});
