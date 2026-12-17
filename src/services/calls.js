import { invitation, endInvitation } from './group.js';
import { RUNTIME_CONFIG } from '../config/runtimeConfig.js';
import { store, escapeHtml as esc } from '../state/store.js';
import { getSupabaseClient } from './supabaseClient.js';
import { dialog } from '../components/Tools.js';
import { route } from './rules.js';
let live, channel, uid;
const action = async (cid, action, sdp = null) =>
  (await getSupabaseClient()).rpc('call_action', { cid, action, sdp }).throwOnError();
function finish(c, remote = false) {
  if (!c || live !== c) return;
  live = null;
  clearInterval(c.clock);
  clearTimeout(c.deadline);
  clearTimeout(c.loss);
  clearTimeout(c.retry);
  c.local?.getTracks().forEach((t) => t.stop());
  c.pc?.close();
  c.el.remove();
  window.Capacitor?.Plugins?.OyeDevice?.speaker({ enabled: false }).catch(() => {});
  if (c.id && !remote) action(c.id, 'end').catch(() => {});
}
async function gather(pc, desc) {
  await pc.setLocalDescription(desc);
  if (pc.iceGatheringState !== 'complete')
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 10000);
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === 'complete') {
          clearTimeout(timer);
          resolve();
        }
      };
    });
  return pc.localDescription.sdp;
}
async function restart(c, row) {
  const pc = c.pc;
  if (!pc || !c.started || c.restarting || live !== c || !navigator.onLine || pc.signalingState !== 'stable')
    return;
  c.restarting = true;
  try {
    const seq = row?.generation || (c.seq || 0) + 1;
    if (row) await pc.setRemoteDescription({ type: 'offer', sdp: row.offer });
    const sdp = await gather(pc, row ? await pc.createAnswer() : await pc.createOffer({ iceRestart: true }));
    c.seq = seq;
    await (
      await getSupabaseClient()
    )
      .rpc('renegotiate', { cid: c.id, seq, sdp, is_offer: !row })
      .throwOnError();
  } catch {
    finish(c);
  } finally {
    c.restarting = false;
  }
}
async function update(row) {
  const c = live;
  if (!c) {
    if (row.callee !== uid || row.state !== 'ringing' || Date.now() - Date.parse(row.created_at) >= 60000)
      return;
    const sp = store.getSpace(row.space_id);
    if (!sp || !route(store.getActiveModeObject(), sp, store.state.drivingRules).notify) return;
    show(sp, row.video, row);
    return;
  }
  if (c.id !== row.id) return;
  if (row.state === 'ringing') return;
  if (row.state !== 'accepted') return finish(c, true);
  clearTimeout(c.deadline);
  if (row.generation > 0 && c.started) {
    if (c.incoming && !row.answer && row.generation > (c.seq || 0)) return restart(c, row);
    if (!c.incoming && row.answer && c.seq === row.generation && c.pc.signalingState === 'have-local-offer') {
      try {
        await c.pc.setRemoteDescription({ type: 'answer', sdp: row.answer });
      } catch {
        finish(c);
      }
    }
    return;
  }
  if (c.incoming) {
    if (!c.accepting && !c.started) finish(c, true);
    return;
  }
  if (c.pc && !c.answer) {
    c.answer = true;
    try {
      await c.pc.setRemoteDescription({ type: 'answer', sdp: row.answer });
    } catch {
      finish(c);
    }
  }
}
export async function listenCalls() {
  const id = store.state.user.id;
  if (!id || id === uid) return;
  uid = id;
  const sb = await getSupabaseClient();
  channel = sb
    .channel('direct-calls-' + id)
    .on('postgres_changes', { schema: 'public', table: 'calls', event: '*' }, (p) => update(p.new))
    .on('postgres_changes', { schema: 'public', table: 'group_calls', event: '*' }, ({ new: r }) => {
      if (!r?.id || r.ended_at) return endInvitation(r || {});
      const sp = store.getSpace(r.space_id);
      if (
        sp &&
        !store.state.prefs.noCalls &&
        route(store.getActiveModeObject(), sp, store.state.drivingRules).notify
      )
        invitation(r);
    })
    .subscribe();
  async function sync() {
    if (uid !== id) return;
    if (!live && !store.state.prefs.noCalls && document.visibilityState === 'visible') {
      const recent = async () => {
        const { data } = await sb
          .from('group_calls')
          .select()
          .is('ended_at', null)
          .gt('created_at', new Date(Date.now() - 60000).toISOString())
          .order('created_at', { ascending: false })
          .limit(4);
        for (const r of data || []) {
          const sp = store.getSpace(r.space_id);
          if (sp && uid === id && route(store.getActiveModeObject(), sp, store.state.drivingRules).notify)
            await invitation(r);
        }
      };
      recent().catch(() => {});
    }
    let query = sb.from('calls').select('*');
    if (live?.id) query = query.eq('id', live.id);
    else
      query = query
        .eq('callee', id)
        .eq('state', 'ringing')
        .order('created_at', { ascending: false })
        .limit(1);
    for (const row of (await query).data || []) update(row);
  }
  const timer = setInterval(() => {
    if (live) sync();
  }, 4000);
  document.addEventListener('visibilitychange', sync);
  sync();
  window.addEventListener(
    'oye-logout',
    () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
      uid = null;
      finish(live);
      sb.removeChannel(channel);
    },
    { once: true },
  );
}
async function prepare(c) {
  const sb = await getSupabaseClient();
  const { data, error } = await sb.functions.invoke('ice');
  if (error || !data?.iceServers) throw Error('Call relay unavailable');
  if (live !== c) return;
  const pc = (c.pc = new RTCPeerConnection({
    iceServers: data.iceServers,
    iceTransportPolicy: RUNTIME_CONFIG.relayOnly ? 'relay' : 'all',
  }));
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: c.video ? { facingMode: 'user' } : false,
    });
  } catch {
    if (!c.video || !confirm('Camera unavailable. Continue with audio?'))
      throw Error('Media permission required');
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  }
  if (live !== c) {
    stream.getTracks().forEach((t) => t.stop());
    return;
  }
  c.local = stream;
  c.preview.srcObject = stream;
  c.preview.hidden = !stream.getVideoTracks().length;
  for (const t of stream.getTracks()) pc.addTrack(t, stream);
  pc.ontrack = (e) => {
    c.remote.srcObject = e.streams[0];
    c.remote.play().catch(() => {
      c.status.textContent = 'Tap video to play';
    });
  };
  pc.onconnectionstatechange = () => {
    const state = pc.connectionState;
    c.status.textContent = state;
    if (state === 'connected') {
      clearTimeout(c.loss);
      clearTimeout(c.retry);
      clearTimeout(c.deadline);
      c.started ||= Date.now();
    }
    if (state === 'disconnected' || state === 'failed') {
      clearTimeout(c.loss);
      clearTimeout(c.retry);
      c.loss = setTimeout(() => finish(c), 30000);
      if (!c.incoming && c.started) c.retry = setTimeout(() => restart(c), 2000);
    }
  };
  if (c.incoming) await pc.setRemoteDescription({ type: 'offer', sdp: c.incoming.offer });
  const sdp = await gather(pc, c.incoming ? await pc.createAnswer() : await pc.createOffer());
  if (live !== c) return;
  if (c.incoming) await action(c.id, 'accept', sdp);
  else {
    const result = await sb.rpc('dial', { sid: c.sp.id, cam: c.video, sdp }).throwOnError();
    c.id = result.data;
    if (live !== c) {
      await action(c.id, 'end');
      return;
    }
  }
  if (!stream.getVideoTracks().length)
    for (const id of ['camera', 'flip']) c.el.querySelector('#' + id)?.remove();
  c.status.textContent = c.incoming ? 'Connecting' : 'Ringing';
  c.controls.hidden = false;
  const mic = c.el.querySelector('#inputs');
  for (const d of await navigator.mediaDevices.enumerateDevices())
    if (d.kind === 'audioinput') mic.add(new Option(d.label || 'Microphone', d.deviceId));
  mic.hidden = mic.length < 2;
  mic.onchange = async () => {
    let next;
    try {
      next = (
        await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: mic.value } } })
      ).getAudioTracks()[0];
      const old = stream.getAudioTracks()[0];
      next.enabled = old.enabled;
      await pc
        .getSenders()
        .find((s) => s.track === old)
        .replaceTrack(next);
      old.stop();
      stream.removeTrack(old);
      stream.addTrack(next);
    } catch {
      next?.stop();
      store.toast('Input unavailable');
    }
  };
  const output = c.el.querySelector('select');
  if (c.remote.setSinkId) {
    for (const d of await navigator.mediaDevices.enumerateDevices())
      if (d.kind === 'audiooutput') output.add(new Option(d.label || 'Output', d.deviceId));
    output.hidden = !output.length;
    output.onchange = () => c.remote.setSinkId(output.value).catch(() => store.toast('Output unavailable'));
  }
}
function show(sp, video, incoming) {
  if (live || document.querySelector('.oye-call')) return store.toast('A call is already in progress');
  const el = document.createElement('aside');
  el.className = 'oye-call';
  el.innerHTML = `<strong>${esc(sp.name)} · ${video ? 'Video' : 'Audio'}</strong>
 <p>${incoming ? 'Incoming call' : 'Starting call…'}</p>
 <video autoplay playsinline ${video ? '' : 'hidden'}></video><video muted autoplay playsinline hidden></video>
 <div class="tool-row" hidden><button id="mute">Mute</button>${video ? '<button id="camera">Camera off</button><button id="flip">Flip</button>' : ''}
 <select aria-label="Audio output" hidden class="field-select"></select><select aria-label="Microphone" id="inputs" hidden class="field-select"></select>${window.Capacitor?.Plugins?.OyeDevice ? '<button id="speaker">Speaker</button>' : ''}
 <button id="full">Full screen</button></div>
 <div class="tool-row">${incoming ? '<button id="accept">Accept</button>' : ''}<button id="end">${incoming ? 'Decline' : 'End'}</button><button id="mini">Minimize</button></div>`;
  document.body.append(el);
  const [remote, preview] = el.querySelectorAll('video');
  const c = (live = {
    el,
    remote,
    preview,
    sp,
    video,
    incoming,
    id: incoming?.id,
    status: el.querySelector('p'),
    controls: el.querySelector('div'),
  });
  c.deadline = setTimeout(
    () => finish(c),
    incoming ? Math.max(0, 60000 + Date.parse(incoming.created_at) - Date.now()) : 75000,
  );
  c.clock = setInterval(async () => {
    if (c.started && c.pc.connectionState === 'connected') {
      const secs = Math.floor((Date.now() - c.started) / 1000);
      c.status.textContent = Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
      const stats = await c.pc.getStats();
      stats.forEach((r) => {
        if (r.type === 'candidate-pair' && r.nominated && r.currentRoundTripTime > 0.4)
          c.status.textContent += ' · High delay';
      });
    }
  }, 1000);
  const start = () =>
    prepare(c).catch(() => {
      store.toast('Call failed. Check permissions, relay and availability.');
      finish(c, !!incoming && !c.started);
    });
  remote.onclick = () => remote.play();
  el.onclick = async (e) => {
    const b = e.target;
    try {
      switch (b.id) {
        case 'accept':
          c.accepting = true;
          b.remove();
          el.querySelector('#end').textContent = 'End';
          c.status.textContent = 'Connecting';
          await start();
          break;
        case 'end':
          if (incoming && !c.accepting) {
            finish(c, true);
            await action(c.id, 'decline');
          } else finish(c);
          break;
        case 'mute': {
          const t = c.local.getAudioTracks()[0];
          t.enabled = !t.enabled;
          b.textContent = t.enabled ? 'Mute' : 'Unmute';
          break;
        }
        case 'camera': {
          const t = c.local.getVideoTracks()[0];
          t.enabled = !t.enabled;
          b.textContent = t.enabled ? 'Camera off' : 'Camera on';
          break;
        }
        case 'flip': {
          const old = c.local.getVideoTracks()[0];
          const next = (
            await navigator.mediaDevices.getUserMedia({
              video: {
                facingMode: {
                  exact: old.getSettings().facingMode === 'environment' ? 'user' : 'environment',
                },
              },
            })
          ).getVideoTracks()[0];
          try {
            next.enabled = old.enabled;
            await c.pc
              .getSenders()
              .find((s) => s.track === old)
              .replaceTrack(next);
            old.stop();
            c.local.removeTrack(old);
            c.local.addTrack(next);
          } catch (err) {
            next.stop();
            throw err;
          }
          break;
        }
        case 'speaker':
          c.speaker = !c.speaker;
          await window.Capacitor.Plugins.OyeDevice.speaker({ enabled: c.speaker });
          b.textContent = c.speaker ? 'Earpiece' : 'Speaker';
          break;
        case 'full':
          if (document.fullscreenElement) await document.exitFullscreen();
          else await el.requestFullscreen();
          break;
        case 'mini':
          b.textContent = el.classList.toggle('small') ? 'Restore' : 'Minimize';
          break;
      }
    } catch {
      store.toast('Call control unavailable');
    }
  };
  if (!incoming) start();
}
export function dial(space, video) {
  show(space, video);
}
export async function history() {
  const d = dialog('Calls', '<section>Loading…</section>'),
    list = d.querySelector('section');
  const sb = await getSupabaseClient();
  const { data, error } = await sb
    .from('calls')
    .select('space_id,video,caller,state,created_at')
    .order('created_at', { ascending: false })
    .limit(80);
  const responses = await sb.from('group_responses').select('cid,decision');
  const rooms = await sb.from('group_calls').select().order('created_at', { ascending: false }).limit(80);
  if (data) {
    data.push(
      ...(rooms.data || []).map((r) => ({
        ...r,
        caller: r.host,
        state: r.ended_at
          ? responses.data?.find((x) => x.cid === r.id)?.decision ||
            (r.host === uid ? 'Hosted' : 'Missed group call')
          : 'Group active',
      })),
    );
    data.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  }
  list.textContent = error ? 'Unable to load calls' : data.length ? '' : 'No calls yet';
  for (const r of data || []) {
    const sp = store.getSpace(r.space_id);
    if (!sp) continue;
    const b = document.createElement('button');
    b.textContent = [
      sp.name,
      r.video ? 'Video' : 'Audio',
      r.caller === uid ? 'Outgoing' : 'Incoming',
      r.state,
      new Date(r.created_at).toLocaleString(),
    ].join(' · ');
    b.onclick = () => {
      d.close();
      store.openSpace(sp.id);
      if (r.state === 'Group active')
        import('./group.js').then(({ groupCall }) => groupCall(sp, r.video, r.id));
    };
    list.append(b);
  }
}

function retryNetwork() {
  const c = live;
  if (!c?.started || c.incoming) return;
  clearTimeout(c.retry);
  c.retry = setTimeout(() => restart(c), 650);
}
window.addEventListener('online', retryNetwork);
navigator.connection?.addEventListener('change', retryNetwork);
