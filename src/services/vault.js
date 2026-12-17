import { Upload } from '../vendor.js';
import { getCloudConfig } from '../config/env.js';
import { sendFile } from './transfer.js';
import { identity, seal, open, randomSecret, lockBytes, unlockBytes, readPublic, readSecret } from './pgp.js';
import { getSupabaseClient } from './supabaseClient.js';
let active, db, opening;
const enc = new TextEncoder(),
  dec = new TextDecoder();
const urls = new Map();
export const current = () => active;
async function record(key, value) {
  if (!db)
    db = await (opening ??= new Promise((resolve, reject) => {
      const r = indexedDB.open('oye-private-12', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('vault');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    }));
  return new Promise((resolve, reject) => {
    const tx = db.transaction('vault', value === undefined ? 'readonly' : 'readwrite'),
      s = tx.objectStore('vault');
    const r = value === undefined ? s.get(key) : value === null ? s.delete(key) : s.put(value, key);
    tx.oncomplete = () => resolve(r.result);
    tx.onabort = () => reject(tx.error);
  });
}
async function crypt(key, label, data, iv = crypto.getRandomValues(new Uint8Array(12))) {
  const opts = { name: 'AES-GCM', iv, additionalData: enc.encode(label) };
  return { iv, data: await crypto.subtle.encrypt(opts, key, enc.encode(JSON.stringify(data))) };
}
async function clear(key, label, { iv, data }) {
  return JSON.parse(
    dec.decode(
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(label) }, key, data),
    ),
  );
}
export async function local(label, value) {
  const { uid, key } = active,
    k = uid + '/' + label;
  if (value === undefined) {
    const v = await record(k);
    return v ? clear(key, k, v) : null;
  }
  return record(k, value === null ? null : await crypt(key, k, value));
}
export function browserLabel() {
  const ua = navigator.userAgent;
  return (
    (/Mobile|Android/i.test(ua) ? 'Mobile' : 'Desktop') +
    ' · ' +
    (/Edg\//.test(ua)
      ? 'Edge'
      : /Firefox/.test(ua)
        ? 'Firefox'
        : /Chrome/.test(ua)
          ? 'Chrome'
          : /Safari/.test(ua)
            ? 'Safari'
            : 'Browser')
  );
}
export async function initVault(uid, rotate = false) {
  const run = async () => {
    const sb = await getSupabaseClient();
    const slot = 'device/' + uid;
    let device = await record(slot);
    if (!device || rotate) {
      const pair = await identity(),
        key =
          device?.key ||
          (await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
      const previous = device ? [...(device.previous || []), device.secret] : [];
      device = { key, previous, secret: await crypt(key, slot, pair.privateKey.armor()) };
      await record(slot, device);
    }
    const keys = await Promise.all(
      [device.secret, ...device.previous].map(async (v) => readSecret(await clear(device.key, slot, v))),
    );
    const priv = keys[0],
      fp = priv.getFingerprint();
    const { data } = await sb.rpc('register_device', { fp, armour: priv.toPublic().armor() }).throwOnError();
    Promise.resolve(sb.rpc('observe_login')).catch(() => {});
    if (data !== 'revoked')
      Promise.resolve(sb.rpc('device_seen', { key_id: fp, agent: browserLabel() })).catch(() => {});
    active = { uid, keys, key: device.key, fp, status: data, priv };
    return active;
  };
  return navigator.locks ? navigator.locks.request('oye-keys-' + uid, run) : run();
}
window.addEventListener('oye-logout', () => {
  active = null;
  for (const url of urls.values()) URL.revokeObjectURL(url);
  urls.clear();
});
export async function directory(sid) {
  const sb = await getSupabaseClient();
  return (await sb.rpc('space_devices', { sid }).throwOnError()).data;
}
const cache = new Map();
async function parse(d) {
  if (!cache.has(d.fp)) {
    const key = await readPublic(d.armour);
    if (key.getFingerprint() !== d.fp) throw Error('Identity mismatch');
    cache.set(d.fp, key);
  }
  return cache.get(d.fp);
}
export async function trust(sid, rows, accept = false) {
  const list = rows
    .filter((x) => x.status === 'active')
    .map((x) => x.owner + ':' + x.fp)
    .sort()
    .join('|');
  const prior = await local('pins/' + sid);
  if (prior && prior !== list && !accept)
    throw Error('Device identities changed. Review fingerprints under Search & info.');
  if (!prior || accept) await local('pins/' + sid, list);
}
export async function wrap(sid, id, kind, value) {
  const v = active,
    rows = await directory(sid);
  if (rows.some((x) => !x.fp) || !rows.some((x) => x.fp === v.fp && x.status === 'active'))
    throw Error('Every member needs an approved encryption device');
  await trust(sid, rows);
  const live = rows.filter(
    (x) =>
      x.status === 'active' && (!['private-topic', 'private-analysis'].includes(kind) || x.owner === v.uid),
  );
  const audience = live.map((x) => x.fp).sort();
  const box = await seal(
    v.priv,
    await Promise.all(live.map(parse)),
    [1, sid, id, kind, v.uid, v.fp, audience],
    value,
  );
  if (active !== v) throw Error('Device changed');
  return JSON.stringify({ v: 1, fp: v.fp, audience, box });
}
export async function unwrap(sid, id, kind, owner, body, rows) {
  const e = JSON.parse(body),
    v = active;
  rows = rows || (await directory(sid));
  const d = rows.find((x) => x.fp === e.fp && x.owner === owner);
  if (!d || e.v !== 1) throw Error('Unknown signer');
  const key = await parse(d);
  for (const secret of v.keys) {
    if (e.audience.includes(secret.getFingerprint()))
      return open(secret, key, [1, sid, id, kind, owner, e.fp, e.audience], e.box);
  }
  throw Error('No key');
}
export const refs = (items) =>
  items.map(({ storageBucket, storagePath }) => ({ storageBucket, storagePath }));
export function payload(m) {
  return {
    text: m.text,
    attachments: (m.attachments || []).map(({ url, ...a }) => a),
    voiceDurationSec: m.voiceDurationSec || 0,
    transcript: m.transcript || '',
    forwarded: !!m.forwarded,
  };
}
export async function prepareFile(file, bucket, limit) {
  if (
    !file.size ||
    file.size > Math.min(24, limit) * 1048576 ||
    /\.(exe|bat|cmd|msi|ps1|js|html?|svg|apk|scr|lnk)$/i.test(file.name)
  )
    throw Error('Unsupported file or size. Maximum 24 MiB.');
  const id = crypto.randomUUID(),
    path = active.uid + '/' + id,
    secret = randomSecret();
  const encrypted = await lockBytes(new Uint8Array(await file.arrayBuffer()), secret);
  await record('file/' + path, new Blob([encrypted], { type: 'application/octet-stream' }));
  const url = URL.createObjectURL(file);
  urls.set(path, url);
  return {
    secret,
    id,
    storagePath: path,
    storageBucket: bucket,
    url,
    name: file.name,
    size: file.size,
    mime: file.type,
    kind: /^(image|video|audio)\//.test(file.type) ? file.type.split('/')[0] : 'file',
  };
}
export async function discardDraft(items) {
  for (const a of items) {
    if (!active || !a?.storagePath?.startsWith(active.uid + '/')) continue;
    await record('file/' + a.storagePath, null);
    await local('resume/' + a.storagePath, null);
    const sb = await getSupabaseClient();
    if (sb) await sb.rpc('drop_upload', { path_input: a.storagePath });
    if (urls.has(a.storagePath)) {
      URL.revokeObjectURL(urls.get(a.storagePath));
      urls.delete(a.storagePath);
    }
  }
}
const sending = new Map();
export function pauseUpload(id) {
  sending.get(id)?.abort();
}
window.addEventListener('oye-logout', () => {
  for (const control of sending.values()) control.abort();
  sending.clear();
});
export async function upload(items, progress = () => {}, id) {
  if (!items?.length) return;
  const sb = await getSupabaseClient(),
    v = active,
    controller = new AbortController();
  const { supabaseUrl, supabaseAnonKey } = getCloudConfig();
  if (id) sending.set(id, controller);
  try {
    for (const [i, a] of items.entries()) {
      const path = a.storagePath,
        k = 'file/' + path,
        blob = await record(k);
      if (!blob) continue;
      if (active !== v || !path.startsWith(v.uid + '/')) throw Error('Device changed');
      const {
        data: { session },
      } = await sb.auth.getSession();
      if (!session || session.user.id !== v.uid) throw Error('Session expired');
      const handle = 'resume/' + path;
      await sb.rpc('reserve_upload', { path_input: path, bucket_input: a.storageBucket }).throwOnError();
      let saved = Promise.resolve(),
        last = 0;
      try {
        await sendFile({
          Upload,
          blob,
          path,
          bucket: a.storageBucket,
          origin: new URL(supabaseUrl).origin,
          token: session.access_token,
          apikey: supabaseAnonKey,
          resume: await local(handle),
          remember: (url) => {
            if (v === active) saved = local(handle, url).catch(() => {});
          },
          report: (n, total) => {
            if (Date.now() - last > 140 || n === total) {
              progress(i + 1, items.length, n, total);
              last = Date.now();
            }
          },
          signal: controller.signal,
        });
      } catch (e) {
        await saved;
        if (v !== active) throw Error('Device changed');
        if ([404, 410].includes(e.status)) await local(handle, null);
        if (e.status !== 409) throw e;
        const { data, error } = await sb.storage.from(a.storageBucket).download(path);
        if (error || data.size !== blob.size) throw e;
        await unlockBytes(new Uint8Array(await data.arrayBuffer()), a.secret);
      }
      await saved;
      if (v !== active) throw Error('Device changed');
      await local(handle, null);
      await record(k, null);
    }
  } finally {
    if (id) sending.delete(id);
  }
}
export async function materialize(a) {
  if (
    !a.secret ||
    !['oye-voice', 'oye-media'].includes(a.storageBucket) ||
    !a.storagePath?.match(/^[a-f0-9-]{36}\/[a-f0-9-]{36}$/)
  )
    return { ...a, url: '' };
  const path = a.storagePath;
  if (!urls.has(path)) {
    const sb = await getSupabaseClient();
    const cached = path.startsWith(active.uid + '/') ? await record('file/' + path) : null;
    const { data, error } = cached ? { data: cached } : await sb.storage.from(a.storageBucket).download(path);
    if (error || !data) throw Error('Media unavailable');
    const bytes = await unlockBytes(new Uint8Array(await data.arrayBuffer()), a.secret);
    const type = /^(image\/(jpeg|png|webp|gif)|audio\/[\w.-]+|video\/[\w.-]+)$/i.test(a.mime)
      ? a.mime
      : 'application/octet-stream';
    urls.set(path, URL.createObjectURL(new Blob([bytes], { type })));
  }
  return { ...a, url: urls.get(path) };
}
export async function backup(state) {
  const password = randomSecret();
  const value = {
    version: 1,
    uid: active.uid,
    keys: active.keys.map((k) => k.armor()),
    spaces: state.spaces,
    messages: Object.fromEntries(
      Object.entries(state.messages).map(([sid, list]) => [
        sid,
        list.filter((m) => !m.inked && !m.pending && !m.locked),
      ]),
    ),
    ribbons: state.ribbons,
    parked: state.parkedDrops,
  };
  const bytes = await lockBytes(enc.encode(JSON.stringify(value)), password);
  if (
    prompt(
      'Keep this recovery key separate from the encrypted export. Copy it now, then press OK.',
      password,
    ) === null
  )
    return;
  download('oye-backup.pgp', new Blob([bytes]));
}
export async function recover(file, pass) {
  const v = active,
    slot = 'device/' + v.uid;
  const data = JSON.parse(dec.decode(await unlockBytes(new Uint8Array(await file.arrayBuffer()), pass)));
  if (data.uid !== v.uid || data.version !== 1) throw Error('Different account');
  const d = await record(slot);
  for (const key of data.keys) {
    const parsed = await readSecret(key);
    if (!(await parsed.isDecrypted())) throw Error('Invalid recovery key');
    if (v.keys.some((k) => k.getFingerprint() === parsed.getFingerprint())) continue;
    d.previous.push(await crypt(d.key, slot, key));
  }
  if (v !== active) throw Error('Account changed');
  for (const [sid, list] of Object.entries(data.messages || {})) {
    if (!Array.isArray(list)) throw Error('Invalid recovery archive');
    for (const m of list)
      if (
        m.type === 'voice' &&
        !m.inked &&
        typeof m.transcript === 'string' &&
        m.transcript &&
        m.spaceId === sid &&
        v === active
      )
        await local('transcript/' + m.id, m.transcript);
  }
  await record(slot, d);
  location.reload();
}
export function download(name, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

export function forgetMedia(msg) {
  for (const item of [...(msg.attachments || []), msg.voiceItem]) {
    const path = item?.storagePath;
    if (path && urls.has(path)) {
      URL.revokeObjectURL(urls.get(path));
      urls.delete(path);
    }
  }
  if (active) local('transcript/' + msg.id, null).catch(() => {});
}

export async function pruneVault(state, all = false) {
  const v = active;
  if (!v || !db || state.user.id !== v.uid) return;
  const uid = v.uid,
    live = new Set(),
    voices = new Set();
  for (const m of Object.values(state.messages).flat()) {
    if (m.type === 'voice') voices.add(m.id);
    for (const a of [...(m.attachments || []), m.voiceItem]) if (a?.storagePath) live.add(a.storagePath);
  }
  for (const d of state.parkedDrops || []) for (const a of d.attachments || []) live.add(a.storagePath);
  const ids = new Set(state.spaces.map((s) => s.id));
  const tx = db.transaction('vault', 'readwrite');
  const req = tx.objectStore('vault').openKeyCursor();
  req.onsuccess = () => {
    const c = req.result;
    if (!c || active !== v) return;
    const k = String(c.key),
      name = k.slice(uid.length + 1);
    if (
      k.startsWith(uid + '/') &&
      (all ||
        (name.startsWith('transcript/') && !voices.has(name.slice(11))) ||
        (name.startsWith('insights/') && !ids.has(name.slice(9))) ||
        (name.startsWith('search/space/') && !ids.has(name.slice(13))))
    )
      tx.objectStore('vault').delete(k);
    if (all && (k === 'device/' + uid || k.startsWith('file/' + uid + '/')))
      tx.objectStore('vault').delete(k);
    c.continue();
  };
  await new Promise((ok, no) => {
    tx.oncomplete = ok;
    tx.onabort = no;
  });
  if (all)
    for (const k of Object.keys(localStorage))
      if (k.startsWith('oye.pending.' + uid + '.') || k.startsWith('oye.park.' + uid + '.'))
        localStorage.removeItem(k);
  for (const [path, url] of urls)
    if (!live.has(path) && !(await record('file/' + path)) && active === v) {
      URL.revokeObjectURL(url);
      urls.delete(path);
    }
}
