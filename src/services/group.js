import { getSupabaseClient } from './supabaseClient.js';
import { store, escapeHtml } from '../state/store.js';
import { dialog } from '../components/Tools.js';
let active = false;
const response = async (sb, cid, decision) =>
  sb
    .from('group_responses')
    .upsert({ cid, member: store.state.user.id, decision }, { onConflict: 'cid,member' });

const invites = new Map();
export function endInvitation(row) {
  if (row.ended_at) invites.get(row.id)?.close();
}
window.addEventListener('oye-logout', () => invites.clear());
export async function groupCall(sp, video, expected) {
  if (active || document.querySelector('.oye-call')) return store.toast('Already in a call');
  const sb = await getSupabaseClient();
  let row,
    room,
    el,
    created = false,
    interval,
    leaving = false;
  const leave = async () => {
    if (leaving) return;
    leaving = true;
    window.removeEventListener('oye-logout', leave);
    clearInterval(interval);
    el?.remove();
    active = false;
    if (room) await room.disconnect();
    if (row && !created)
      await response(sb, row.id, 'left').then(
        () => {},
        () => {},
      );

    if (created && row) {
      const { error } = await sb.functions.invoke('group-end', { body: { cid: row.id } });
      if (error) {
        await sb.from('group_calls').update({ ended_at: new Date().toISOString() }).eq('id', row.id);
        store.toast('Disconnected. Could not verify that the hosted room closed.');
      }
    }
  };
  try {
    active = true;
    row = (
      await sb
        .from('group_calls')
        .select()
        .eq('space_id', sp.id)
        .is('ended_at', null)
        .maybeSingle()
        .throwOnError()
    ).data;
    if (expected && row?.id !== expected) {
      active = false;
      return store.toast('This call has ended');
    }
    if (row) {
      video = row.video;
      created = row.host === store.state.user.id;
    }
    if (
      !confirm(
        (row ? 'Join ' : 'Invite members of ') +
          sp.name +
          ' to a hosted call? The media server can process audio and video.',
      )
    ) {
      active = false;
      return;
    }
    if (!row) {
      const started = await sb.from('group_calls').insert({ space_id: sp.id, video }).select().single();
      if (started.error?.code === '23505') {
        active = false;
        return groupCall(sp, video);
      }
      if (started.error) throw started.error;
      row = started.data;
      created = true;
    }
    const { data, error } = await sb.functions.invoke('group-token', { body: { cid: row.id } });
    if (error || !data?.token) throw Error();
    const { Room, RoomEvent: E } = await import('./livekit.js');
    room = new Room({ adaptiveStream: true, dynacast: true });
    el = document.createElement('aside');
    el.className = 'oye-call';
    el.innerHTML = `<strong>${escapeHtml(sp.name)}</strong><p>Connecting…</p><section class="participants"></section><div class="tool-row"><button id="mic">Mute</button><button id="cam">Camera</button><button id="full">Fullscreen</button><button id="min">Minimize</button><button id="leave">${created ? 'End for all' : 'Leave'}</button></div>`;
    document.body.append(el);
    function render() {
      const list = el.querySelector('section');
      list.querySelectorAll('audio,video').forEach((m) => {
        m.srcObject = null;
      });
      list.replaceChildren();
      const peers = [room.localParticipant, ...room.remoteParticipants.values()];
      el.querySelector('p').textContent = peers.length + ' participants';
      for (const p of peers) {
        const box = document.createElement('div');
        box.dataset.peer = p.identity;
        box.textContent = sp.memberProfiles.find((m) => m.id === p.identity)?.display_name || 'Participant';
        for (const pub of p.trackPublications.values())
          if (pub.track && !(p === room.localParticipant && pub.kind === 'audio')) {
            const media = pub.track.attach();
            media.playsInline = true;
            box.append(media);
          }
        list.append(box);
      }
    }
    for (const event of [
      E.ParticipantConnected,
      E.ParticipantDisconnected,
      E.TrackSubscribed,
      E.TrackUnsubscribed,
      E.LocalTrackPublished,
      E.LocalTrackUnpublished,
    ])
      room.on(event, render);
    room.on(E.ActiveSpeakersChanged, (peers) =>
      el.querySelectorAll('[data-peer]').forEach((box) =>
        box.classList.toggle(
          'speaking',
          peers.some((p) => p.identity === box.dataset.peer),
        ),
      ),
    );
    room.on(E.Reconnecting, () => {
      el.querySelector('p').textContent = 'Reconnecting…';
    });
    room.on(E.Reconnected, render);
    room.on(E.Disconnected, () => {
      window.removeEventListener('oye-logout', leave);
      el.remove();
      active = false;
      clearInterval(interval);
    });
    await room.connect(data.url, data.token);
    await response(sb, row.id, 'joined');
    if (!store.getSpace(sp.id)) return leave();
    const me = room.localParticipant;
    await me.setMicrophoneEnabled(true);
    if (video) await me.setCameraEnabled(true).catch(() => store.toast('Joined audio only'));
    render();
    interval = setInterval(async () => {
      const { data } = await sb.rpc('group_heartbeat', { cid: row.id });
      if (!data) leave();
    }, 15000);
    window.addEventListener('oye-logout', leave, { once: true });
    el.onclick = async (e) => {
      const b = e.target;
      try {
        if (b.id === 'leave') return leave();
        if (b.id === 'full') {
          if (document.fullscreenElement) await document.exitFullscreen();
          else await el.requestFullscreen();
        }
        if (b.id === 'min') b.textContent = el.classList.toggle('small') ? 'Restore' : 'Minimize';
        if (b.id === 'mic') {
          await me.setMicrophoneEnabled(!me.isMicrophoneEnabled);
          b.textContent = me.isMicrophoneEnabled ? 'Mute' : 'Unmute';
        }
        if (b.id === 'cam') await me.setCameraEnabled(!me.isCameraEnabled);
      } catch {
        store.toast('Media control unavailable');
      }
    };
  } catch {
    await leave();
    store.toast('Group call unavailable. Check permissions and SFU configuration.');
  }
}
export async function invitation(row) {
  const sp = store.getSpace(row.space_id);
  if (invites.has(row.id) || !sp || row.host === store.state.user.id || active) return;
  const sb = await getSupabaseClient();
  if (!sb || !(await sb.rpc('group_access', { cid: row.id })).data || active || sp.muted) return;
  if (invites.has(row.id) || store.getSpace(row.space_id) !== sp) return;
  const prior = await sb.from('group_responses').select('decision').eq('cid', row.id).maybeSingle();
  if (prior.data || invites.has(row.id)) return;
  const d = dialog(
    'Incoming group call',
    `<p>${escapeHtml(sp.name)}</p><button class="btn-pill primary" id="join">Join ${row.video ? 'video' : 'audio'} call</button><button id="decline">Decline</button>`,
  );
  invites.set(row.id, d);
  d.querySelector('#decline').onclick = async () => {
    d.close();
    const { error } = await response(sb, row.id, 'declined');
    if (error) store.toast('Could not synchronize decline');
  };
  setTimeout(() => invites.delete(row.id), 65000);
  d.querySelector('#join').onclick = () => {
    d.close();
    groupCall(sp, row.video, row.id);
  };
  setTimeout(() => d.close(), 45000);
}
