import { local, discardDraft, materialize, current as sessionKey } from './vault.js';
import { storageAdapter, cleanMedia } from './storageAdapter.js';
const key = (m) => 'oye.pending.' + m.senderId + '.' + m.id;
async function save(m) {
  await local(key(m), { ...m, attachments: cleanMedia(m.attachments), voiceUrl: '' });
  localStorage.setItem(key(m), 'sealed');
}
export async function enqueue(store, m) {
  m.pending = true;
  m.intended =
    store
      .getSpace(m.spaceId)
      ?.memberProfiles?.map((x) => x.id)
      .sort() || [];
  try {
    await save(m);
  } catch {
    m.volatile = true;
    store.toast('Outbox storage full. Keep this tab open.');
  }
  store.emit();
  return flush(store);
}
export async function restore(store) {
  const id = store.state.user.id;
  for (const k of Object.keys(localStorage).filter((k) => k.startsWith('oye.pending.' + id + '.'))) {
    try {
      const raw = localStorage.getItem(k);
      const m = raw === 'sealed' ? await local(k) : JSON.parse(raw);
      if (!m || m.senderId !== id) continue;
      if (raw !== 'sealed') {
        m.failed = true;
        await save(m);
      }
      const list = store.state.messages[m.spaceId];
      if (!list) continue;
      const previous = list.find((x) => x.id === m.id);
      if (!previous) {
        const open = (a) => materialize(a).catch(() => ({ ...a, url: '' }));
        m.attachments = await Promise.all((m.attachments || []).map(open));
        if (m.voiceItem) {
          m.voiceItem = await open(m.voiceItem);
          m.voiceUrl = m.voiceItem.url;
        }
        list.push(m);
      } else if (!previous.pending) {
        localStorage.removeItem(k);
        await local(k, null);
      }
    } catch {
      store.toast('A local pending message could not be opened');
    }
  }
}
let busy = false;
export async function flush(store) {
  return navigator.locks
    ? navigator.locks.request('oye-flush', { ifAvailable: true }, (lock) => (lock ? submit(store) : null))
    : submit(store);
}
async function submit(store) {
  if (busy || !navigator.onLine || !store.isCloudAuthenticated()) return;
  busy = true;
  try {
    for (const m of Object.values(store.state.messages)
      .flat()
      .filter((m) => m.pending && !m.failed)
      .sort((a, b) => a.createdAt - b.createdAt)) {
      if (m.senderId !== store.state.user.id) break;
      if (!m.volatile && !localStorage.getItem(key(m))) continue;

      try {
        if (sessionKey()?.uid !== m.senderId) break;
        if (
          m.intended &&
          JSON.stringify(m.intended) !==
            JSON.stringify(
              store
                .getSpace(m.spaceId)
                ?.memberProfiles?.map((p) => p.id)
                .sort(),
            )
        )
          throw Object.assign(Error('Members changed. Retry only after reviewing the roster.'), {
            permanent: true,
          });
        if (m.priority === 'oye' && Date.now() - m.createdAt > 300000) throw { permanent: true };
        const row = await storageAdapter.syncMessageToCloud(m, (n, count, bytes, total) => {
          m.progress = n
            ? `${n}/${count} · ${Math.floor((100 * bytes) / total)}% · ${bytes.toLocaleString()} / ${total.toLocaleString()} B`
            : '';
          if (count || m.voiceItem || m.attachments.length) store.emit();
        });
        if (sessionKey()?.uid !== m.senderId) break;
        localStorage.removeItem(key(m));
        await local(key(m), null);
        const current = store.state.messages[m.spaceId]?.find((x) => x.id === m.id);
        if (current) {
          current.pending = false;
          current.createdAt = Date.parse(row.created_at);
        }
      } catch (e) {
        if (sessionKey()?.uid !== m.senderId) break;
        m.progress = '';
        if (!e.permanent && !/device|identit|member/i.test(e.message)) {
          store.emit();
          break;
        }
        if (!e.permanent) store.toast(e.message);
        m.failed = true;
        try {
          await save(m);
        } catch {}
        store.toast('Message rejected or alert expired. Check the conversation.');
      }
      store.emit();
    }
  } finally {
    busy = false;
  }
}
export function discard(store, m) {
  if (m.failed) {
    local(key(m), null);
    discardDraft([...(m.attachments || []), m.voiceItem]).catch(() => {});
  }
  if (!m.failed) return;
  localStorage.removeItem(key(m));
  store.state.messages[m.spaceId] = store.state.messages[m.spaceId].filter((x) => x !== m);
  store.emit();
}
