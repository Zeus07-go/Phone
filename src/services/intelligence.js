import { getSupabaseClient } from './supabaseClient.js';
import { current, local, wrap } from './vault.js';
const running = new Map(),
  memory = new Map(),
  delays = new Map();
let timer;
window.addEventListener('oye-logout', () => {
  clearTimeout(timer);
  memory.clear();
  running.clear();
  delays.clear();
});
function redact(text) {
  return text
    .replace(/\S+@\S+|https?:\/\/\S+/gi, '[private]')
    .replace(/@\w+/g, '[person]')
    .replace(/\+?\d[\d ().-]{6,}\d/g, '[number]');
}
const hash = async (x) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(x)))),
    (n) => n.toString(16).padStart(2, '0'),
  ).join('');
export const usable = (m) =>
  m.text && !m.inked && !m.locked && !m.pending && !m.legacy && m.priority !== 'oye';
export async function analyze(messages, goal = '') {
  const v = current(),
    batch = messages.filter(usable).slice(-24);
  if (!batch.length || v?.status !== 'active') return;
  const sid = batch[0].spaceId;
  if (batch.some((m) => m.spaceId !== sid)) throw Error('Mixed conversations');
  const texts = batch.map((m) => redact(m.text).slice(0, 500)),
    purpose = redact(goal || '').slice(0, 240);
  const id = await hash([v.uid, sid, texts, purpose, batch.map((m) => m.id)]);
  if (running.has(id)) return running.get(id);
  const work = (async () => {
    const sb = await getSupabaseClient();
    if (!sb || current() !== v || !(await sb.rpc('ai_allowed', { sid })).data) return;
    if (memory.get(id)?.until > Date.now()) return memory.get(id).value;
    const { data, error } = await sb.functions.invoke('summarize-ribbon', {
      body: { sid, texts, goal: purpose },
    });
    if (current() !== v) return;
    if (error || !Array.isArray(data?.points) || !Array.isArray(data.annotations)) {
      memory.set(id, { until: Date.now() + 300000 });
      return;
    }
    const value = {
      ...data,
      sources: data.points.map((point) => {
        const excerpt = point.split(' · ').slice(1).join(' · ');
        return texts.flatMap((t, i) => (excerpt && t.includes(excerpt) ? [batch[i].id] : [])).slice(0, 5);
      }),
      annotations: data.annotations.map((a) => ({
        ...a,
        source: batch[a.source].id,
        related: batch[a.related]?.id || null,
      })),
    };
    memory.set(id, { value, until: Date.now() + 1800000 });
    if (memory.size > 80) memory.delete(memory.keys().next().value);
    return value;
  })();
  running.set(id, work);
  try {
    return await work;
  } finally {
    running.delete(id);
  }
}
export function scheduleInsights(store) {
  const state = store.state,
    v = current();
  if (!v || state.user?.id !== v.uid || v.status !== 'active') return;
  clearTimeout(timer);
  timer = setTimeout(async () => {
    for (const sp of state.spaces) {
      if (current() !== v || state !== store.state) return;
      const all = state.messages[sp.id] || [];
      if (!state.prefs.cloudAI || !sp.membership?.ai_consent) {
        let reset = false;
        for (const m of all)
          if (m.semantic) {
            delete m.semantic;
            reset = true;
          }
        if (reset) {
          await local('insights/' + sp.id, null).catch(() => {});
          store.emit();
        }
        continue;
      }
      const key = 'insights/' + sp.id;
      try {
        const batch = all.filter(usable);
        const saved = Object.assign(Object.create(null), (await local(key)) || {});
        for (const m of batch) if (m.semantic?.text === m.text) saved[m.id] = m.semantic;
        const refs = new Map(batch.map((m) => [m.id, m]));
        let changed = false,
          dirty = false;
        for (const [id, a] of Object.entries(saved)) {
          const m = refs.get(id);
          if (!m || a.text !== m.text || a.goal !== (sp.goal || '') || (a.related && !refs.has(a.related))) {
            delete saved[id];
            dirty = true;
            if (m) delete m.semantic;
            continue;
          }
          if (!m.semantic) {
            m.semantic = a;
            changed = true;
          }
        }
        if (dirty && current() === v) await local(key, saved);
        if (changed && state === store.state) store.emit();
        if (!batch.length) continue;
        if (delays.get(key) > Date.now()) {
          if (batch.some((m) => !saved[m.id]) && !sp.analysisWaiting) {
            sp.analysisWaiting = true;
            setTimeout(
              () => {
                delete sp.analysisWaiting;
                if (state === store.state) scheduleInsights(store);
              },
              delays.get(key) - Date.now() + 500,
            );
          }
          continue;
        }
        const pending = batch
          .filter(
            (m, i) =>
              !saved[m.id] && (m.createdAt > Date.parse(sp.membership.caught_up) || i >= batch.length - 12),
          )
          .slice(-16);
        if (!pending.length) continue;
        const earlier = batch.filter((m) => !pending.includes(m) && m.createdAt <= pending[0].createdAt);
        const anchors = earlier
          .filter((m) => m.ribbonId || ['Question', 'Action', 'Event', 'Deadline'].includes(m.semantic?.kind))
          .slice(-4);
        const context = [...new Set([...anchors, ...earlier.slice(-4)])].sort(
          (a, b) => a.createdAt - b.createdAt,
        );
        const selected = context.concat(pending);
        const snapshot = selected.map((m) => m.text);
        delays.set(key, Date.now() + 30000);
        const value = await analyze(selected, sp.kind === 'finite' ? sp.goal : '');
        if (!value) {
          delays.set(key, Date.now() + 300000);
          continue;
        }
        if (current() !== v || state !== store.state || !state.prefs.cloudAI || !sp.membership.ai_consent)
          continue;
        for (const m of pending) {
          if (!all.includes(m) || !usable(m) || m.text !== snapshot[selected.indexOf(m)]) continue;
          const a = value.annotations.find((x) => x.source === m.id);
          m.semantic = saved[m.id] = { ...a, text: m.text, goal: sp.goal || '', provider: value.provider };
        }
        await local(key, saved);
        store.emit();
        const updates = [];
        for (const m of pending) {
          if (v !== current() || store.state !== state || !state.prefs.cloudAI || !sp.membership.ai_consent)
            break;
          if (!m.semantic || !m.semantic.kind || !usable(m)) continue;
          updates.push({
            owner: v.uid,
            mid: m.id,
            private_analysis: await wrap(sp.id, m.id, 'private-analysis', m.semantic),
          });
        }
        if (updates.length && current() === v) {
          const sb = await getSupabaseClient();
          await sb.from('message_flags').upsert(updates, { onConflict: 'owner,mid' }).throwOnError();
        }
      } catch {
        delays.set(key, Date.now() + 120000);
      }
    }
  }, 1400);
}
