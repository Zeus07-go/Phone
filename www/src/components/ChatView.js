import { pauseUpload } from '../services/vault.js';
import { receipt } from './Receipt.js';
import { topics, fact, resources, completion } from '../services/insights.js';
import { groupCall } from '../services/group.js';
import { transcribe } from './Security.js';
import { dial } from '../services/calls.js';
import { jump, tools, messageAction } from './Tools.js';
import { getCloudConfig } from '../config/env.js';
import { store, escapeHtml, formatTime, isSpaceDormant } from '../state/store.js';
import { speechService } from '../services/speechService.js';
import { formatInkCountdown } from '../services/inkSweeper.js';
import { renderComposer } from './Composer.js';

let activeAudioEl = null;
let activeAudioMsgId = null;
window.addEventListener('oye-logout', () => {
  activeAudioEl?.pause();
  activeAudioEl = activeAudioMsgId = null;
});

function linkifyText(raw) {
  const escaped = escapeHtml(raw || '');
  return escaped.replace(
    /(https?:\/\/[^\s<]+)/g,
    '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>',
  );
}

function renderMessageRow(msg, space) {
  const { state, ui } = store;
  const isOut = msg.senderId === state.user.id;
  const isSpeaking = ui.speakingMsgId === msg.id;
  const isDissolving = ui.dissolvingIds.has(msg.id);
  const isSelected = ui.selectedMsgIds.has(msg.id);
  const threadOpen = ui.openThreadMsgIds.has(msg.id);
  const threadCount = (msg.threads || []).length;

  const bubbleClasses = [
    'bubble',
    msg.stamped ? 'stamped' : '',
    msg.priority === 'oye' && Date.now() - msg.createdAt < 300000 ? 'oye-priority' : '',
    isSpeaking ? 'tts-speaking' : '',
    msg.inked ? 'ink-vanish' : '',
    isDissolving ? 'ink-dissolving' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const photos = (msg.attachments || []).filter((a) => a.kind === 'image');
  const files = (msg.attachments || []).filter((a) => a.kind !== 'image');

  const bars = [10, 18, 14, 22, 12, 20, 16, 24, 15, 19, 11, 21, 14, 17, 9, 16];

  return `
    <div class="msg-row ${isOut ? 'out' : 'in'}" data-msg-id="${escapeHtml(msg.id)}">
      ${
        ui.foldSelectMode && !msg.ribbonId && !msg.inked && !msg.stamped && !msg.pending
          ? `
        <input type="checkbox" class="msg-select-check" data-action="toggle-select-msg" data-id="${escapeHtml(msg.id)}" ${isSelected ? 'checked' : ''} />
      `
          : ''
      }

      <div class="bubble-stack">
        ${!isOut && space.kind !== 'direct' ? `<span class="msg-sender-label">${escapeHtml(msg.senderName)}</span>` : ''}

        <div class="${bubbleClasses}">
          ${msg.priority === 'oye' && Date.now() - msg.createdAt < 300000 ? `<div style="margin-bottom:6px;"><span class="badge-inline oye">⚡ OYE PRIORITY</span>${!isOut && !msg.locked ? `<div class="tool-row"><button data-action="quick-latch" data-id="${escapeHtml(msg.id)}">I’m here</button><button data-action="quick-later" data-id="${escapeHtml(msg.id)}">Call you soon</button><button data-action="audio-call">Call</button></div>` : ''}</div>` : ''}

          ${
            msg.type === 'voice'
              ? `
            <div class="voice-player ${activeAudioMsgId === msg.id ? 'playing' : ''}">
              <button class="voice-play-btn" data-action="play-voice" data-id="${escapeHtml(msg.id)}" title="Play voice note">
                ${activeAudioMsgId === msg.id ? '■' : '▶'}
              </button>
              <div class="voice-bars">
                ${bars.map((h) => `<span style="height:${h}px;"></span>`).join('')}
              </div>
              <span class="font-mono" style="font-size:11px;color:var(--text-muted);">0:${String(msg.voiceDurationSec || 12).padStart(2, '0')}</span>
            </div>
            ${
              msg.transcriptOpen
                ? `
              <div class="voice-transcript">
                <span class="badge-inline" style="margin-bottom:5px;">STT</span><br/>
                ${escapeHtml(msg.transcript || 'No transcript available.')}
              </div>
            `
                : ''
            }
          `
              : ''
          }

          ${msg.text ? `<div class="bubble-text">${linkifyText(msg.text)}</div>` : ''}

          ${
            photos.length > 0
              ? `
            <div class="contact-sheet">
              ${photos
                .map(
                  (p) => `
                <button class="contact-thumb" data-action="open-lightbox" data-url="${escapeHtml(p.url)}" data-name="${escapeHtml(p.name)}">
                  <img src="${escapeHtml(p.url)}" alt="${escapeHtml(p.name)}" loading="lazy" />
                </button>
              `,
                )
                .join('')}
            </div>
            <div class="contact-sheet-caption">${photos.length} photo${photos.length > 1 ? 's' : ''} stacked · mirrored to Shelf</div>
          `
              : ''
          }

          ${
            files.length > 0
              ? `
            <div style="display:flex;flex-direction:column;gap:6px;margin-top:8px;">
              ${files
                .map((f) =>
                  f.kind === 'video'
                    ? `<video controls playsinline preload="metadata" style="max-width:100%" src="${escapeHtml(f.url)}"></video>`
                    : f.kind === 'audio'
                      ? `<audio controls src="${escapeHtml(f.url)}"></audio>`
                      : `
                <a class="badge-inline" href="${escapeHtml(f.url)}" download="${escapeHtml(f.name)}" style="padding:6px 10px;">
                  📎 ${escapeHtml(f.name)}
                </a>
              `,
                )
                .join('')}
            </div>
          `
              : ''
          }

          <div class="bubble-meta">
            ${msg.inked ? `<span class="badge-inline ink">${escapeHtml(formatInkCountdown(msg.inked))}</span>` : ''}
            <span>${msg.legacy ? 'Legacy · ' : ''}${escapeHtml(msg.reaction || '')} ${msg.edited ? 'Edited · ' : ''}${formatTime(msg.createdAt)}</span>
            ${!msg.pending || msg.failed ? `<button aria-label="Message options" data-action="message-actions" data-id="${escapeHtml(msg.id)}">•••</button>` : ''}
            ${msg.progress ? `<button data-action="pause-upload" data-id="${escapeHtml(msg.id)}">${escapeHtml(msg.progress)} · Stop</button>` : ''}<button class="tick-btn ${msg.stamped ? 'stamped' : ''}" ${isOut || msg.locked || msg.acknowledgedBy?.includes(state.user.id) ? 'disabled' : ''} data-action="stamp-msg"  data-id="${escapeHtml(msg.id)}" title="${msg.pending ? 'Waiting for server' : msg.stamped ? 'Acknowledged by ' + (msg.acknowledgedBy?.length || 'a recipient') : isOut ? 'Delivered to conversation' : 'Tap to acknowledge'}" >
              ${msg.failed ? 'Failed' : msg.pending ? 'Queued' : msg.stamped ? '✓✓' : '✓'}
            </button>
          </div>
        </div>

        ${
          !msg.pending && !msg.inked
            ? `
          <button class="thread-trigger" data-action="toggle-thread" data-id="${escapeHtml(msg.id)}">
            ${threadCount > 0 ? `↳ ${threadCount} thread repl${threadCount === 1 ? 'y' : 'ies'} · ${threadOpen ? 'Hide' : 'Open'}` : '↳ Reply'}
          </button>
          ${
            threadOpen
              ? `
            <div class="inline-thread-box">
              ${(msg.threads || [])
                .map(
                  (t) => `
                <div class="thread-reply">
                  <strong>${escapeHtml(t.senderName)}</strong>
                  <span class="font-mono" style="font-size:10px;color:var(--text-muted);margin-left:6px;">${formatTime(t.createdAt)}</span>
                  <div>${escapeHtml(t.text)}</div>
                </div>
              `,
                )
                .join('')}
              <form class="thread-input-row" data-thread-form="${escapeHtml(msg.id)}">
                <input type="text" placeholder="Reply inside fold-thread…" required />
                <button type="submit" class="btn-pill primary" style="padding:5px 11px;font-size:11.5px;">Reply</button>
              </form>
            </div>
          `
              : ''
          }
        `
            : ''
        }
      </div>

      <!-- 2-Slot Inline Bubble Micro-Capsule: [ TTS/STT | Forward ] -->
      <div class="bubble-capsule ${isSpeaking || msg.transcriptOpen ? 'active' : ''}" role="group" aria-label="Message quick actions">
        ${
          msg.type === 'voice'
            ? `
          <button class="capsule-slot" data-action="toggle-stt" data-id="${escapeHtml(msg.id)}" title="One-tap STT Transcript">≡</button>
        `
            : `
          <button class="capsule-slot" data-action="speak-tts" data-id="${escapeHtml(msg.id)}" title="${isSpeaking ? 'Stop Reading' : 'One-tap TTS'}">${isSpeaking ? '■' : '🔊'}</button>
        `
        }
        <span class="capsule-divider"></span>
        <button class="capsule-slot" data-action="forward-msg" data-id="${escapeHtml(msg.id)}" title="Forward (Send Now or Park as Quiet Drop)">↗</button>
      </div>
    </div>
  `;
}

function renderBlurRibbon(ribbon, foldedMsgs, space, topic) {
  const follow = topic?.items || [];
  const resolved = new Map(
    follow
      .filter(
        (m) =>
          ['Completed', 'Resolved', 'Confirmed change', 'Rejected'].includes(fact(m).kind) &&
          fact(m).ai?.related,
      )
      .map((m) => [fact(m).ai.related, m]),
  );
  const latest = follow.filter((m) => ['Decision', 'Confirmed change'].includes(fact(m).kind)).at(-1);
  const stampedInside = foldedMsgs.filter((m) => m.stamped);
  const summary = ribbon.summary || { overview: '', points: [], provider: 'on-device' };

  return `
    <div class="blur-ribbon-block" data-ribbon-id="${escapeHtml(ribbon.id)}">
      <button class="blur-ribbon-trigger" data-action="toggle-ribbon" data-id="${escapeHtml(ribbon.id)}">
        <div class="blur-silhouette" aria-hidden="true">
          <div class="blur-bar" style="width:62%;"></div>
          <div class="blur-bar" style="width:46%;align-self:flex-end;"></div>
          <div class="blur-bar" style="width:74%;"></div>
        </div>
        <div class="blur-ribbon-label">
          <span>░</span>
          <span>${escapeHtml(ribbon.title)} · ${foldedMsgs.length} messages folded</span>
        </div>
        <span class="blur-ribbon-action">${ribbon.expanded ? 'Re-fold' : 'Tap to expand'}</span>
      </button>

      <!-- Adaptive Persistent Summary (NOT capped to 2 lines) -->
      <div class="blur-summary-card">
        <div class="blur-summary-head">
          <span>Persistent Summary · ${escapeHtml(summary.provider || 'on-device')}</span>
          <div style="display:flex;gap:8px;">
            <button style="font-size:11px;color:var(--text-secondary);" data-action="edit-ribbon" data-id="${escapeHtml(ribbon.id)}">Edit</button>
            <button style="font-size:11px;color:var(--text-muted);" data-action="unpack-ribbon" data-id="${escapeHtml(ribbon.id)}">Unpack</button>
          </div>
        </div>
        <details><summary>Originals and sources</summary>${foldedMsgs.map((m) => `<button style="display:block;text-align:left" data-action="source" data-id="${escapeHtml(m.id)}">${escapeHtml(m.senderName)} · ${escapeHtml(m.text.slice(0, 110) || 'Media')}</button>`).join('')}</details>
        ${
          follow.length
            ? `<details class="living"><summary>Living summary · ${follow.length} sources</summary>${follow
                .slice()
                .reverse()
                .map(
                  (m) =>
                    `<button class="insight-row" data-action="source" data-id="${escapeHtml(m.id)}"><b>${escapeHtml([resolved.has(m.id) ? 'Updated · ' + fact(resolved.get(m.id)).kind : fact(m).kind, fact(m).ai?.topic, fact(m).ai?.owner, fact(m).ai?.deadline, m.senderName].filter(Boolean).join(' · '))}</b> ${escapeHtml(fact(m).text || m.attachments?.[0]?.name)}</button>`,
                )
                .join('')}</details>`
            : ''
        }
 ${latest ? `<button class="insight-row" data-action="source" data-id="${escapeHtml(latest.id)}"><b>Latest explicit decision</b> ${escapeHtml(fact(latest).text)}</button>` : ''}
        ${summary.overview ? `<div class="blur-summary-body">${escapeHtml(summary.overview)}</div>` : ''}
        ${
          Array.isArray(summary.points) && summary.points.length > 0
            ? `
          <ul class="blur-summary-points">
            ${summary.points
              .map(
                (pt, i) =>
                  `<li>${escapeHtml(pt)} ${foldedMsgs
                    .filter((m) => Array.isArray(summary.sources?.[i]) && summary.sources[i].includes(m.id))
                    .slice(0, 5)
                    .map(
                      (m) =>
                        `<button data-action="source" data-id="${escapeHtml(m.id)}">${escapeHtml(m.senderName)} · ${formatTime(m.createdAt)}</button>`,
                    )
                    .join(' ')}</li>`,
              )
              .join('')}
          </ul>
        `
            : ''
        }

        ${
          stampedInside.length > 0
            ? `
          <div class="blur-stamped-exceptions">
            <div style="font-family:var(--font-mono);font-size:10px;text-transform:uppercase;color:var(--accent);">
              ✓✓ Stamped & Anchored Outside Fold (${stampedInside.length})
            </div>
            ${stampedInside
              .map(
                (sm) => `
              <div class="stamped-pin-row">
                <div><strong>${escapeHtml(sm.senderName)}:</strong> ${linkifyText(sm.text || sm.transcript || '(Media)')}</div>
                <span class="font-mono" style="font-size:10px;color:var(--accent);flex-shrink:0;">✓✓</span>
              </div>
            `,
              )
              .join('')}
          </div>
        `
            : ''
        }
      </div>

      ${
        ribbon.expanded
          ? `
        <div class="blur-expanded-body">
          <div class="blur-refold-bar">
            <span>Showing all ${foldedMsgs.length} folded messages</span>
            <button class="btn-pill primary" style="padding:4px 11px;font-size:11.5px;" data-action="toggle-ribbon" data-id="${escapeHtml(ribbon.id)}">Re-fold ${foldedMsgs.length} messages</button>
          </div>
          
        </div>
      `
          : ''
      }
    </div>
  `;
}

function renderShelf(space, messages) {
  const term = store.ui.shelfSearch?.[space.id] || '',
    category = store.ui.shelfFilter || 'all';
  const rows = resources(messages, term, category);
  return `<div class="shelf-view"><form id="shelf-search" class="tool-row"><input type="search" aria-label="Search shelf" class="field-input" name="q" placeholder="Search resources and people" value="${escapeHtml(term)}"><button>Search</button></form>
 <div class="tool-row">${['all', 'photos', 'videos', 'files', 'links', 'dates', 'events', 'stamped', 'important'].map((k) => `<button aria-pressed="${k === category}" class="btn-pill ${k === category ? 'primary' : ''}" data-action="shelf-filter" data-filter="${k}">${k}</button>`).join('')}</div>
 <div class="shelf-grid">${
   rows
     .map(({ type, title, m, a, duplicates }) => {
       const url = a?.url?.startsWith('blob:') || a?.url?.startsWith('https://') ? escapeHtml(a.url) : '';
       return `<article class="shelf-card" style="min-width:0;overflow-wrap:anywhere"><b class="shelf-card-kind">${type} ${duplicates ? '· repeated ' + duplicates + '×' : ''}</b>
 ${url && type === 'photos' ? `<img loading="lazy" style="width:100%;max-height:220px;object-fit:cover" src="${url}" alt="${escapeHtml(title)}">` : url && type === 'videos' ? `<video controls preload="metadata" style="width:100%" src="${url}"></video>` : ''}
 <p>${type === 'links' ? `<a href="${escapeHtml(title)}" target="_blank" rel="noopener noreferrer">${escapeHtml(title)}</a>` : url ? `<a href="${url}" download="${escapeHtml(title)}">${escapeHtml(title)}</a>` : escapeHtml(title)}</p>
 <button class="btn-pill" data-action="source" data-id="${escapeHtml(m.id)}">${escapeHtml(m.senderName)} · Open source</button></article>`;
     })
     .join('') || 'No matching resources.'
 }</div></div>`;
}
export function renderChatView(container) {
  const { state, ui } = store;
  const space = store.getActiveSpace();

  if (!space) {
    container.innerHTML = `
      <div style="flex:1;display:grid;place-items:center;padding:32px;text-align:center;color:var(--text-muted);">
        <div>
          <h2 style="color:var(--text-primary);margin-bottom:8px;">Quiet Lounge</h2>
          <p>Select a conversation or start a new Direct chat, Permanent Circle, or Finite Room.</p>
          <button class="btn-pill primary" data-action="new-space">+ New Conversation</button>
        </div>
      </div>
    `;
    container.onclick = (e) => {
      if (e.target.closest('[data-action="new-space"]')) store.openModal('new-space');
    };
    return;
  }

  const prior = container.querySelector('#chat-stream-scroll');
  const previous =
    container.dataset.space === space.id &&
    prior &&
    prior.scrollHeight - prior.scrollTop - prior.clientHeight > 85
      ? prior.scrollTop
      : null;
  const focused = container.querySelector('#oye-composer-input');
  const selection =
    focused && document.activeElement === focused ? [focused.selectionStart, focused.selectionEnd] : null;
  container.dataset.space = space.id;
  const msgs = state.messages[space.id] || [];
  const dormant = isSpaceDormant(space);
  const inviteUrl = space.inviteCode
    ? `${getCloudConfig().appDomain || window.location.origin + window.location.pathname}?room=${space.inviteCode}`
    : '';

  // Build ordered timeline items (messages + grouped Blur Ribbons rendered at first folded message position)
  const daysLeft = space.expiresAt
    ? Math.max(0, Math.ceil((space.expiresAt - Date.now()) / (24 * 3600 * 1000)))
    : 0;
  const folded = new Map();
  for (const m of msgs)
    if (m.ribbonId) {
      if (!folded.has(m.ribbonId)) folded.set(m.ribbonId, []);
      folded.get(m.ribbonId).push(m);
    }
  const tracked = topics(msgs, state.ribbons, space.topicPins);
  const done = completion(space, msgs);
  const timelineHtml = [];
  const limit = ui.historyWindow?.sid === space.id ? ui.historyWindow.count : 100;
  if (msgs.length > limit)
    timelineHtml.push(
      `<button data-action="earlier" class="btn-pill">Load earlier messages · ${msgs.length - limit} remaining</button>`,
    );

  if (space.kind === 'finite' && !space.dissolved && (done || daysLeft === 1))
    timelineHtml.push(
      `<div class="shelf-card">${daysLeft === 1 ? 'Room closes ' + escapeHtml(new Date(space.expiresAt).toLocaleString()) : ''} ${done ? `<button class="insight-row" data-action="source" data-id="${escapeHtml(done.id)}">Possible goal completion · ${escapeHtml(done.text.slice(0, 120))}</button><button class="btn-pill" data-action="dissolve-room">Review completion</button>` : ''}</div>`,
    );

  const renderedRibbons = new Set();
  for (const m of msgs.slice(-limit)) {
    if (m.ribbonId && state.ribbons[m.ribbonId]) {
      if (!renderedRibbons.has(m.ribbonId)) {
        renderedRibbons.add(m.ribbonId);
        const r = state.ribbons[m.ribbonId];
        const rMsgs = folded.get(m.ribbonId);
        timelineHtml.push(renderBlurRibbon(r, rMsgs, space, tracked.get(r.id)));
      }
      if (state.ribbons[m.ribbonId].expanded || m.stamped) timelineHtml.push(renderMessageRow(m, space));
    } else {
      timelineHtml.push(renderMessageRow(m, space));
    }
  }

  container.innerHTML = `
    <div class="chat-header">
      <div class="chat-header-left">
        <button class="btn-icon show-mobile" data-action="mobile-back" title="Back to Inbox">←</button>
        <span class="avatar color-live" style="background:${escapeHtml(space.avatarColor)};">${escapeHtml(space.initials)}</span>
        <div class="chat-title-wrap">
          <div class="chat-title">
            <span>${escapeHtml(space.name)}</span>
            ${space.kind === 'finite' ? `<span class="finite-tag">${space.dissolved ? 'Dissolved · Receipt' : `Finite · ${daysLeft}d left`}</span>` : ''}
            ${dormant ? `<span class="badge-inline">Vaulted · 14d+</span>` : ''}
          </div>
          <div class="chat-subtitle chat-header-meta">
            ${
              space.kind === 'direct'
                ? `<span>${escapeHtml(space.handle || 'Direct')} · No online/typing surveillance</span>`
                : `<span>${(space.members || []).length} members${space.goal ? ' · ' + escapeHtml(space.goal) : ''}</span>`
            }
          </div>
        </div>
      </div>

      <div class="chat-header-actions">
        ${!space.dissolved ? `<button class="btn-pill" data-action="audio-call">Audio</button><button class="btn-pill" data-action="video-call">Video</button>` : ''}
        <button class="btn-pill" data-action="tools">Search & info</button>
        ${
          space.kind !== 'direct' || ui.spaceTab === 'shelf'
            ? `
          <div class="segmented"  role="tablist">
            <button class="${ui.spaceTab === 'stream' ? 'active' : ''}" data-action="space-tab" data-tab="stream">Stream</button>
            <button class="${ui.spaceTab === 'shelf' ? 'active' : ''}" data-action="space-tab" data-tab="shelf">Shelf</button>
          </div>
        `
            : ''
        }

        ${
          ui.spaceTab === 'stream' && !(space.kind === 'finite' && space.dissolved)
            ? `
          <button class="btn-pill ${ui.foldSelectMode ? 'primary' : 'subtle'}" data-action="toggle-fold-select" title="Select messages to fold into a Blur Ribbon">
            ${ui.foldSelectMode ? 'Cancel Fold' : 'Fold Ribbon'}
          </button>
        `
            : ''
        }

        ${
          space.kind === 'finite' && !space.dissolved
            ? `
          <button class="btn-pill subtle" data-action="copy-invite" title="Copy lightweight join link">Invite Link</button>
          <button ${space.owner ? '' : 'hidden'} class="btn-pill subtle" data-action="dissolve-room" title="Finish room & generate Receipt Card">Dissolve → Receipt</button>
        `
            : ''
        }

        ${
          space.kind === 'finite' && space.dissolved
            ? `
          <button class="btn-pill primary" data-action="view-receipt">View Receipt Card</button>
        `
            : ''
        }
      </div>
    </div>

    ${
      ui.foldSelectMode
        ? `
      <div class="fold-select-bar">
        <span>Select messages below to fold into a frosted <strong>Blur Ribbon</strong> (${ui.selectedMsgIds.size} selected). Stamped ✓✓ messages stay unblurred.</span>
        <div style="display:flex;gap:8px;">
          <button class="btn-pill subtle" data-action="select-all-unfolded">Select Unfolded</button>
          <button class="btn-pill primary" data-action="confirm-fold">Compress Selected</button>
        </div>
      </div>
    `
        : ''
    }

    ${
      ui.spaceTab === 'shelf'
        ? renderShelf(space, msgs)
        : `
      <div class="chat-stream" id="chat-stream-scroll">
        ${
          timelineHtml.length === 0
            ? `
          <div style="margin:auto;text-align:center;color:var(--text-muted);max-width:340px;">
            <div style="font-family:var(--font-display);font-size:15px;color:var(--text-primary);margin-bottom:6px;">Clean slate in ${escapeHtml(space.name)}</div>
            <div style="font-size:13px;">Write below, arm Vanish Ink for self-clearing secrets, or Park a Quiet Drop for later.</div>
          </div>
        `
            : timelineHtml.join('')
        }
      </div>
      <div id="composer-root"></div>
    `
    }
  `;

  const search = container.querySelector('#shelf-search');
  if (search)
    search.onsubmit = (e) => {
      e.preventDefault();
      ui.shelfSearch = { [space.id]: search.elements.q.value.trim() };
      store.emit();
    };
  if (ui.spaceTab === 'stream') {
    const composerRoot = container.querySelector('#composer-root');
    if (composerRoot) renderComposer(composerRoot, space);

    const scrollBox = container.querySelector('#chat-stream-scroll');
    if (scrollBox) scrollBox.scrollTop = previous ?? scrollBox.scrollHeight;
    const input = container.querySelector('#oye-composer-input');
    if (selection && input) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(...selection);
    }
  }

  // Bind thread reply forms
  container.querySelectorAll('[data-thread-form]').forEach((form) => {
    form.onsubmit = (e) => {
      e.preventDefault();
      const input = form.querySelector('input');
      store.addThreadReply(space.id, form.dataset.threadForm, input.value);
    };
  });

  // Event delegation for ChatView actions
  container.onclick = async (e) => {
    const target = e.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;
    const id = target.dataset.id;

    if (action === 'quick-latch' || action === 'quick-later') {
      const text = action === 'quick-latch' ? 'I’m here' : 'I’ll call you soon';
      if (confirm('Send “' + text + '” to ' + space.name + '?'))
        await store.sendMessage({ spaceId: space.id, text });
      return;
    }
    if (action === 'audio-call' || action === 'video-call')
      return (space.kind === 'direct' ? dial : groupCall)(space, action === 'video-call');
    if (action === 'earlier') {
      const anchor = container.querySelector('[data-msg-id]')?.dataset.msgId;
      ui.historyWindow = { sid: space.id, count: limit + 100 };
      store.emit();
      if (anchor)
        container
          .querySelector('[data-msg-id="' + CSS.escape(anchor) + '"]')
          ?.scrollIntoView({ block: 'center' });
      return;
    }
    if (action === 'pause-upload') {
      const m = msgs.find((m) => m.id === id);
      if (m?.progress) {
        pauseUpload(m.id);
        store.toast('Upload stopped. Retry or discard from message options.');
      }
      return;
    }
    if (action === 'tools') return tools(space, msgs);
    if (action === 'source') return jump(msgs.find((m) => m.id === id));

    if (action === 'message-actions') return messageAction(msgs.find((m) => m.id === id));
    if (action === 'mobile-back') {
      store.ui.mobileView = 'inbox';
      store.emit(false);
    } else if (action === 'space-tab') {
      store.ui.spaceTab = target.dataset.tab;
      store.emit(false);
    } else if (action === 'shelf-filter') {
      store.ui.shelfFilter = target.dataset.filter;
      store.emit(false);
    } else if (action === 'toggle-fold-select') {
      store.ui.foldSelectMode = !store.ui.foldSelectMode;
      store.ui.selectedMsgIds.clear();
      store.emit(false);
    } else if (action === 'toggle-select-msg') {
      if (store.ui.selectedMsgIds.has(id)) store.ui.selectedMsgIds.delete(id);
      else store.ui.selectedMsgIds.add(id);
      store.emit(false);
    } else if (action === 'select-all-unfolded') {
      for (const m of msgs) {
        if (!m.ribbonId && !m.stamped && !m.pending && !m.inked) store.ui.selectedMsgIds.add(m.id);
      }
      store.emit(false);
    } else if (action === 'confirm-fold') {
      const ids = [...store.ui.selectedMsgIds];
      if (ids.length < 2) {
        store.toast('Select at least 2 messages to fold.');
        return;
      }
      await store.compressMessagesIntoRibbon(space.id, ids);
    } else if (action === 'stamp-msg') {
      store.toggleStamp(space.id, id);
    } else if (action === 'speak-tts') {
      const msg = msgs.find((m) => m.id === id);
      if (!msg) return;
      if (store.ui.speakingMsgId === msg.id) {
        speechService.stopSpeaking();
      } else {
        speechService.speak(msg.text || 'Attachment', {
          id: msg.id,
          prefixName: msg.senderName,
          smartFilter: store.state.activeMode === 'driving' && store.state.drivingRules.smartFilter,
        });
      }
    } else if (action === 'toggle-stt') {
      await transcribe(msgs.find((m) => m.id === id));
    } else if (action === 'play-voice') {
      const msg = msgs.find((m) => m.id === id);
      if (!msg) return;
      if (activeAudioMsgId === msg.id) {
        if (activeAudioEl) activeAudioEl.pause();
        speechService.stopSpeaking();
        activeAudioMsgId = null;
        store.emit(false);
        return;
      }
      if (msg.voiceUrl) {
        activeAudioEl = new Audio(msg.voiceUrl);
        activeAudioMsgId = msg.id;
        store.emit(false);
        activeAudioEl.onended = () => {
          activeAudioMsgId = null;
          store.emit(false);
        };
        activeAudioEl.play().catch(() => {
          activeAudioMsgId = null;
          store.emit(false);
        });
      } else {
        store.toast('Voice note unavailable. Sync and try again.');
      }
    } else if (action === 'forward-msg') {
      const msg = msgs.find((m) => m.id === id);
      if (msg) store.openModal('forward', { msg });
    } else if (action === 'toggle-thread') {
      if (store.ui.openThreadMsgIds.has(id)) store.ui.openThreadMsgIds.delete(id);
      else store.ui.openThreadMsgIds.add(id);
      store.emit(false);
    } else if (action === 'toggle-ribbon') {
      store.toggleRibbonExpand(id);
    } else if (action === 'edit-ribbon') {
      store.openModal('edit-ribbon', { ribbonId: id });
    } else if (action === 'unpack-ribbon') {
      store.unfoldRibbonPermanently(id);
    } else if (action === 'open-lightbox') {
      store.openModal('lightbox', { url: target.dataset.url, name: target.dataset.name });
    } else if (action === 'copy-invite') {
      try {
        await navigator.clipboard.writeText(inviteUrl);
        store.toast('Finite Room invite link copied');
      } catch {
        store.toast(`Invite link: ${inviteUrl}`);
      }
    } else if (action === 'dissolve-room') {
      if (confirm('Complete this room?')) store.manage(space.id, 'finish');
    } else if (action === 'view-receipt') {
      receipt(space);
    }
  };
}
