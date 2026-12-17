// Only decrypted in memory. Stored document shards and posting lists use the device vault.
const lower = (s) =>
  String(s || '')
    .normalize('NFKC')
    .toLocaleLowerCase();
function grams(text) {
  const out = new Set();
  for (let i = 0; i < text.length; i++) out.add(text.slice(i, i + 3));
  return out;
}
export class Index {
  constructor(saved) {
    this.docs = new Map(saved?.docs);
    this.terms = new Map((saved?.terms || []).map(([k, v]) => [k, new Set(v)]));
    this.refs = new Map();
  }
  snapshot() {
    return { docs: [...this.docs], terms: [...this.terms].map(([k, v]) => [k, [...v]]) };
  }
  remove(id) {
    const d = this.docs.get(id);
    if (!d) return;
    for (const token of grams(lower(d.text))) {
      const ids = this.terms.get(token);
      ids?.delete(id);
      if (!ids?.size) this.terms.delete(token);
    }
    this.docs.delete(id);
    this.refs.delete(id);
  }
  sync(space, messages, ribbons, user) {
    const seen = new Set();
    let changed = false;
    for (const m of messages) {
      if (m.locked || m.inked || m.failed) continue;
      seen.add(m.id);
      const r = ribbons[m.ribbonId];
      const text = [
        m.senderName,
        m.text,
        m.transcript,
        ...(m.attachments || []).map((a) => a.name),
        ...(m.threads || []).flatMap((t) => [t.senderName, t.text]),
        r?.title,
        r?.summary?.overview,
        ...(Array.isArray(r?.summary?.points) ? r.summary.points : []),
        space.name,
        space.handle,
      ]
        .filter(Boolean)
        .join(' · ');
      const mine = !!m.acknowledgedBy?.includes(user),
        old = this.docs.get(m.id);
      this.refs.set(m.id, m);
      if (
        old &&
        old.text === text &&
        old.mine === mine &&
        old.at === m.createdAt &&
        old.stamped === !!m.stamped
      )
        continue;
      this.remove(m.id);
      this.refs.set(m.id, m);
      this.docs.set(m.id, { text, mine, at: m.createdAt, stamped: !!m.stamped });
      for (const token of grams(lower(text))) {
        if (!this.terms.has(token)) this.terms.set(token, new Set());
        this.terms.get(token).add(m.id);
      }
      changed = true;
    }
    for (const id of this.docs.keys())
      if (!seen.has(id)) {
        this.remove(id);
        changed = true;
      }
    return changed;
  }
  query(q, personal = false) {
    const term = lower(q).trim();
    let candidates;
    if (term.length >= 3) {
      for (let i = 0; i <= term.length - 3; i++) {
        const ids = this.terms.get(term.slice(i, i + 3));
        if (!ids) return [];
        if (!candidates || ids.size < candidates.size) candidates = ids;
      }
    } else if (term) {
      candidates = new Set();
      for (const [k, ids] of this.terms) if (k.startsWith(term)) for (const id of ids) candidates.add(id);
    }
    const result = [];
    for (const id of candidates || this.docs.keys()) {
      const d = this.docs.get(id),
        m = this.refs.get(id);
      if (!m || (personal && !d.mine)) continue;
      const at = lower(d.text).indexOf(term);
      if (at >= 0) result.push({ id, m, text: d.text.slice(Math.max(0, at - 45), at + 165), at: d.at });
    }
    return result.sort((a, b) => b.at - a.at);
  }
}
const spaces = new Map();
let timer,
  serial = Promise.resolve(),
  owner;
export function resetSearch() {
  clearTimeout(timer);
  spaces.clear();
  owner = null;
}
export function updateSearch(state, vault) {
  const v = vault.current();
  if (!v || v.uid !== state.user?.id || v.status === 'revoked') {
    resetSearch();
    return;
  }
  if (owner !== v.uid) {
    resetSearch();
    owner = v.uid;
  }
  clearTimeout(timer);
  timer = setTimeout(() => refreshIndex(state, vault).catch(() => {}), 300);
}
export function refreshIndex(state, vault) {
  const v = vault.current();
  const work = async () => {
    if (!v || v !== vault.current() || v.status === 'revoked' || state.user.id !== v.uid) return;
    const ids = state.spaces.map((s) => s.id);
    let updated = false;
    const old = (await vault.local('search/spaces')) || [];
    for (const id of old)
      if (!ids.includes(id) && v === vault.current()) {
        spaces.delete(id);
        await vault.local('search/space/' + id, null);
        await vault.local('insights/' + id, null);
      }
    if (v !== vault.current()) return;
    if (JSON.stringify(old) !== JSON.stringify(ids)) await vault.local('search/spaces', ids);
    for (const sp of state.spaces) {
      const k = 'search/space/' + sp.id;
      const idx = spaces.get(sp.id) || new Index(await vault.local(k));
      if (v !== vault.current()) return;
      spaces.set(sp.id, idx);
      if (idx.sync(sp, state.messages[sp.id] || [], state.ribbons, v.uid)) {
        updated = true;
        await vault.local(k, idx.snapshot());
      }
    }
    if (updated) window.dispatchEvent(new Event('oye-index'));
  };
  serial = serial.then(work, work);
  return serial;
}
export function searchSpace(id, q, personal) {
  return spaces.get(id)?.query(q, personal) || [];
}
