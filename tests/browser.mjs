// Two separate browser contexts and genuine WebRTC. Stub Supabase transport only.
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
let stub = true;
const server = createServer((req, res) => {
  const path = req.url === '/' ? '/index.html' : req.url;
  if (path.includes('..')) return res.writeHead(403).end();
  try {
    let data = readFileSync('www' + path);
    res.setHeader(
      'Content-Type',
      path.endsWith('.js')
        ? 'text/javascript'
        : path.endsWith('.css')
          ? 'text/css'
          : path.endsWith('html')
            ? 'text/html'
            : 'image/png',
    );
    if (path === '/src/config/runtimeConfig.js')
      data = "export const RUNTIME_CONFIG={supabaseUrl:'https://test.invalid',supabaseAnonKey:'test'}";
    if (stub && path === '/src/services/supabaseClient.js')
      data =
        'export async function getSupabaseClient(){return window.sb};export function getSignedStorageUrl(){};export function uploadToSupabaseBucket(){};export function removeFromSupabaseBucket(){}';
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({
  channel: process.env.BROWSER || 'chrome',
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ],
});
const pages = [],
  errors = [];
let call;
try {
  const devices = [],
    sent = [];
  for (const id of ['a', 'b']) {
    const page = await browser.newPage({
      serviceWorkers: 'block',
      viewport: { width: id === 'a' ? 1200 : 390, height: 820 },
    });
    pages.push(page);
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => {
      console.error(e);
      errors.push(e.message);
    });
    await page.route('https://**', (r) => r.abort());
    await page.exposeFunction('signal', async (name, args) => {
      if (name === 'dial')
        call = {
          id: 'call',
          caller: 'a',
          callee: 'b',
          state: 'ringing',
          space_id: 'dm',
          video: args.cam,
          offer: args.sdp,
          created_at: new Date().toISOString(),
        };
      else call = { ...call, state: args.action === 'accept' ? 'accepted' : 'ended', answer: args.sdp };
      const row = { ...call };
      setTimeout(
        () =>
          Promise.all(pages.map((p) => p.evaluate((r) => window.signalEvent({ new: r }), row))).catch(
            () => {},
          ),
        40,
      );
      return 'call';
    });
    await page.exposeFunction('register', (d) => {
      devices.push({ ...d, owner: id, status: 'active' });
      return 'active';
    });
    await page.exposeFunction('directory', () => devices);
    await page.exposeFunction('post', async (row) => {
      sent.push(row);
      for (const p of pages) if (p !== page) await p.evaluate((r) => window.receive({ new: r }), row);
    });
    await page.addInitScript((id) => {
      const users = ['a', 'b'].map((id) => ({ id, display_name: 'User ' + id, handle: '@' + id }));
      const tables = {
        site_settings: {},
        space_members: ['dm', 'circle'].flatMap((space_id) =>
          users.map((p) => ({ profiles: p, user_id: p.id, space_id })),
        ),
        spaces: [
          { id: 'dm', name: 'Test', kind: 'direct' },
          { id: 'circle', name: 'Class', kind: 'circle' },
        ],
        messages: [],
      };
      function builder(data) {
        const result = { data };
        const x = new Proxy(
          { then: (ok, bad) => Promise.resolve(result).then(ok, bad) },
          {
            get(t, k) {
              if (k === 'then') return t.then;
              if (k === 'insert')
                return (row) => {
                  result.data = row;
                  tables.messages.push(row);
                  if (row.body) window.post({ ...row, cipher_version: 1 });
                  return x;
                };
              return () => x;
            },
          },
        );
        return x;
      }
      window.sb = {
        auth: {
          getSession: () => ({ data: { session: { user: { id } } } }),
          onAuthStateChange: () => ({ data: {} }),
        },
        from: (t) => builder(tables[t] || []),
        rpc: (name, args) =>
          name === 'my_spaces'
            ? builder(tables.space_members.filter((x) => x.user_id === id))
            : name === 'register_device'
              ? { throwOnError: async () => ({ data: await window.register(args) }) }
              : name === 'space_devices'
                ? { throwOnError: async () => ({ data: await window.directory() }) }
                : name === 'search_profiles'
                  ? builder([users[1]])
                  : name === 'my_settings'
                    ? builder(users.find((u) => u.id === id))
                    : { throwOnError: async () => ({ data: await window.signal(name, args) }) },
        functions: { invoke: async () => ({ data: { iceServers: [] } }) },
        channel: () => ({
          on(t, filter, cb) {
            if (filter.table === 'messages' && filter.event === 'INSERT') window.receive = cb;
            if (filter.table === 'calls') window.signalEvent = cb;
            return this;
          },
          subscribe() {
            return this;
          },
        }),
      };
    }, id);
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.locator('.chat-row').first().click();
    await page.waitForSelector('[data-action="tools"]');
  }
  const [a, b] = pages;
  assert.equal(devices.length, 2);
  await a.locator('#oye-composer-input').fill('Hello <img src=x onerror=alert()>');
  await a.locator('[data-action=send-normal]').click();
  await a.waitForSelector('.msg-row.out .tick-btn:disabled');
  assert.equal(await a.locator('.bubble-text img').count(), 0);
  await b.locator('.bubble-text').first().waitFor();
  assert.match(await b.locator('.bubble-text').first().textContent(), /Hello/);
  assert.ok(!JSON.stringify(sent).includes('Hello'));
  console.log('PASS two-context encrypted delivery and no clear text in captured row');
  await a.locator('[data-action=tools]').click();
  await a.locator('dialog input[type=search]').fill('Hello');
  await a.locator('dialog section button').first().click();
  await a.context().setOffline(true);
  await a.locator('#oye-composer-input').fill('Retry me');
  await a.locator('[data-action=send-normal]').click();
  await a.getByText('Queued', { exact: true }).waitFor();
  assert.ok(!(await a.evaluate(() => JSON.stringify(localStorage).includes('Retry me'))));
  await a.context().setOffline(false);
  await a.getByText('Queued', { exact: true }).waitFor({ state: 'hidden' });
  console.log('PASS send, escaping, search, offline queue and reconnect');
  for (const kind of ['audio', 'video']) {
    await a.locator('[data-action=' + kind + '-call]').click();
    await b.locator('#accept').click();
    for (const p of pages)
      await p.waitForFunction((kind) => {
        const stream = document.querySelector('.oye-call video')?.srcObject;
        return (
          stream?.getAudioTracks().some((t) => !t.muted) &&
          (kind === 'audio' || stream.getVideoTracks().some((t) => !t.muted))
        );
      }, kind);
    await a.locator('#mute').click();
    assert.equal(
      await a
        .locator('.oye-call video')
        .last()
        .evaluate((v) => v.srcObject.getAudioTracks()[0].enabled),
      false,
    );
    await b.locator('#end').click();
    await a.waitForSelector('.oye-call', { state: 'detached' });
    console.log('PASS', kind, 'bidirectional remote tracks, mute and hangup');
  }
  for (const p of pages)
    await p.evaluate(async () => {
      const { store } = await import('/src/state/store.js');
      store.openSpace('circle');
    });
  await a.locator('#oye-composer-input').fill('Group message');
  await a.locator('[data-action=send-normal]').click();
  await b
    .locator('.bubble-text')
    .getByText('Group message')
    .or(b.locator('.bubble-text').filter({ hasText: 'Group message' }))
    .first()
    .waitFor();
  console.log('PASS encrypted group path');
  await a.evaluate(async () => {
    const { store } = await import('/src/state/store.js');
    const { receipt } = await import('/src/components/Receipt.js');
    receipt(store.getSpace('circle'));
  });
  await a.locator('.receipt-dialog [role=status]').filter({ hasText: 'page(s)' }).waitFor();
  await a.locator('.receipt-dialog #expand').click();
  assert.equal(await a.locator('.receipt-dialog.expanded canvas').count(), 1);
  await a.keyboard.press('Escape');
  await a.locator('[data-action="space-tab"][data-tab="shelf"]').first().click();
  await a.locator('#shelf-search input').fill('trip');
  await a.locator('#shelf-search button').click();
  await a.locator('[data-action="space-tab"][data-tab="stream"]').first().click();
  console.log('PASS local receipt canvas, expanded preview and Shelf navigation');
  const qr = await a.evaluate(async () => {
    const { verifyFingerprint } = await import('/src/components/Verify.js');
    const { current } = await import('/src/services/vault.js');
    await verifyFingerprint(current().fp);
    return document.querySelector('dialog[open] canvas').toDataURL();
  });
  await a
    .locator('dialog[open] input[type=file]')
    .setInputFiles({
      name: 'fingerprint.png',
      mimeType: 'image/png',
      buffer: Buffer.from(qr.split(',')[1], 'base64'),
    });
  await a.getByText('Fingerprint matches.').waitFor();
  await a.keyboard.press('Escape');
  const encrypted = await a.evaluate(async () => {
    const { store } = await import('/src/state/store.js');
    const vault = await import('/src/services/vault.js');
    const index = await import('/src/services/search.js');
    await index.refreshIndex(store.state, vault);
    const raw = await new Promise((ok, no) => {
      const req = indexedDB.open('oye-private-12');
      req.onsuccess = () => {
        const r = req.result
          .transaction('vault')
          .objectStore('vault')
          .get(vault.current().uid + '/search/space/circle');
        r.onsuccess = () => ok(r.result);
        r.onerror = no;
      };
    });
    return (
      raw?.data instanceof ArrayBuffer &&
      raw?.iv?.length === 12 &&
      index.searchSpace('circle', 'Group message', false).length > 0
    );
  });
  assert.ok(encrypted);
  console.log('PASS QR generation and local comparison, protected IndexedDB search');

  for (const [width, height] of [
    [320, 600],
    [390, 820],
    [820, 390],
    [768, 1024],
    [960, 730],
    [1280, 820],
  ]) {
    await a.setViewportSize({ width, height });
    assert.ok(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    const box = await a.locator('#oye-composer-input').boundingBox();
    assert.ok(box && box.width > 35 && box.x >= 0 && box.y < height, 'Composer outside viewport ' + width);
  }
  console.log('PASS six responsive viewport checks');
  await a.locator('[data-action=new-space]').first().click();
  await a.locator('[data-tab=group]').click();
  await a.selectOption('#cloud-group-kind', 'finite');
  await a.locator('#modal-cloud-group-form [name=name]').fill('Trip');
  await a.locator('#cloud-group-member-search').fill('User');
  await a.locator('[data-action=add-group-member]').click();
  assert.equal(await a.inputValue('#cloud-group-kind'), 'finite');
  assert.equal(await a.inputValue('#modal-cloud-group-form [name=name]'), 'Trip');
  await a.locator('[data-action=close-modal]').first().click();
  console.log('PASS group draft survives member selection');
  await a
    .locator('[data-action=open-settings]')
    .first()
    .evaluate((b) => b.click());
  await a.locator('#change').click();
  await a.locator('dialog input[type=tel]').fill('12');
  await a.locator('dialog [type=submit]').click();
  await a.getByText('Enter a valid mobile number.').waitFor();
  stub = false;
  const login = await browser.newPage({ serviceWorkers: 'block' });
  login.on('pageerror', (e) => errors.push(e.message));
  await login.route('https://**', (r) => r.abort());
  await login.route('https://test.invalid/**', (r) =>
    r.fulfill({ json: { allow_signups: true }, headers: { 'access-control-allow-origin': '*' } }),
  );
  await login.goto('http://127.0.0.1:' + server.address().port);
  await login.locator('#phone-auth').click();
  await login.locator('dialog input[type=tel]').fill('+14155550101');
  const request = login.waitForRequest((r) => r.method() === 'POST' && r.url().includes('/auth/v1/otp'));
  await login.locator('dialog button[type=submit]').click();
  assert.equal((await request).postDataJSON().phone, '+14155550101');
  console.log('PASS bundled SDK sends E.164 to intercepted Auth endpoint');
  assert.deepEqual(errors, []);
  console.log('PASS phone input rejection');
} finally {
  await browser.close();
  server.close();
}
