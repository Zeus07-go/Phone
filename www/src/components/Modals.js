import { catchUp } from '../services/insights.js';
import { jump } from './Tools.js';
import { getSupabaseClient } from '../services/supabaseClient.js';
import { storageAdapter } from '../services/storageAdapter.js';
import { store, escapeHtml, formatTime } from '../state/store.js';
import { speechService } from '../services/speechService.js';
import { authService } from '../services/authService.js';

let newSpaceTab = 'direct'; // 'direct' | 'group' | 'join'
let profileSearchResults = [];
let profileSearchQuery = '';
let selectedGroupMembers = new Map();
let searchTimer = null;

export function renderModals(container) {
  const modal = store.ui.modal;
  if (modal?.type === 'new-space' && container.lastModal === modal) {
    const previous = container.querySelector('#modal-cloud-group-form');
    if (previous) modal.draft = Object.fromEntries(new FormData(previous));
  }
  container.lastModal = modal;

  if (!modal) {
    selectedGroupMembers.clear();
    profileSearchResults = [];
    profileSearchQuery = '';
    clearTimeout(searchTimer);
    container.innerHTML = '';
    return;
  }

  let bodyHtml = '';

  if (modal.type === 'new-space') {
    const chips = [...selectedGroupMembers.values()];
    bodyHtml = `
      <div class="modal-head">
        <h3>Start Chat or Space</h3>
        <button class="btn-icon" data-action="close-modal">✕</button>
      </div>
      <div class="segmented" style="width:100%;display:grid;grid-template-columns:1fr 1fr 1fr;">
        <button class="${newSpaceTab === 'direct' ? 'active' : ''}" data-action="ns-tab" data-tab="direct">Find @handle</button>
        <button class="${newSpaceTab === 'group' ? 'active' : ''}" data-action="ns-tab" data-tab="group">Circle / Room</button>
        <button class="${newSpaceTab === 'join' ? 'active' : ''}" data-action="ns-tab" data-tab="join">Join Code</button>
      </div>

      ${
        newSpaceTab === 'direct'
          ? `
        <div class="field-group">
          <label class="field-label">Search Registered OYE Users</label>
          <input class="field-input" id="cloud-profile-search" placeholder="Enter exact @handle…" value="${escapeHtml(profileSearchQuery)}" />
        </div>
        <div class="profile-pick-list" id="cloud-profile-results">
          ${
            profileSearchResults.length === 0
              ? `
            <div style="font-size:12.5px;color:var(--text-muted);padding:10px 2px;">
              ${profileSearchQuery ? 'No matching users found.' : 'Type the exact @handle to find people on OYE.'}
            </div>
          `
              : profileSearchResults
                  .map(
                    (p) => `
            <button class="profile-pick-row" data-action="start-cloud-dm" data-uid="${escapeHtml(p.id)}">
              <span class="avatar sm color-live" style="background:${escapeHtml(p.avatar_color || '#B85C32')};">${escapeHtml((p.display_name || 'OY').slice(0, 2).toUpperCase())}</span>
              <div style="flex:1;text-align:left;">
                <div style="font-family:var(--font-display);font-weight:600;font-size:13.5px;">${escapeHtml(p.display_name)}</div>
                <div style="font-family:var(--font-mono);font-size:11px;color:var(--text-muted);">${escapeHtml(p.handle)}</div>
              </div>
              <span class="btn-pill primary" style="padding:4px 10px;font-size:11.5px;">Message</span>
            </button>
          `,
                  )
                  .join('')
          }
        </div>
      `
          : ''
      }

      ${
        newSpaceTab === 'group'
          ? `
        <form id="modal-cloud-group-form" style="display:flex;flex-direction:column;gap:12px;">
          <div class="field-group">
            <label class="field-label">Space Type</label>
            <select class="field-select" name="kind" id="cloud-group-kind">
              <option value="circle">Permanent Circle (Stream/Shelf + 14d Vault)</option>
              <option value="finite">Finite Room (Timed · Invite Link · Receipt Card)</option>
            </select>
          </div>
          <div class="field-group">
            <label class="field-label">Space Name</label>
            <input class="field-input" name="name" placeholder="e.g., Studio Crew, Weekend Trip" required />
          </div>
          <div class="field-group" id="cloud-field-goal" hidden>
            <label class="field-label">Description or goal</label>
            <input class="field-input" name="goal" placeholder="Description or goal" />
          </div>
          <div class="field-group" id="cloud-field-duration" hidden>
            <label class="field-label">Auto-Dissolve Timer</label>
            <select class="field-select" name="durationHours">
              <option value="24">24 hours</option>
              <option value="72" selected>3 days</option>
              <option value="168">7 days</option>
              <option value="336">14 days</option>
              <option value="720">30 days</option>
            </select>
          </div>
          <div class="field-group">
            <label class="field-label">Add Members by @handle</label>
            <input class="field-input" id="cloud-group-member-search" placeholder="Exact @handle…" value="${escapeHtml(profileSearchQuery)}" />
            ${
              chips.length > 0
                ? `
              <div class="member-chips">
                ${chips
                  .map(
                    (c) => `
                  <span class="badge-inline">
                    ${escapeHtml(c.display_name)} (${escapeHtml(c.handle)})
                    <button type="button" data-action="remove-group-member" data-uid="${escapeHtml(c.id)}" style="margin-left:4px;color:var(--text-muted);">✕</button>
                  </span>
                `,
                  )
                  .join('')}
              </div>
            `
                : ''
            }
            ${
              profileSearchResults.length > 0
                ? `
              <div class="profile-pick-list" style="max-height:140px;">
                ${profileSearchResults
                  .filter((p) => !selectedGroupMembers.has(p.id))
                  .map(
                    (p) => `
                  <button type="button" class="profile-pick-row" data-action="add-group-member" data-uid="${escapeHtml(p.id)}">
                    <span class="avatar sm color-live" style="background:${escapeHtml(p.avatar_color || '#B85C32')};">${escapeHtml((p.display_name || 'OY').slice(0, 2).toUpperCase())}</span>
                    <div style="flex:1;text-align:left;">
                      <div style="font-size:13px;font-weight:600;">${escapeHtml(p.display_name)}</div>
                      <div style="font-family:var(--font-mono);font-size:10.5px;color:var(--text-muted);">${escapeHtml(p.handle)}</div>
                    </div>
                    <span class="btn-pill subtle" style="padding:3px 9px;font-size:11px;">+ Add</span>
                  </button>
                `,
                  )
                  .join('')}
              </div>
            `
                : ''
            }
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" class="btn-pill" data-action="close-modal">Cancel</button>
            <button type="submit" class="btn-pill primary">Create Space</button>
          </div>
        </form>
      `
          : ''
      }

      ${
        newSpaceTab === 'join'
          ? `
        <form id="modal-join-room-form" style="display:flex;flex-direction:column;gap:12px;">
          <div class="field-group">
            <label class="field-label">Finite Room Invite Code or Link</label>
            <input class="field-input" name="code" placeholder="Paste invite code or ?room= link" required />
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" class="btn-pill" data-action="close-modal">Cancel</button>
            <button type="submit" class="btn-pill primary">Join Room</button>
          </div>
        </form>
      `
          : ''
      }
    `;
  } else if (modal.type === 'forward') {
    const msg = modal.payload.msg;
    bodyHtml = `
      <div class="modal-head">
        <h3>Forward Message</h3>
        <button class="btn-icon" data-action="close-modal">✕</button>
      </div>
      <div class="shelf-card" style="font-size:13px;">
        <span class="shelf-card-kind">From ${escapeHtml(msg.senderName)}</span>
        <div>${escapeHtml(msg.text || msg.transcript || '(Attachment)')}</div>
      </div>
      <form id="modal-forward-form" style="display:flex;flex-direction:column;gap:12px;">
        <div class="field-group">
          <label class="field-label">Destination</label>
          <select class="field-select" name="targetSpaceId">
            ${store.state.spaces
              .filter((s) => !(s.kind === 'finite' && s.dissolved))
              .map(
                (s) => `
              <option value="${escapeHtml(s.id)}">${escapeHtml(s.name)} (${s.kind})</option>
            `,
              )
              .join('')}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">Delivery</label>
          <select class="field-select" name="delivery">
            <option value="now">Send Now</option>
            <option value="when_free">Park as Quiet Drop (Send When Free)</option>
          </select>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="btn-pill" data-action="close-modal">Cancel</button>
          <button type="submit" class="btn-pill primary">Forward</button>
        </div>
      </form>
    `;
  } else if (modal.type === 'edit-ribbon') {
    const r = store.state.ribbons[modal.payload.ribbonId];
    if (!r) {
      store.closeModal();
      return;
    }
    bodyHtml = `
      <div class="modal-head">
        <h3>Edit Blur Ribbon Summary</h3>
        <button class="btn-icon" data-action="close-modal">✕</button>
      </div>
      <form id="modal-edit-ribbon-form" style="display:flex;flex-direction:column;gap:12px;">
        <div class="field-group">
          <label class="field-label">Ribbon Title</label>
          <input class="field-input" name="title" value="${escapeHtml(r.title)}" required />
        </div>
        <div class="field-group">
          <label class="field-label">Overview</label>
          <textarea class="field-textarea" name="overview" rows="3">${escapeHtml(r.summary?.overview || '')}</textarea>
        </div>
        <div class="field-group">
          <label class="field-label">Key Takeaways (One Per Line)</label>
          <textarea class="field-textarea" name="pointsText" rows="5">${escapeHtml((r.summary?.points || []).join('\n'))}</textarea>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="btn-pill" data-action="close-modal">Cancel</button>
          <button type="submit" class="btn-pill primary">Save Summary</button>
        </div>
      </form>
    `;
  } else if (modal.type === 'driving-rules') {
    const r = store.state.drivingRules;
    bodyHtml = `
      <div class="modal-head">
        <h3>Driving & Auto-TTS Rules</h3>
        <button class="btn-icon" data-action="close-modal">✕</button>
      </div>
      <form id="modal-driving-form" style="display:flex;flex-direction:column;gap:14px;">
        <div class="field-group">
          <label class="field-label">Auto-TTS Chat Scope</label>
          <select class="field-select" name="scope">
            <option value="all" ${r.scope === 'all' ? 'selected' : ''}>All Chats</option>
            <option value="pinned" ${r.scope === 'pinned' ? 'selected' : ''}>Pinned only</option><option value="selected" ${r.scope === 'selected' ? 'selected' : ''}>Selected only</option>
            <option value="direct" ${r.scope === 'direct' ? 'selected' : ''}>Direct Messages Only (Mute Groups)</option>
          </select>
        </div>
        <label style="display:flex;align-items:center;gap:10px;font-size:13.5px;cursor:pointer;">
          <input type="checkbox" name="readMuted" ${r.readMuted ? 'checked' : ''}> Read muted chats</label>
          ${window.Capacitor?.Plugins?.OyeDevice ? `<label><input type="checkbox" name="headset" ${r.headset ? 'checked' : ''}> Activate when a headset or Bluetooth audio output connects while running</label>` : ''}
          <label><input type="checkbox" name="trustedOnly" ${r.trustedOnly ? 'checked' : ''}> Limit Latch overrides to trusted chats</label>
          <label><input type="checkbox" name="sound" ${r.sound !== false ? 'checked' : ''}> Notification sounds</label>
          <label><input type="checkbox" name="vibrate" ${r.vibrate !== false ? 'checked' : ''}> Vibration where available</label>
          ${['trusted', 'exclude'].map((k) => `<label>${k === 'trusted' ? 'Trusted chats' : 'Never read aloud'}<select multiple class="field-select" name="${k}">${store.state.spaces.map((sp) => `<option value="${escapeHtml(sp.id)}" ${r[k]?.includes(sp.id) ? 'selected' : ''}>${escapeHtml(sp.name)}</option>`).join('')}</select></label>`).join('')}
          <label>Selected for reading<select multiple class="field-select" name="selected">${store.state.spaces.map((sp) => `<option value="${escapeHtml(sp.id)}" ${r.selected?.includes(sp.id) ? 'selected' : ''}>${escapeHtml(sp.name)}</option>`).join('')}</select></label>
          <label>Exceptions for ${escapeHtml(store.getActiveModeObject().name)}<select multiple class="field-select" name="exceptions">${store.state.spaces.map((sp) => `<option value="${escapeHtml(sp.id)}" ${r.allowed?.[store.state.activeMode]?.includes(sp.id) ? 'selected' : ''}>${escapeHtml(sp.name)}</option>`).join('')}</select></label>
          <label>
          <input type="checkbox" name="smartFilter" ${r.smartFilter ? 'checked' : ''} />
          Smart Filter (skips OTPs & raw URLs; announces Sender Name first)
        </label>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="btn-pill" data-action="close-modal">Close</button>
          <button type="submit" class="btn-pill primary">Save Rules</button>
        </div>
      </form>
    `;
  } else if (modal.type === 'custom-mode') {
    bodyHtml = `
      <div class="modal-head">
        <h3>Create Custom OYE Mode</h3>
        <button class="btn-icon" data-action="close-modal">✕</button>
      </div>
      <form id="modal-custom-mode-form" style="display:flex;flex-direction:column;gap:12px;">
        <div class="field-group">
          <label class="field-label">Mode Label</label>
          <input class="field-input" name="name" placeholder="e.g., At Gym, Lab Hours, Commuting" required />
        </div>
        <div class="field-group">
          <label class="field-label">Micro-Glyph (2–4 chars)</label>
          <input class="field-input" name="glyph" maxlength="4" placeholder="GYM" required />
        </div>
        <div class="field-group">
          <label class="field-label">Description</label>
          <input class="field-input" name="description" placeholder="Short rule note" />
        </div>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" name="autoTts" /> Auto-TTS incoming messages</label>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" name="batchDigest" checked /> Batch notifications into Calm Digest</label>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" name="desaturate" /> Softly desaturate non-essential UI</label>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" name="allowLatch" checked /> Allow 3-second OYE Latch emergency override</label>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="btn-pill" data-action="close-modal">Cancel</button>
          <button type="submit" class="btn-pill primary">Save & Activate</button>
        </div>
      </form>
    `;
  } else if (modal.type === 'digest') {
    const groups = catchUp(store.state);
    bodyHtml = `<div class="modal-head"><h3>Catch-Up · Focus digest</h3><button class="btn-icon" data-action="close-modal">×</button></div>
 ${
   groups
     .map(
       ({
         sp,
         items,
       }) => `<section class="shelf-card"><div class="tool-row"><strong>${escapeHtml(sp.name)}</strong><button class="btn-pill" data-action="dismiss-space" data-id="${escapeHtml(sp.id)}">Caught up</button></div>
 ${items.map((it, i) => `${i === 3 ? '<details><summary>More updates</summary>' : ''}<button class="insight-row" data-action="${it.call ? 'missed' : 'jump'}" data-space="${escapeHtml(sp.id)}" data-id="${escapeHtml(it.id)}"><b>${escapeHtml(it.kind)} · ${escapeHtml(it.senderName)} ${it.stamped ? '✓✓' : ''}</b>${escapeHtml(it.text.slice(0, 185))}</button>${it.call ? '' : `<button class="btn-pill" data-action="dismiss-one" data-space="${escapeHtml(sp.id)}" data-id="${escapeHtml(it.id)}">Dismiss</button>`}`).join('')}${items.length > 3 ? '</details>' : ''}</section>`,
     )
     .join('') || 'You’re caught up.'
 }
 <div class="tool-row"><button class="btn-pill" data-action="read-digest">Read highlights</button><button class="btn-pill primary" data-action="clear-digest">Mark all caught up</button></div>`;
  } else if (modal.type === 'parked-drops') {
    const drops = store.state.parkedDrops;
    bodyHtml = `
      <div class="modal-head">
        <h3>Parked Quiet Drops (${drops.length})</h3>
        <button class="btn-icon" data-action="close-modal">✕</button>
      </div>
      ${
        drops.length === 0
          ? `<div style="color:var(--text-muted);font-size:13px;">No parked messages waiting.</div>`
          : `
        <div style="display:flex;flex-direction:column;gap:10px;">
          ${drops
            .map(
              (d) => `
            <div class="shelf-card">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span class="shelf-card-kind">${d.localOnly ? 'On this browser · ' : ''}${d.failed ? 'Release failed · edit to retry · ' : ''}To ${escapeHtml(d.spaceName)} · ${escapeHtml(d.triggerType === 'scheduled' ? new Date(d.scheduledAt).toLocaleString() : d.triggerType === 'moment' ? d.momentLabel : 'When Free')}</span>
              </div>
              <div style="font-size:13px;">${escapeHtml(d.text)}</div>
              <div style="display:flex;gap:8px;margin-top:4px;">
                <button class="btn-pill primary" style="padding:5px 10px;font-size:11.5px;" data-action="release-drop" data-id="${escapeHtml(d.id)}">${d.localOnly ? 'Schedule in 1 min' : 'Send Now'}</button><button class="btn-pill" data-action="edit-drop" data-id="${escapeHtml(d.id)}">Edit</button>
                <button class="btn-pill" style="padding:5px 10px;font-size:11.5px;color:var(--danger);" data-action="cancel-drop" data-id="${escapeHtml(d.id)}">Cancel</button>
              </div>
            </div>
          `,
            )
            .join('')}
        </div>
      `
      }
    `;
  } else if (modal.type === 'lightbox') {
    bodyHtml = `
      <div class="modal-head">
        <h3>${escapeHtml(modal.payload.name || 'Photo')}</h3>
        <button class="btn-icon" data-action="close-modal">✕</button>
      </div>
      <img src="${escapeHtml(modal.payload.url)}" alt="${escapeHtml(modal.payload.name || '')}" style="width:100%;border-radius:14px;max-height:68dvh;object-fit:contain;background:var(--bg-canvas);" />
    `;
  }

  container.innerHTML = `
    <div class="modal-backdrop" data-action="backdrop-close">
      <div class="modal-card" role="dialog" aria-modal="true">
        ${bodyHtml}
      </div>
    </div>
  `;

  const bindProfileSearch = (selector) => {
    const el = container.querySelector(selector);
    if (!el) return;
    el.oninput = () => {
      profileSearchQuery = el.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(async () => {
        profileSearchResults = await authService.searchProfiles(profileSearchQuery);
        if (store.ui.modal !== modal) return;
        renderModals(container);
        const reFocus = container.querySelector(selector);
        if (reFocus) {
          reFocus.focus();
          reFocus.setSelectionRange(reFocus.value.length, reFocus.value.length);
        }
      }, 220);
    };
  };
  bindProfileSearch('#cloud-profile-search');
  bindProfileSearch('#cloud-group-member-search');

  const cloudKindSel = container.querySelector('#cloud-group-kind');
  if (cloudKindSel) {
    for (const [k, v] of Object.entries(modal.draft || {})) {
      const field = container.querySelector('#modal-cloud-group-form').elements.namedItem(k);
      if (field) field.value = v;
    }
    const sync = () => {
      const k = cloudKindSel.value;
      container.querySelector('#cloud-field-goal').hidden = false;
      container.querySelector('#cloud-field-duration').hidden = k !== 'finite';
    };
    cloudKindSel.onchange = sync;
    sync();
  }

  container.querySelector('#modal-cloud-group-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const memberIds = [...selectedGroupMembers.keys()];
    selectedGroupMembers.clear();
    profileSearchResults = [];
    profileSearchQuery = '';
    await store.createCloudGroupSpace({
      kind: fd.get('kind'),
      name: fd.get('name'),
      goal: fd.get('goal') || '',
      memberIds,
      durationHours: fd.get('durationHours') || 72,
    });
  });

  container.querySelector('#modal-join-room-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    let raw = String(fd.get('code') || '').trim();
    const match = raw.match(/[?&]room=([^&#]+)/i) || raw.match(/\/room\/([^/?#]+)/i);
    if (match?.[1]) raw = decodeURIComponent(match[1]);
    await store.joinFiniteRoomByCode(raw);
  });

  container.querySelector('#modal-forward-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const targetSpaceId = fd.get('targetSpaceId');
    const delivery = fd.get('delivery');
    const msg = modal.payload.msg;
    const attachments = [];
    try {
      for (const a of [
        ...msg.attachments,
        ...(msg.voiceStoragePath
          ? [
              msg.voiceItem || {
                storageBucket: 'oye-voice',
                storagePath: msg.voiceStoragePath,
                name: 'voice.webm',
                url: msg.voiceUrl,
              },
            ]
          : []),
      ]) {
        if (!a.url) throw Error();
        const data = await (await fetch(a.url)).blob();
        attachments.push(
          await storageAdapter.uploadAttachment(new File([data], a.name, { type: data.type })),
        );
      }
    } catch {
      return store.toast('Unable to copy media');
    }
    const forwardedText = msg.text
      ? `Forwarded from ${msg.senderName}:\n${msg.text}`
      : `Forwarded from ${msg.senderName}`;
    if (delivery === 'when_free') {
      store.parkMessage({
        spaceId: targetSpaceId,
        text: forwardedText,
        triggerType: 'when_free',
        attachments,
      });
    } else {
      store.sendMessage({ spaceId: targetSpaceId, text: forwardedText, attachments });
    }
    store.closeModal();
  });

  container.querySelector('#modal-edit-ribbon-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    store.updateRibbonSummary(modal.payload.ribbonId, {
      title: fd.get('title'),
      overview: fd.get('overview'),
      pointsText: fd.get('pointsText'),
    });
  });

  container.querySelector('#modal-driving-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    store.updateDrivingRules({
      scope: fd.get('scope'),
      headset: fd.has('headset'),
      readMuted: fd.has('readMuted'),
      selected: fd.getAll('selected'),
      exclude: fd.getAll('exclude'),
      trusted: fd.getAll('trusted'),
      sound: fd.has('sound'),
      vibrate: fd.has('vibrate'),
      trustedOnly: fd.has('trustedOnly'),
      allowed: { ...store.state.drivingRules.allowed, [store.state.activeMode]: fd.getAll('exceptions') },
      smartFilter: fd.get('smartFilter') === 'on',
    });
    store.closeModal();
    store.toast('Driving Auto-TTS rules saved');
  });

  container.querySelector('#modal-custom-mode-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    store.saveCustomMode({
      id: 'custom_' + Date.now(),
      name: String(fd.get('name')).trim(),
      glyph: String(fd.get('glyph')).trim().toUpperCase(),
      description: String(fd.get('description') || '').trim(),
      autoTts: fd.get('autoTts') === 'on',
      batchDigest: fd.get('batchDigest') === 'on',
      desaturate: fd.get('desaturate') === 'on',
      allowLatch: fd.get('allowLatch') === 'on',
    });
    store.closeModal();
  });

  container.onclick = async (e) => {
    if (e.target.dataset.action === 'backdrop-close' || e.target.closest('[data-action="close-modal"]')) {
      store.closeModal();
      return;
    }
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'dismiss-one') {
      const m = store.state.messages[btn.dataset.space]?.find((x) => x.id === btn.dataset.id);
      if (!m) return;
      const sb = await getSupabaseClient();
      const { error } = await sb
        .from('message_flags')
        .upsert({ owner: store.state.user.id, mid: m.id, dismissed: true });
      if (error) return store.toast('Could not save dismissal');
      m.dismissed = true;
      store.state.focusDigest = store.state.focusDigest.filter((x) => x.id !== m.id);
      store.emit();
      return;
    }
    if (action === 'dismiss-space') return store.clearFocusDigest(btn.dataset.id);
    if (action === 'missed') {
      store.closeModal();
      return store.openSpace(btn.dataset.space);
    }
    if (action === 'jump') {
      const m = store.state.messages[btn.dataset.space]?.find((x) => x.id === btn.dataset.id);
      return m ? jump(m) : store.toast('Original unavailable');
    }
    if (action === 'ns-tab') {
      newSpaceTab = btn.dataset.tab;
      renderModals(container);
    } else if (action === 'start-cloud-dm') {
      const profile = profileSearchResults.find((p) => p.id === btn.dataset.uid);
      if (profile) {
        profileSearchResults = [];
        profileSearchQuery = '';
        await store.startCloudDirectChat(profile);
      }
    } else if (action === 'add-group-member') {
      const profile = profileSearchResults.find((p) => p.id === btn.dataset.uid);
      if (profile) {
        selectedGroupMembers.set(profile.id, profile);
        renderModals(container);
      }
    } else if (action === 'remove-group-member') {
      selectedGroupMembers.delete(btn.dataset.uid);
      renderModals(container);
    } else if (action === 'read-digest') {
      for (const it of catchUp(store.state).flatMap((g) => g.items.slice(0, 3))) {
        speechService.enqueue({
          id: it.id,
          prefixName: `${it.senderName} in ${it.spaceName}`,
          text: it.text,
          smartFilter: true,
        });
      }
    } else if (action === 'clear-digest') {
      store.clearFocusDigest();
    } else if (action === 'release-drop') {
      store.changeDrop(btn.dataset.id, 'release');
    } else if (action === 'edit-drop') store.changeDrop(btn.dataset.id, 'edit');
    else if (action === 'cancel-drop') {
      store.changeDrop(btn.dataset.id, 'cancel');
    }
  };
}
