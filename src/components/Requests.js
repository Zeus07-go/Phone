import { store, escapeHtml as h } from '../state/store.js';
import { dialog } from './Tools.js';
import { getSupabaseClient } from '../services/supabaseClient.js';
export async function requests() {
  const sb = await getSupabaseClient(),
    me = store.state.user.id;
  const { data, error } = await sb
    .from('contact_requests')
    .select()
    .order('created_at', { ascending: false });
  if (error) return store.toast('Unable to load requests. Check your connection and migration 010.');
  const d = dialog(
    'Contact requests',
    data
      .map((r) => {
        const sent = r.sender === me,
          peer = sent ? r.recipient : r.sender;
        const sp = store.state.spaces.find(
          (x) => x.kind === 'direct' && x.memberProfiles.some((p) => p.id === peer),
        );
        return `<div class="shelf-card"><strong>${h(sp?.name || 'Unknown contact')}</strong> · ${sent ? 'Sent' : 'Received'}<div class="tool-row">${(sent ? ['cancel'] : ['accept', 'reject', 'block']).map((a) => `<button data-peer="${h(peer)}" data-act="${a}">${a}</button>`).join('')}</div></div>`;
      })
      .join('') || '<p>No requests. Open a direct conversation and choose Privacy to send one.</p>',
  );
  d.onclick = async (e) => {
    const { act, peer } = e.target.dataset;
    if (!act) return;
    const { error } =
      act === 'block'
        ? await sb.from('contacts').upsert({ owner: me, peer, blocked: true })
        : await sb.rpc('contact_action', { other_id: peer, act });
    if (error)
      return (d.querySelector('[role=status]').textContent = 'Request unavailable. Refresh and retry.');
    d.close();
    requests();
  };
}
