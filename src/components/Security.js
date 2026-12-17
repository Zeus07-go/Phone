import { inventory, verifyFingerprint } from './Verify.js';
import { signAction } from '../services/pgp.js';
import { store, escapeHtml as h } from '../state/store.js';
import { getSupabaseClient } from '../services/supabaseClient.js';
import { dialog } from './Tools.js';
import {
  browserLabel,
  pruneVault,
  backup,
  recover,
  initVault,
  current,
  directory,
  trust,
  download,
  local,
} from '../services/vault.js';
function status(d, msg) {
  d.querySelector('[role=status]').textContent = msg;
}
export async function security() {
  const sb = await getSupabaseClient(),
    v = current();
  if (!v) return store.toast('Encryption device unavailable');
  const { data, error } = await sb
    .from('devices')
    .select('fp,registered,status,label,client,last_seen')
    .order('registered');
  if (error) return store.toast('Could not load devices');
  const restored = v.keys
    .slice(1)
    .find((key) => data.some((x) => x.status === 'active' && x.fp === key.getFingerprint()));
  const contacts = (await sb.from('contacts').select('peer,blocked')).data || [];
  const d = dialog(
    'Security & devices',
    `<p>Compare fingerprints on both devices before approving. New devices receive future messages. Revocation cannot erase previous copies.</p>
 ${data
   .map(
     (
       x,
     ) => `<p>${x.fp === v.fp ? 'This browser · ' : ''}${h(x.label || x.client || 'Browser')} · ${h(x.status)}<br>Registered ${new Date(x.registered).toLocaleDateString()} · Last key check ${x.last_seen ? new Date(x.last_seen).toLocaleString() : 'unknown'}<br><code>${h(x.fp)}</code> <button class="btn-pill" data-qr="${h(x.fp)}">Compare QR</button></p>
 ${x.fp !== v.fp && x.status !== 'revoked' && v.status === 'active' ? `<div class="tool-row">${x.status === 'pending' ? `<button data-approve="${x.fp}">Approve</button>` : ''}<button data-revoke="${x.fp}">Revoke key</button></div>` : ''}`,
   )
   .join('')}
 <div class="tool-row">${restored && v.status === 'pending' ? '<button id="recover-device">Approve this device with a restored active key</button>' : ''}
 <button id="rename-device">Name this browser</button><button id="inventory">Authentication sessions</button><button id="other-sessions">Sign out other sessions</button><button id="rotate">Generate replacement key</button><button id="export">Encrypted export</button><button id="email">Link recovery email</button><button id="delete-account">Delete account</button></div>
 <p>Export includes loaded history and device secrets. Save the recovery key separately. Media files are referenced only. Restore imports historical keys on this account.</p>
 <h4>Contacts and blocks</h4>
 ${
   contacts
     .map((c) => {
       const sp = store.state.spaces.find(
         (s) => s.kind === 'direct' && s.memberProfiles.some((x) => x.id === c.peer),
       );
       return sp
         ? `<button data-chat="${h(sp.id)}">${h(sp.name)} · ${c.blocked ? 'Blocked' : 'Contact'}</button>`
         : '';
     })
     .join('') || '<p>Manage contacts in conversation privacy.</p>'
 }
 <label>Restore keys <input type="file" accept=".pgp" /></label>`,
  );
  d.querySelector('input').onchange = async (e) => {
    try {
      await recover(e.target.files[0], prompt('Recovery key'));
    } catch {
      status(d, 'Check file, recovery key and account.');
    }
  };
  d.onclick = async (e) => {
    const { id, dataset } = e.target;
    if (dataset.qr) return verifyFingerprint(dataset.qr);
    if (id === 'inventory') return inventory();
    try {
      if (id === 'rename-device') {
        const nickname = prompt('Name this browser (visible to your account)')?.trim().slice(0, 48);
        if (!nickname) return;
        await sb.rpc('device_seen', { key_id: v.fp, agent: browserLabel(), nickname }).throwOnError();
        d.close();
        return security();
      }
      if (dataset.chat) {
        d.close();
        store.openSpace(dataset.chat);
        return;
      }
      if (
        id === 'other-sessions' &&
        confirm(
          'Stop refresh for other sessions? Their access tokens may work until expiry. Revoke device keys separately.',
        )
      ) {
        const { error } = await sb.auth.signOut({ scope: 'others' });
        if (error) throw error;
        status(d, 'Other sessions cannot refresh. Review device keys above.');
      }
      if (
        id === 'recover-device' &&
        restored &&
        confirm('Authorize this browser using your restored encryption identity?')
      ) {
        const proof = await signAction(restored, v.uid, v.fp, true);
        const { error } = await sb.functions.invoke('device-action', { body: proof });
        if (error) throw error;
        location.reload();
        return;
      }
      if (dataset.approve || dataset.revoke) {
        if (
          !confirm(
            dataset.approve
              ? 'Fingerprints match on a device you own?'
              : 'Revoke this device key for future sends?',
          )
        )
          return;
        const proof = await signAction(v.priv, v.uid, dataset.approve || dataset.revoke, !!dataset.approve);
        const result = await sb.functions.invoke('device-action', { body: proof });
        if (result.error) throw result.error;
        d.close();
        return security();
      }
      if (id === 'rotate' && data.filter((x) => x.status === 'active' && x.fp !== v.fp).length === 0)
        return status(d, 'Link another device first.');
      if (
        id === 'rotate' &&
        confirm(
          'Have another approved browser ready to approve the replacement? Current keys stay available for old messages.',
        )
      ) {
        await initVault(v.uid, true);
        location.reload();
      }
      if (id === 'export') await backup(store.state);
      if (id === 'email') {
        const email = prompt('Recovery email you control')?.trim();
        if (!email) return;
        const { error } = await sb.auth.updateUser({ email });
        if (error) throw error;
        status(d, 'Follow the confirmation links in your email. Use Magic Link to recover access.');
      }
      if (
        id === 'delete-account' &&
        prompt(
          'Sign in again within five minutes first. This permanently deletes your account, this device’s keys and uploaded OYE files, including shared files. Messages and exports may remain. Type DELETE to proceed.',
        ) === 'DELETE'
      ) {
        const { data: result, error } = await sb.functions.invoke('delete-account', {
          body: { confirm: 'DELETE' },
        });
        if (error || !result?.ok)
          return status(d, result?.error || 'Sign in again, then retry deletion within five minutes.');
        await pruneVault(store.state, true);
        await sb.auth.signOut({ scope: 'local' });
        location.reload();
      }
    } catch {
      status(d, 'Request failed. Check your session, configuration or remaining active devices.');
    }
  };
}
export async function privacy(space) {
  const sb = await getSupabaseClient(),
    rows = await directory(space.id);
  const peer = space.memberProfiles.find((p) => p.id !== store.state.user.id);
  const contact =
    space.kind === 'direct' && peer
      ? (await sb.from('contacts').select().eq('peer', peer.id).maybeSingle()).data
      : null;
  const d = dialog(
    'Conversation privacy',
    `<p>Verify these active device fingerprints independently. A changed device list pauses sending until you accept it.</p>
 ${rows
   .filter((x) => x.status === 'active')
   .map(
     (x) =>
       `<p>${h(space.memberProfiles.find((p) => p.id === x.owner)?.handle || x.owner)}<br><code>${h(x.fp)}</code> <button class="btn-pill" data-qr="${h(x.fp)}">Compare QR</button></p>`,
   )
   .join('')}
 <div class="tool-row"><button id="trust">Accept these fingerprints</button>
 ${space.kind === 'direct' && peer ? `<button id="block">${contact?.blocked ? 'Unblock' : 'Block'}</button>${!contact?.blocked ? `${!contact ? '<button id="invite-contact">Request contact</button>' : ''}<button id="contact">${contact ? 'Remove contact' : 'Add contact'}</button>` : ''}` : ''}
 ${space.kind === 'finite' && !space.dissolved ? `<button id="remind">${space.membership?.remind !== false ? 'Disable' : 'Enable'} closing reminder</button>` : ''}
 <button id="ai">${space.membership?.ai_consent ? 'Withdraw external AI consent' : 'Allow external AI'}</button>
 <button id="moment">Confirm a moment</button><button id="arrival">Check arrival</button></div>
 <p>Cloud analysis requires every current member to opt in. Recent excerpts and finite room goals may be sent automatically to the configured provider and fallback for topics, summaries, Catch-Up, events and goal suggestions. Keep this off for sensitive conversations.</p>
 <p>Confirming a moment can release waiting messages. Arrival compares a location you choose locally, once, while this window is open. Only confirmation leaves this device.</p>`,
  );
  d.onclick = async (e) => {
    if (e.target.dataset.qr) return verifyFingerprint(e.target.dataset.qr);
    const id = e.target.id;
    if (!id) return;
    try {
      if (id === 'invite-contact') {
        await sb.rpc('contact_action', { other_id: peer.id, act: 'send' }).throwOnError();
        status(d, 'Request sent. View or cancel it in Settings.');
        return;
      }
      if (id === 'trust') await trust(space.id, rows, true);
      else if (id === 'remind')
        await sb
          .from('space_members')
          .update({ remind: space.membership?.remind === false })
          .eq('space_id', space.id)
          .eq('user_id', store.state.user.id)
          .throwOnError();
      else if (id === 'ai')
        await sb
          .from('space_members')
          .update({ ai_consent: !space.membership.ai_consent })
          .eq('space_id', space.id)
          .eq('user_id', store.state.user.id)
          .throwOnError();
      else if (['contact', 'block'].includes(id)) {
        if ((id === 'contact' && contact) || (id === 'block' && contact?.blocked))
          await sb.from('contacts').delete().eq('peer', peer.id).throwOnError();
        else
          await sb
            .from('contacts')
            .upsert({ owner: store.state.user.id, peer: peer.id, blocked: id === 'block' })
            .throwOnError();
      } else if (id === 'arrival' || id === 'moment') {
        if (id === 'arrival') {
          const target = prompt('Destination latitude,longitude · 200 m radius');
          if (!target) return;
          if (!/^-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?$/.test(target.trim()))
            return status(d, 'Enter latitude and longitude separated by a comma.');
          const [lat, lon] = target.split(',').map(Number);
          if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw Error();
          const { coords } = await new Promise((ok, no) =>
            navigator.geolocation.getCurrentPosition(ok, no, { timeout: 12000 }),
          );
          if (
            coords.accuracy > 200 ||
            111195 *
              Math.hypot(coords.latitude - lat, (coords.longitude - lon) * Math.cos((lat * Math.PI) / 180)) >
              200
          )
            return status(d, 'Outside the arrival area or insufficient accuracy.');
        }
        if (!confirm('Confirm now and allow pending moment messages in this space to release?')) return;
        await sb
          .from('moments')
          .insert({ sid: space.id, kind: id === 'arrival' ? 'arrival' : 'recipient' })
          .throwOnError();
      } else return;
      d.close();
      await store.refreshCloudWorkspace();
      store.toast('Saved');
    } catch {
      status(d, 'Could not complete this request. Check permissions and connectivity.');
    }
  };
}
export async function transcribe(m) {
  const key = 'transcript/' + m.id;
  if (m.transcript) {
    store.toggleVoiceTranscript(m.spaceId, m.id);
    return;
  }
  if (!m.voiceUrl || m.locked) return store.toast('Recording unavailable');
  const sb = await getSupabaseClient();
  if (!store.state.prefs.cloudAI || !(await sb.rpc('ai_allowed', { sid: m.spaceId })).data)
    return store.toast('External processing needs your AI setting and all members’ consent.');
  if (
    !confirm(
      'Share this decrypted recording with the configured transcription provider? The transcript stays encrypted in this browser.',
    )
  )
    return;
  const service = await sb.functions.invoke('transcribe', { body: { check: true } });
  if (!service.data?.configured)
    return store.toast(service.data?.error || 'Transcription unavailable. Check the server configuration.');
  const lang = prompt('Language code, e.g. en or hi. Leave empty for automatic detection.', '');
  if (lang === null) return;
  if (lang && !/^[a-z]{2}$/.test(lang)) return store.toast('Use a two-letter language code or leave blank.');
  try {
    const controller = new AbortController();
    const progress = dialog(
      'Transcribing…',
      '<progress aria-label="Waiting for transcript"></progress><p>Cancel stops waiting. Audio already sent may still be processed.</p><button class="btn-pill" id="cancel">Cancel</button>',
    );
    progress.querySelector('#cancel').onclick = () => progress.close();
    progress.addEventListener('close', () => controller.abort(), { once: true });
    const timer = setTimeout(() => controller.abort('timeout'), 45000);
    try {
      const form = new FormData();
      const audio = await (await fetch(m.voiceUrl, { signal: controller.signal })).blob();
      if (audio.size > 10485760) return store.toast('Recordings must be 10 MiB or smaller');
      form.append('file', audio, 'note.webm');
      form.append('sid', m.spaceId);
      form.append('language', lang);
      const { data, error } = await sb.functions.invoke('transcribe', {
        body: form,
        signal: controller.signal,
      });
      if (!progress.open) return;
      if (controller.signal.aborted || !store.state.messages[m.spaceId]?.includes(m)) throw Error();
      if (error || typeof data?.text !== 'string' || !data.text.trim()) throw Error();
      m.transcript = data.text;
      m.transcriptOpen = true;
      if (!m.inked) await local(key, m.transcript);
      store.emit();
    } catch (e) {
      if (progress.open) throw e;
    } finally {
      clearTimeout(timer);
      progress.close();
    }
  } catch {
    store.toast('Check transcription service, consent and file size (10 MiB). Tap to retry.');
  }
}
