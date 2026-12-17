import { searchSpace, refreshIndex } from '../services/search.js';
import * as vault from '../services/vault.js';
import { privacy } from './Security.js';
import { wrap, payload } from '../services/vault.js';
import { store, escapeHtml as esc } from '../state/store.js';
import { getSupabaseClient } from '../services/supabaseClient.js';
import { getCountries, getCountryCallingCode, parsePhoneNumberFromString } from '../vendor.js';
import { discard, enqueue } from '../services/outbox.js';
import { authService } from '../services/authService.js';
export function dialog(title, body) {
  const d = document.createElement('dialog');
  d.className = 'oye-tools';
  d.innerHTML = `<button class="btn-icon" style="float:right" aria-label="Close">×</button><h3>${esc(title)}</h3>${body}<p role="status"></p>`;
  d.querySelector('button').onclick = () => d.close();
  document.body.append(d);
  d.onclose = () => d.remove();
  d.showModal();
  return d;
}
window.addEventListener('oye-logout', () => document.querySelectorAll('dialog').forEach((d) => d.close()));
let nextRequest = 0;
export function phoneFlow(kind) {
  const lookup = kind === 'lookup',
    change = kind === 'change';
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  const d = dialog(
    lookup ? 'Find a contact' : change ? 'Verify a new number' : 'Sign in or recover by SMS',
    `
 <p>${lookup ? 'Send one number to OYE to check for an opted-in match. Both accounts must be verified.' : 'Only enter a mobile number you control.'}</p>
 <form class="auth-form"><select aria-label="Country" class="field-select">${getCountries()
   .sort((a, b) => names.of(a).localeCompare(names.of(b)))
   .map(
     (c) =>
       `<option value="${c}" ${c === 'IN' ? 'selected' : ''}>${esc(names.of(c))} +${getCountryCallingCode(c)}</option>`,
   )
   .join('')}</select>
 <input class="field-input" type="tel" required placeholder="Mobile number" autocomplete="tel">
 ${lookup && (navigator.contacts?.select || window.Capacitor?.Plugins?.OyeDevice) ? '<button type="button" class="btn-pill">Choose a contact</button>' : ''}
 <input class="field-input" hidden autocomplete="one-time-code" inputmode="numeric" placeholder="SMS code">
 <button type="submit" class="btn-pill primary">${lookup ? 'Check number' : 'Request SMS'}</button></form>`,
  );
  const f = d.querySelector('form'),
    [tel, code] = f.querySelectorAll('input'),
    status = d.querySelector('[role=status]'),
    send = f.querySelector('[type=submit]');
  const pick = f.querySelector('[type=button]');
  if (pick)
    pick.onclick = async () => {
      try {
        tel.value = navigator.contacts?.select
          ? (await navigator.contacts.select(['tel'], { multiple: false }))[0].tel[0]
          : (await window.Capacitor.Plugins.OyeDevice.contact()).phone;
      } catch {
        status.textContent = 'No number selected. You can enter one manually.';
      }
    };
  let phone,
    attempts = 0,
    expires = 0;
  f.onsubmit = async (e) => {
    e.preventDefault();
    send.disabled = true;
    try {
      const sb = await getSupabaseClient();
      if (code.hidden) {
        const n = parsePhoneNumberFromString(tel.value, {
          defaultCountry: f.querySelector('select').value,
          extract: false,
        });
        if (!n?.isValid() || n.ext) return (status.textContent = 'Enter a valid mobile number.');
        phone = n.number;
        if (lookup) {
          const { data } = await sb.rpc('find_contact', { number_input: phone }).throwOnError();
          if (!data.length) return (status.textContent = 'No available match.');
          d.close();
          if (confirm('Open a chat with ' + data[0].handle + '?')) await store.startCloudDirectChat(data[0]);
          return;
        }
        if (Date.now() < nextRequest)
          return (status.textContent = 'Please wait a minute before requesting another SMS.');
        nextRequest = Date.now() + 60000;
        const result = change
          ? await sb.auth.updateUser({ phone })
          : await sb.auth.signInWithOtp({
              phone,
              options: { shouldCreateUser: store.siteSettings.allow_signups !== false },
            });
        if (result.error && result.error.status >= 500) throw result.error;
        expires = Date.now() + 300000;
        if (change && store.auth.user?.phone) {
          const old = document.createElement('button');
          old.type = 'button';
          old.className = 'btn-pill';
          old.textContent = 'Verify code sent to old number';
          old.onclick = async () => {
            const token = prompt('Enter code from your old phone');
            if (!token) return;
            const { error } = await sb.auth.verifyOtp({
              phone: '+' + store.auth.user.phone.replace(/^\+/, ''),
              token,
              type: 'phone_change',
            });
            status.textContent = error
              ? 'Code could not be verified'
              : 'Old number verified. Complete the new number check.';
          };
          f.append(old);
        }
        const resend = document.createElement('button');
        resend.type = 'button';
        resend.className = 'btn-pill';
        resend.textContent = 'Request another code';
        resend.onclick = () => {
          if (Date.now() < nextRequest) return (status.textContent = 'Please wait a minute.');
          d.close();
          phoneFlow(kind);
        };
        f.append(resend);
        tel.disabled = true;
        f.querySelector('select').disabled = true;
        code.hidden = false;
        code.required = true;
        code.focus();
        send.textContent = 'Verify code';
        status.textContent = 'If eligible, you will receive an SMS.';
      } else {
        if (Date.now() > expires) return (status.textContent = 'Request a fresh code.');
        if (++attempts > 5) return (status.textContent = 'Request a new code later.');
        const { data, error } = await sb.auth.verifyOtp({
          phone,
          token: code.value.trim(),
          type: change ? 'phone_change' : 'sms',
        });
        if (error) throw error;
        d.close();
        if (change) {
          store.auth.user = (await sb.auth.getUser()).data.user;
          store.emit();
        } else if (data.session) await store.handleAuthSuccess(data.session);
      }
    } catch {
      status.textContent = 'Unable to complete the request. Check the details or try again later.';
    } finally {
      send.disabled = false;
    }
  };
}
function hNames(m, sp) {
  return (
    (m.acknowledgedBy || [])
      .map((id) => esc(sp.memberProfiles.find((p) => p.id === id)?.display_name || 'Former member'))
      .join(', ') || 'No recorded recipients'
  );
}
export async function messageAction(m) {
  const me = store.state.user.id,
    sp = store.getSpace(m.spaceId),
    own = m.senderId === me;
  const d = dialog(
    'Message',
    m.pending
      ? '<button class="btn-pill" id="retry">Retry</button><button class="btn-pill" id="discard">Discard failed message</button>'
      : `<p>Acknowledged by ${hNames(m, sp)}</p><div class="tool-row">
      ${own && !m.stamped && !m.ribbonId && !m.legacy && !m.locked ? '<button id="edit">Edit text</button>' : ''}
      ${own ? '<button id="delete">Delete for everyone</button>' : '<button id="report">Report selected text</button>'}
      ${!m.inked && !m.locked && !m.legacy && Object.values(store.state.ribbons).some((r) => r.spaceId === sp.id) ? '<button id="topic">Link to topic</button>' : ''}<button id="hide">Delete for me</button>${['👍', '❤', '🙏', '😂'].map((r) => `<button id="react" data-reaction="${r}">${r}</button>`).join('')}</div>`,
  );
  const db = await getSupabaseClient();
  const { data: tally } = await db.rpc('reactions', { sid: m.spaceId });
  if (Array.isArray(tally))
    d.querySelector('[role=status]').textContent = tally
      .filter((r) => r.mid === m.id)
      .map((r) => r.reaction + ' ' + r.amount)
      .join(' ');
  d.onclick = async (e) => {
    const id = e.target.id;
    if (!id) return;
    d.close();
    if (id === 'retry') {
      m.failed = false;
      return enqueue(store, m);
    }
    if (id === 'discard') return discard(store, m);
    try {
      const sb = await getSupabaseClient();
      if (id === 'topic') {
        const rs = Object.values(store.state.ribbons).filter(
          (r) =>
            r.spaceId === sp.id &&
            store.state.messages[sp.id].some((x) => x.ribbonId === r.id && x.createdAt < m.createdAt),
        );
        const choice = prompt(
          'Private topic across your approved devices · 0 automatic · -1 exclude\n' +
            rs.map((r, i) => i + 1 + ' · ' + r.title).join('\n'),
        );
        if (choice === null || !choice.trim()) return;
        const n = Number(choice);
        if (!Number.isInteger(n) || n < -1 || n > rs.length) return store.toast('Choose a listed topic');
        const pins = { ...sp.topicPins, [m.id]: rs[n - 1]?.id || null };
        if (n === 0) delete pins[m.id];
        const private_topic = await wrap(sp.id, m.id, 'private-topic', {
          choice: n === 0 ? 'auto' : pins[m.id],
        });
        await sb.from('message_flags').upsert({ owner: me, mid: m.id, private_topic }).throwOnError();
        sp.topicPins = pins;
        store.emit();
        return;
      }
      if (id === 'report') {
        const evidence = prompt(
          'Only this text will be shared in plaintext with site operators. Review before submitting.',
          m.text.slice(0, 4096),
        );
        if (evidence) await sb.from('reports').insert({ subject: m.senderId, evidence }).throwOnError();
        return;
      }
      if (id === 'react' || id === 'hide') {
        await sb
          .from('message_flags')
          .upsert({
            owner: me,
            mid: m.id,
            hidden: id === 'hide',
            reaction: m.reaction === e.target.dataset.reaction ? null : e.target.dataset.reaction || null,
          })
          .throwOnError();
        return store.refreshCloudWorkspace();
      }
      let query = sb.from('messages');
      if (id === 'edit') {
        const body = prompt('Edit message', m.text)?.trim();
        if (!body) return;
        query = query.update({
          body: await wrap(
            m.spaceId,
            m.id,
            'post/' + m.priority,
            payload({ ...m, text: body, attachments: m.voiceItem ? [m.voiceItem] : m.attachments }),
          ),
        });
      } else if (
        confirm(
          m.ribbonId
            ? 'Delete this message for everyone and unfold its summary to remove linked excerpts?'
            : 'Delete this message for everyone?',
        )
      )
        query = query.delete();
      else return;
      await query.eq('id', m.id).select('id').single().throwOnError();
      await store.refreshCloudWorkspace();
    } catch {
      store.toast('Message update failed');
    }
  };
}
export function jump(m) {
  if (!m || !store.getSpace(m.spaceId)) return store.toast('Original unavailable');
  const list = store.state.messages[m.spaceId];
  store.ui.historyWindow = {
    sid: m.spaceId,
    count: Math.max(100, list.length - list.findIndex((x) => x.id === m.id) + 10),
  };
  store.closeModal();
  store.openSpace(m.spaceId);
  store.ui.spaceTab = 'stream';
  if (store.state.ribbons[m.ribbonId]) store.state.ribbons[m.ribbonId].expanded = true;
  store.emit();
  const row = document.querySelector('[data-msg-id="' + CSS.escape(m.id) + '"]');
  row?.scrollIntoView({ block: 'center' });
  row?.animate([{ opacity: 0.3 }, { opacity: 1 }], 700);
}
export function tools(space, msgs) {
  const group = (space.owner || space.membership?.delegated) && space.kind !== 'direct';
  const d = dialog(
    space.name,
    `<div class="tool-row">
 <button id="privacy">Privacy & keys</button><button id="pinned">${space.pinned ? 'Unpin' : 'Pin'}</button><button id="muted">${space.muted ? 'Unmute' : 'Mute'}</button>
 <button id="shelf">Shared media & Shelf</button>
 ${space.owner && space.kind === 'finite' ? `<button id="rotate">Replace invite</button>` : ''}${group ? `<button id="description">Description</button><button id="add">Add by handle</button>${space.kind === 'finite' ? '<button id="extend">Extend room</button>' : ''}` : ''}</div>
 <details><summary>Members · ${space.memberProfiles.length}</summary>${space.memberProfiles.map((p) => `<p>${esc(p.display_name)} ${esc(p.handle)} ${space.owner && p.id !== store.state.user.id ? `<button id="promote" data-peer="${esc(p.id)}">Delegate</button> <button id="demote" data-peer="${esc(p.id)}">Revoke role</button> <button class="btn-pill" data-remove="${esc(p.id)}">Remove</button>` : ''}</p>`).join('')}</details>
 <input class="field-input" placeholder="Search messages and replies" type="search">
 <label><input type="checkbox"> Stamped by me</label><section></section>`,
  );
  const [q, check] = d.querySelectorAll('input');
  let ready = false;
  const render = () => {
    const section = d.querySelector('section');
    section.replaceChildren();
    if (!store.getSpace(space.id) || vault.current()?.status === 'revoked') {
      d.close();
      return;
    }
    if (!ready) {
      section.textContent = 'Opening encrypted index…';
      return;
    }
    const hits = searchSpace(space.id, q.value, check.checked);
    let offset = 0;
    const more = () => {
      const chunk = hits.slice(offset, offset + 40);
      offset += chunk.length;
      for (const { m, text } of chunk) {
        const b = document.createElement('button');
        b.textContent = (m.stamped ? '✓✓ ' : '') + text;
        b.onclick = () => {
          const match = store.state.messages[space.id]?.find((x) => x.id === m.id);
          d.close();
          if (match) jump(match);
        };
        section.append(b);
      }
      if (offset < hits.length) {
        const next = document.createElement('button');
        next.textContent = 'More results';
        next.onclick = () => {
          next.remove();
          more();
        };
        section.append(next);
      }
    };
    more();
    if (!hits.length) section.textContent = 'No matching messages';
  };
  d.oninput = render;
  render();
  window.addEventListener('oye-index', render);
  d.addEventListener('close', () => window.removeEventListener('oye-index', render), { once: true });
  refreshIndex(store.state, vault)
    .then(() => {
      ready = true;
      render();
    })
    .catch(() => {
      d.querySelector('section').textContent = 'Search unavailable. Check browser storage.';
    });
  d.onclick = async (e) => {
    const { id, dataset } = e.target;
    if (!id && !dataset.remove) return;
    d.close();
    try {
      if (id === 'privacy') return privacy(space);
      if (['rotate', 'promote', 'demote'].includes(id)) return store.manage(space.id, id, dataset.peer || '');
      if (id === 'shelf') {
        store.ui.spaceTab = 'shelf';
        return store.emit();
      }
      if (['pinned', 'muted'].includes(id)) {
        const sb = await getSupabaseClient();
        await sb
          .from('space_members')
          .update({ [id]: !space[id] })
          .eq('user_id', store.state.user.id)
          .eq('space_id', space.id)
          .select('user_id')
          .single()
          .throwOnError();
        space[id] = !space[id];
        return store.emit();
      }
      if (dataset.remove) {
        if (confirm('Remove member?')) await store.manage(space.id, 'remove', dataset.remove);
        return;
      }
      let value = prompt(
        { description: 'Group description', extend: 'Extra hours', add: 'Exact @handle' }[id],
        id === 'description' ? space.goal || '' : '',
      );
      if (value === null) return;
      if (id === 'add') {
        const p = (await authService.searchProfiles(value)).find((x) => x.handle === value);
        if (!p) return store.toast('Handle not found');
        value = p.id;
      }
      await store.manage(space.id, id, value);
    } catch {
      store.toast('Could not update conversation');
    }
  };
}
