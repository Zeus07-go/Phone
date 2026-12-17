import { transformSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';
test('AI handler retries a rate limit and rejects unsupported excerpts before fallback', async () => {
  const source = readFileSync('supabase/functions/summarize-ribbon/index.ts', 'utf8').replace(
    /^import .*?;\s*/,
    '',
  );
  const out = transformSync(source, { loader: 'ts' }).code;
  let handler,
    requests = 0,
    allowed = true;
  const obj = {
    suggestions: [],
    questions: ['Meet tomorrow?'],
    unresolved: [],
    dates: [],
    locations: [],
    links: [],
    files: [],
    actions: [],
    decisions: ['Meet tomorrow?'],
  };
  runInNewContext(out, {
    Response,
    AbortSignal,
    setTimeout,
    console: { info() {} },
    Deno: { env: { get: (k) => 'https://test.invalid/' + k }, serve: (f) => (handler = f) },
    createClient: () => ({
      rpc: () => ({
        data: allowed,
        throwOnError: () => {
          if (!allowed) throw Error();
        },
      }),
    }),
    fetch: async () => {
      requests++;
      if (requests === 1) return new Response(null, { status: 429 });
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify(requests === 2 ? { ...obj, questions: ['fabricated'] } : obj),
            },
          },
        ],
      });
    },
  });
  const invoke = () =>
    handler(
      new Request('https://test.invalid', {
        method: 'POST',
        body: JSON.stringify({ texts: ['Meet tomorrow?'] }),
      }),
    );
  const data = await (await invoke()).json();
  assert.equal(requests, 3);
  assert.equal(data.provider, 'FALLBACK');
  assert.deepEqual(data.points, ['questions · Meet tomorrow?']);
  allowed = false;
  assert.equal((await invoke()).status, 403);
  assert.equal(requests, 3);
});
test('public bundle excludes admin and backend secret names', () => {
  const files = ['src/vendor.js', 'src/main.js', 'src/config/runtimeConfig.js'];
  for (const file of files)
    assert.doesNotMatch(
      readFileSync('www/' + file, 'utf8'),
      /SUPABASE_SERVICE_ROLE_KEY|TURN_SECRET|PRIMARY_KEY|VAPID_PRIVATE|FCM_ACCOUNT/,
    );
  assert.throws(() => readFileSync('www/admin.html'), { code: 'ENOENT' });
});
