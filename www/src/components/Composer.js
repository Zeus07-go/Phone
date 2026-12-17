import { discardDraft } from '../services/vault.js';
import { receipt } from './Receipt.js';
import { store, escapeHtml } from '../state/store.js';
import { INK_PRESETS, buildInkMeta } from '../services/inkSweeper.js';
import { speechService } from '../services/speechService.js';
import { audioEngine } from '../services/audioEngine.js';
import { storageAdapter } from '../services/storageAdapter.js';
import { nativeBridge } from '../services/nativeBridge.js';

// Persistent draft state per space so re-renders never wipe typing
const drafts = new Map();
const fresh = () => ({
  text: '',
  inkEnabled: false,
  inkPreset: '24h',
  inkCustomHours: 48,
  parkPopoverOpen: false,
  inkPopoverOpen: false,
  pendingAttachments: [],
  dictating: false,
  recordingVoice: false,
  mediaRecorder: null,
  audioChunks: [],
  recordStartedAt: 0,
});
window.addEventListener('oye-logout', () => {
  for (const d of drafts.values())
    if (d.mediaRecorder) {
      d.mediaRecorder.onstop = null;
      d.mediaRecorder.stream.getTracks().forEach((t) => t.stop());
    }
  drafts.clear();
});

export function stopRecordings(except) {
  for (const [key, d] of drafts)
    if (key !== except) {
      if (d.mediaRecorder) {
        d.mediaRecorder.onstop = null;
        d.mediaRecorder.stream.getTracks().forEach((t) => t.stop());
        d.recordingVoice = false;
        d.mediaRecorder = null;
      }
      if (d.dictating) {
        speechService.stopDictation();
        d.dictating = false;
      }
    }
}
export function renderComposer(container, space) {
  const key = store.state.user.id + ':' + space.id;
  if (!drafts.has(key)) drafts.set(key, fresh());
  const draftState = drafts.get(key);
  if (space.kind === 'finite' && space.dissolved) {
    container.innerHTML = `
      <div class="composer-dock">
        <div class="composer-status-strip">
          <span>This Finite Room has dissolved cleanly into its permanent Receipt Card.</span>
          <button class="btn-pill primary" data-action="view-receipt">Open Receipt Card</button>
        </div>
      </div>
    `;
    container.onclick = (e) => {
      if (e.target.closest('[data-action="view-receipt"]')) {
        receipt(space);
      }
    };
    return;
  }

  const activeInkPreset = INK_PRESETS.find((p) => p.id === draftState.inkPreset);
  const inkLabel =
    draftState.inkPreset === 'custom'
      ? `${draftState.inkCustomHours}h`
      : activeInkPreset?.label || '24 hours';

  container.innerHTML = `
    <div class="composer-dock">
      ${
        draftState.inkEnabled || draftState.pendingAttachments.length > 0 || draftState.recordingVoice
          ? `
        <div class="composer-status-strip">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${draftState.inkEnabled ? `<span class="badge-inline ink">💧 Vanish Ink Armed · ${escapeHtml(inkLabel)}</span>` : ''}
            ${draftState.pendingAttachments.length > 0 ? `<span class="badge-inline">📎 ${draftState.pendingAttachments.length} attachment(s) queued</span>${draftState.pendingAttachments.map((a) => `<a class="badge-inline" href="${escapeHtml(a.url)}" download="${escapeHtml(a.name)}">${a.kind === 'image' ? `<img width="40" height="40" style="object-fit:cover" src="${escapeHtml(a.url)}" alt="">` : ''}${escapeHtml(a.name.slice(0, 36))}</a>`).join('')}` : ''}
            ${draftState.recordingVoice ? `<span class="badge-inline oye">● Recording voice note… tap mic to send <button class="btn-pill" data-action="cancel-record">Cancel</button></span>` : ''}
          </div>
          ${draftState.pendingAttachments.length > 0 ? `<button style="font-size:11px;color:var(--text-muted);" data-action="clear-attachments">Clear</button>` : ''}
        </div>
      `
          : ''
      }

      <div class="composer-pill">
        <div class="composer-row">
          <textarea
            id="oye-composer-input"
            class="composer-textarea"
            rows="1"
            placeholder="${draftState.dictating ? 'Listening via speech recognition…' : `Message ${escapeHtml(space.name)}… (Enter to Send)`}"
          >${escapeHtml(draftState.text)}</textarea>

          <!-- Unified Gear 1 & 2: Park Popover + Instant Send -->
          <div style="display:flex;align-items:center;gap:6px;position:relative;">
            <button class="btn-pill subtle" data-action="toggle-park-menu" title="Gear 1: Park Quiet Drop (When Free / Schedule / Moment)">
              Park ▾
            </button>
            <button class="btn-pill primary" data-action="send-normal" title="Gear 2: Send Now">
              Send
            </button>

            ${
              draftState.parkPopoverOpen
                ? `
              <div class="popover-menu align-right" style="top:auto;bottom:calc(100% + 10px);width:300px;">
                <div style="padding:4px 8px;font-family:var(--font-mono);font-size:10px;text-transform:uppercase;color:var(--text-muted);">
                  Gear 1 · Park Quiet Drop
                </div>
                <button class="popover-item" data-action="park-when-free">
                  <div>
                    <div class="popover-item-title">Send When Free</div>
                    <div class="popover-item-sub">Wait until all other members allow delivery</div>
                  </div>
                </button>
                <div class="popover-divider"></div>
                <div style="padding:6px 8px;display:flex;flex-direction:column;gap:6px;">
                  <label class="field-label">Scheduled Time</label>
                  <input type="datetime-local" id="park-schedule-input" class="field-input" style="padding:7px 9px;font-size:12px;" />
                  <button class="btn-pill subtle" data-action="park-scheduled" style="justify-content:center;">Schedule Quiet Drop</button>
                </div>
                <div class="popover-divider"></div>
                <div style="padding:6px 8px;display:flex;flex-direction:column;gap:6px;">
                  <label class="field-label">Moment trigger</label>
                  <select class="field-select" id="park-moment-select"><option value="recipient">Another member confirms a moment</option><option value="arrival">Another member confirms arrival</option><option value="manual">Release manually</option></select>
                  <button class="btn-pill subtle" data-action="park-moment" style="justify-content:center;">Park until moment</button>
                </div>
              </div>
            `
                : ''
            }
          </div>
        </div>

        <div class="composer-tools">
          <div class="composer-tools-left">
            <!-- Attachment Upload (Contact-Sheet & Shelf Files) -->
            <input type="file" id="oye-file-input" multiple accept="video/*,audio/*,image/*,.pdf,.doc,.docx,.txt,.zip" hidden />
            <button class="btn-icon" data-action="pick-files" title="Attach photos (Contact-Sheet) or files">📎</button>

            <!-- 1-Tap Speech Dictation -->
            <button class="btn-icon ${draftState.dictating ? 'active' : ''}" data-action="toggle-dictation" title="Speech Dictation (Speech to Text)">🎙</button>

            <!-- Real Voice Note Recorder -->
            <button class="btn-icon ${draftState.recordingVoice ? 'active' : ''}" data-action="toggle-voice-rec" title="Record Voice Note">●</button>

            <!-- Option B: Vanish Ink (Inked Messages) with Larger Time Periods -->
            <div style="position:relative;">
              <button class="btn-pill ${draftState.inkEnabled ? 'primary' : 'subtle'}" style="padding:6px 11px;font-size:12px;" data-action="toggle-ink-menu" title="Option B: Send in Disappearing Vanish Ink">
                💧 ${draftState.inkEnabled ? `Inked · ${escapeHtml(inkLabel)}` : 'Inked'}
              </button>

              ${
                draftState.inkPopoverOpen
                  ? `
                <div class="popover-menu" style="left:0;transform:none;top:auto;bottom:calc(100% + 10px);width:270px;">
                  <div style="display:flex;align-items:center;justify-content:space-between;padding:4px 8px;">
                    <span class="field-label">Vanish Ink Duration</span>
                    ${draftState.inkEnabled ? `<button style="font-size:11px;color:var(--danger);" data-action="disable-ink">Turn Off</button>` : ''}
                  </div>
                  <small>Off keeps messages. A Stamp keeps timed Ink. Stamp and room triggers still expire.</small>${INK_PRESETS.filter(
                    (p) => space.kind === 'finite' || p.mode !== 'room',
                  )
                    .map(
                      (p) => `
                    <button class="popover-item ${draftState.inkEnabled && draftState.inkPreset === p.id ? 'active' : ''}" data-action="set-ink-preset" data-preset="${p.id}">
                      <span class="popover-item-title">${escapeHtml(p.label)}</span>
                    </button>
                  `,
                    )
                    .join('')}
                  <div class="popover-divider"></div>
                  <div style="padding:6px 8px;display:flex;gap:6px;align-items:center;">
                    <input type="number" id="ink-custom-hours" min="1" max="2160" value="${draftState.inkCustomHours}" class="field-input" style="padding:6px 8px;font-size:12px;width:90px;" />
                    <span style="font-size:12px;color:var(--text-muted);">hours</span>
                    <button class="btn-pill subtle" style="margin-left:auto;padding:5px 10px;font-size:11.5px;" data-action="set-ink-custom">Apply</button>
                  </div>
                </div>
              `
                  : ''
              }
            </div>
          </div>

          <!-- Gear 3: Physical 3-Second Mechanical OYE Latch -->
          <div class="composer-tools-right">
            <div class="oye-latch-track" id="oye-latch-track" title="Gear 3: Drag & hold 3.0s to snap open an OYE priority override">
              <div class="oye-latch-fill" id="oye-latch-fill"></div>
              <div class="oye-latch-handle" id="oye-latch-handle">⚡</div>
              <div class="oye-latch-label" id="oye-latch-label">PULL OYE LATCH (3s)</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  const input = container.querySelector('#oye-composer-input');
  const fileInput = container.querySelector('#oye-file-input');

  const getActiveInk = () =>
    draftState.inkEnabled ? buildInkMeta(draftState.inkPreset, draftState.inkCustomHours) : null;

  const resetDraft = () => {
    draftState.text = '';
    draftState.pendingAttachments = [];
    draftState.parkPopoverOpen = false;
    draftState.inkPopoverOpen = false;
  };

  const triggerSend = (priority = 'normal') => {
    const body = (input?.value || draftState.text || '').trim();
    if (!body && draftState.pendingAttachments.length === 0) {
      store.toast('Write a message or attach media first.');
      return;
    }
    const attachments = [...draftState.pendingAttachments];
    const inked = getActiveInk();
    resetDraft();
    store.sendMessage({
      spaceId: space.id,
      text: body,
      attachments,
      priority,
      inked,
    });
  };

  if (input) {
    input.oninput = () => {
      draftState.text = input.value;
      input.style.height = 'auto';
      input.style.height = Math.min(120, input.scrollHeight) + 'px';
    };
    input.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        triggerSend('normal');
      }
    };
  }

  if (fileInput) {
    fileInput.onchange = async () => {
      const files = [...(fileInput.files || [])];
      if (files.length === 0) return;
      const maxMb = store.siteSettings?.max_upload_mb || 25;
      for (const file of files) {
        try {
          const uploaded = await storageAdapter.uploadAttachment(file, 'oye-media', maxMb);
          draftState.pendingAttachments.push(uploaded);
        } catch (err) {
          store.toast(err.message || 'Attachment upload failed');
        }
      }
      renderComposer(container, space);
    };
  }

  // Wire Gear 3: Mechanical 3.0-Second Spring-Loaded OYE Latch
  const track = container.querySelector('#oye-latch-track');
  const handle = container.querySelector('#oye-latch-handle');
  const fill = container.querySelector('#oye-latch-fill');
  const label = container.querySelector('#oye-latch-label');

  if (track && handle) {
    let dragging = false;
    let holdTimer = null;
    let holdStart = 0;
    let lastRatchetStep = -1;
    const maxSlide = track.clientWidth - handle.clientWidth - 6;

    const resetLatch = () => {
      dragging = false;
      clearInterval(holdTimer);
      holdTimer = null;
      lastRatchetStep = -1;
      track.classList.remove('holding');
      handle.style.left = '3px';
      fill.style.width = '0%';
      label.textContent = 'PULL OYE LATCH (3s)';
    };

    const startHoldCountdown = () => {
      if (holdTimer) return;
      holdStart = Date.now();
      track.classList.add('holding');
      holdTimer = setInterval(() => {
        if (!track.isConnected || document.hidden) return resetLatch();
        const elapsed = Date.now() - holdStart;
        const pct = Math.min(1, elapsed / 3000);
        const step = Math.floor(pct * 10);
        if (step !== lastRatchetStep) {
          lastRatchetStep = step;
          audioEngine.playLatchRatchet(pct);
          nativeBridge.impact('Light');
        }
        const rem = Math.max(0, (3000 - elapsed) / 1000).toFixed(1);
        label.textContent = `HOLD ${rem}s…`;
        if (pct >= 1) {
          resetLatch();
          const body = (input?.value || draftState.text || '').trim();
          if (!body && draftState.pendingAttachments.length === 0) {
            store.sendMessage({
              spaceId: space.id,
              text: 'OYE — Need your attention urgently.',
              priority: 'oye',
            });
          } else {
            triggerSend('oye');
          }
        }
      }, 60);
    };

    const onMove = (clientX) => {
      if (!dragging) return;
      const rect = track.getBoundingClientRect();
      const raw = clientX - rect.left - handle.clientWidth / 2;
      const clamped = Math.max(0, Math.min(maxSlide, raw));
      handle.style.left = `${3 + clamped}px`;
      const ratio = maxSlide > 0 ? clamped / maxSlide : 0;
      fill.style.width = `${Math.round(ratio * 100)}%`;
      if (ratio >= 0.88) {
        startHoldCountdown();
      } else if (holdTimer) {
        clearInterval(holdTimer);
        holdTimer = null;
        track.classList.remove('holding');
        label.textContent = 'PULL FURTHER…';
      }
    };

    handle.onpointerdown = (e) => {
      if (!navigator.onLine) return store.toast('Reconnect before sending an urgent alert');
      e.preventDefault();
      dragging = true;
      handle.setPointerCapture(e.pointerId);
    };
    handle.onpointermove = (e) => onMove(e.clientX);
    handle.tabIndex = 0;
    handle.setAttribute('role', 'button');
    handle.setAttribute('aria-label', 'Hold Space for three seconds for an urgent OYE alert');
    handle.onkeydown = (e) => {
      if (e.code !== 'Space' || e.repeat) return;
      e.preventDefault();
      if (!navigator.onLine) return store.toast('Reconnect before sending an urgent alert');
      handle.armed = setTimeout(() => {
        handle.armed = null;
        if (!handle.isConnected || document.hidden || document.activeElement !== handle) return;
        if (confirm('Send an urgent OYE alert to ' + space.name + '?')) {
          if (input?.value.trim() || draftState.pendingAttachments.length) triggerSend('oye');
          else
            store.sendMessage({
              spaceId: space.id,
              text: 'OYE — Need your attention urgently.',
              priority: 'oye',
            });
        }
      }, 3000);
    };
    handle.onkeyup = handle.onblur = () => clearTimeout(handle.armed);
    handle.onpointerup = () => resetLatch();
    handle.onlostpointercapture = handle.onpointercancel = () => resetLatch();
  }

  // Click actions inside Composer
  container.onclick = async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'cancel-record') {
      stopRecordings();
      store.emit();
      return;
    }
    if (action === 'send-normal') {
      triggerSend('normal');
    } else if (action === 'pick-files') {
      fileInput?.click();
    } else if (action === 'clear-attachments') {
      discardDraft(draftState.pendingAttachments).catch(() => {});
      draftState.pendingAttachments = [];
      renderComposer(container, space);
    } else if (action === 'toggle-park-menu') {
      draftState.parkPopoverOpen = !draftState.parkPopoverOpen;
      draftState.inkPopoverOpen = false;
      renderComposer(container, space);
    } else if (action === 'park-when-free') {
      const body = (input?.value || draftState.text || '').trim();
      if (!body) return store.toast('Write your thought before parking it.');
      const attachments = [...draftState.pendingAttachments];
      const inked = getActiveInk();
      if (
        await store.parkMessage({
          spaceId: space.id,
          text: body,
          triggerType: 'when_free',
          attachments,
          inked,
        })
      ) {
        resetDraft();
        store.emit();
      }
    } else if (action === 'park-scheduled') {
      const body = (input?.value || draftState.text || '').trim();
      const dtVal = container.querySelector('#park-schedule-input')?.value;
      if (!body) return store.toast('Write your message first.');
      if (!dtVal) return store.toast('Choose a date and time to schedule.');
      const ts = new Date(dtVal).getTime();
      if (ts <= Date.now()) return store.toast('Pick a future date and time.');
      const attachments = [...draftState.pendingAttachments];
      const inked = getActiveInk();
      if (
        await store.parkMessage({
          spaceId: space.id,
          text: body,
          triggerType: 'scheduled',
          scheduledAt: ts,
          attachments,
          inked,
        })
      ) {
        resetDraft();
        store.emit();
      }
    } else if (action === 'park-moment') {
      const body = (input?.value || draftState.text || '').trim();
      const momentLabel = container.querySelector('#park-moment-select')?.value || 'Manual release';
      if (!body) return store.toast('Write your message first.');
      const attachments = [...draftState.pendingAttachments];
      const inked = getActiveInk();
      if (
        await store.parkMessage({
          spaceId: space.id,
          text: body,
          triggerType: 'moment',
          momentLabel,
          attachments,
          inked,
        })
      ) {
        resetDraft();
        store.emit();
      }
    } else if (action === 'toggle-ink-menu') {
      draftState.inkPopoverOpen = !draftState.inkPopoverOpen;
      draftState.parkPopoverOpen = false;
      renderComposer(container, space);
    } else if (action === 'set-ink-preset') {
      draftState.inkEnabled = true;
      draftState.inkPreset = btn.dataset.preset;
      draftState.inkPopoverOpen = false;
      audioEngine.playTick(760);
      renderComposer(container, space);
    } else if (action === 'set-ink-custom') {
      const val = Number(container.querySelector('#ink-custom-hours')?.value || 48);
      draftState.inkEnabled = true;
      draftState.inkPreset = 'custom';
      draftState.inkCustomHours = Math.max(1, val);
      draftState.inkPopoverOpen = false;
      audioEngine.playTick(760);
      renderComposer(container, space);
    } else if (action === 'disable-ink') {
      draftState.inkEnabled = false;
      draftState.inkPopoverOpen = false;
      renderComposer(container, space);
    } else if (action === 'toggle-dictation') {
      if (draftState.dictating) {
        speechService.stopDictation();
        draftState.dictating = false;
        renderComposer(container, space);
        return;
      }
      draftState.dictating = true;
      renderComposer(container, space);
      speechService.startDictation({
        onInterim: (txt) => {
          draftState.text = txt;
          const el = container.querySelector('#oye-composer-input');
          if (el) el.value = txt;
        },
        onResult: (finalTxt) => {
          draftState.text = finalTxt;
        },
        onError: (err) => {
          draftState.dictating = false;
          store.toast(err);
        },
        onEnd: () => {
          draftState.dictating = false;
          renderComposer(container, space);
        },
      });
    } else if (action === 'toggle-voice-rec') {
      if (draftState.recordingVoice && draftState.mediaRecorder) {
        draftState.mediaRecorder.stop();
        return;
      }
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        store.toast('Microphone recording unavailable in this browser.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!drafts.has(key) || store.getActiveSpace()?.id !== space.id || store.ui.activeView !== 'chat') {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        let mr;
        try {
          mr = new MediaRecorder(stream);
        } catch (err) {
          stream.getTracks().forEach((t) => t.stop());
          throw err;
        }
        draftState.mediaRecorder = mr;
        draftState.audioChunks = [];
        draftState.recordingVoice = true;
        draftState.recordStartedAt = Date.now();
        mr.ondataavailable = (ev) => {
          if (ev.data.size > 0) draftState.audioChunks.push(ev.data);
        };
        mr.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop());
          const dur = Math.max(1, Math.round((Date.now() - draftState.recordStartedAt) / 1000));
          const blob = new Blob(draftState.audioChunks, { type: mr.mimeType });
          const file = new File(
            [blob],
            `voice-${Date.now()}.${mr.mimeType.includes('mp4') ? 'mp4' : 'webm'}`,
            { type: mr.mimeType },
          );
          draftState.recordingVoice = false;
          draftState.mediaRecorder = null;
          store.emit();
          try {
            const saved = await storageAdapter.uploadAttachment(
              file,
              'oye-voice',
              store.siteSettings?.max_upload_mb || 25,
            );
            draftState.recordingVoice = false;
            draftState.mediaRecorder = null;
            if (!drafts.has(key)) return;
            store.sendMessage({
              spaceId: space.id,
              type: 'voice',
              voiceDurationSec: dur,
              voiceItem: saved,
              voiceUrl: saved.url,
              voiceStoragePath: saved.storagePath || '',
              transcript: '',
              inked: getActiveInk(),
            });
          } catch {
            store.toast('Voice upload failed');
          }
        };
        mr.start();
        renderComposer(container, space);
      } catch {
        store.toast('Microphone permission denied.');
      }
    }
  };
}
