import { current, local, discardDraft } from './vault.js';
import { storageAdapter, cleanMedia } from './storageAdapter.js';
const prefix = (uid) => 'oye.park.' + uid + '.';
export async function queueDrop(store, drop) {
  const v = current();
  if (!v || v.status !== 'active') throw Error();
  const members = store
    .getSpace(drop.spaceId)
    .memberProfiles.map((p) => p.id)
    .sort();
  const key = prefix(v.uid) + drop.id;
  const draft = { ...drop, localOnly: true, members, attachments: cleanMedia(drop.attachments) };
  await local(key, draft);
  localStorage.setItem(key, 'sealed');
  store.state.parkedDrops.unshift(draft);
  store.emit();
}
let busy = false;
export async function restorePark(store) {
  const v = current();
  if (!v || busy || v.status !== 'active') return;
  const run = async () => {
    busy = true;
    try {
      for (const key of Object.keys(localStorage).filter((k) => k.startsWith(prefix(v.uid)))) {
        if (v !== current()) return;
        const draft = await local(key);
        if (!draft) continue;
        const list = store.state.parkedDrops,
          sp = store.getSpace(draft.spaceId);
        if (!sp) continue;
        const remote = list.find((d) => d.id === draft.id && !d.localOnly);
        if (!remote && !list.some((d) => d.id === draft.id)) list.unshift(draft);
        if (!remote) {
          if (!navigator.onLine || draft.failed) continue;
          try {
            if (JSON.stringify(draft.members) !== JSON.stringify(sp.memberProfiles.map((p) => p.id).sort()))
              throw Error();
            if (draft.scheduledAt && draft.scheduledAt <= Date.now()) throw Error();
            await storageAdapter.syncParkedDropToCloud(draft);
            const entry = list.find((d) => d.id === draft.id);
            if (entry) entry.localOnly = false;
          } catch {
            if (current() !== v) return;
            draft.failed = true;
            await local(key, draft);
            Object.assign(list.find((d) => d.id === draft.id) || {}, draft);
            continue;
          }
        }
        localStorage.removeItem(key);
        await local(key, null);
      }
    } finally {
      busy = false;
      store.emit();
    }
  };
  try {
    if (navigator.locks) await navigator.locks.request('oye-park-' + v.uid, run);
    else await run();
  } catch {
    store.toast('Park queue unavailable');
  }
}
export async function localDrop(store, d, action) {
  const key = prefix(current().uid) + d.id;
  if (busy) return store.toast('Wait for Park sync to finish.');
  if (action === 'cancel') {
    localStorage.removeItem(key);
    await local(key, null);
    await discardDraft(d.attachments);
    store.state.parkedDrops = store.state.parkedDrops.filter((x) => x.id !== d.id);
  } else {
    if (!confirm('Review the current members before authorizing delivery. Continue?')) return;
    if (action === 'release') {
      d.triggerType = 'scheduled';
      d.scheduledAt = Date.now() + 60000;
    } else {
      const text = prompt('Parked message', d.text);
      if (text === null) return;
      if (d.triggerType === 'scheduled') {
        const at = Date.parse(prompt('Future delivery (ISO)', new Date(d.scheduledAt).toISOString()));
        if (!(at > Date.now())) return store.toast('Choose a future date');
        d.scheduledAt = at;
      }
      d.text = text;
    }
    d.failed = false;
    d.members = store
      .getSpace(d.spaceId)
      .memberProfiles.map((p) => p.id)
      .sort();
    await local(key, d);
    await restorePark(store);
  }
  store.emit();
}
