import { jump } from './Tools.js';
import { store, escapeHtml, formatRelativeDate, isSpaceDormant } from '../state/store.js';

function getLastPreview(spaceId) {
  const msgs = store.state.messages[spaceId] || [];
  if (msgs.length === 0) return 'No messages yet';
  const last = msgs[msgs.length - 1];
  if (last.type === 'voice') return `Voice note · 0:${String(last.voiceDurationSec || 12).padStart(2, '0')}`;
  if (last.attachments?.length)
    return `${last.attachments.length} attachment${last.attachments.length > 1 ? 's' : ''} · ${last.text || 'Contact-sheet'}`;
  if (last.inked) return `Inked · ${last.text.slice(0, 40)}`;
  return last.text || 'Message';
}

function renderDensity(level) {
  if (!level) return '';
  return `
    <span class="density-indicator" title="Quiet activity indicator">
      ${[1, 2, 3].map((n) => `<span class="density-pip ${n <= level ? 'bright' : ''}"></span>`).join('')}
    </span>
  `;
}

export function renderSidebar(container) {
  const { state, ui } = store;
  const q = (ui.searchQuery || '').toLowerCase();

  const matchesSearch = (sp) =>
    !q || sp.name.toLowerCase().includes(q) || (sp.goal || '').toLowerCase().includes(q);

  const directList = state.spaces
    .filter((s) => s.kind === 'direct' && matchesSearch(s))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.lastActivityAt - a.lastActivityAt);

  const allGroupSpaces = state.spaces
    .filter((s) => s.kind !== 'direct' && matchesSearch(s))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.lastActivityAt - a.lastActivityAt);

  const activeSpaces = allGroupSpaces.filter((s) => !isSpaceDormant(s));
  const dormantSpaces = allGroupSpaces.filter((s) => isSpaceDormant(s));

  const highlight = (sp) => {
    const latest = (state.messages[sp.id] || [])
      .filter((m) => m.senderId !== state.user.id)
      .slice(-(sp.unreadDensity || 10))
      .reverse();
    return (
      latest.find((m) => m.priority === 'oye' || /\?|^(decided|confirmed|announcement):/i.test(m.text)) ||
      latest[0]
    );
  };
  const catchUpItems = state.spaces.filter(
    (sp) => sp.unreadDensity || state.focusDigest.some((m) => m.spaceId === sp.id),
  );

  const visibleList = ui.activeZone === 'direct' ? directList : activeSpaces;

  container.innerHTML = `
    <div class="sidebar-zone-tabs" role="tablist">
      <button class="zone-tab ${ui.activeZone === 'direct' ? 'active' : ''}" data-action="zone" data-zone="direct">
        Direct
      </button>
      <button class="zone-tab ${ui.activeZone === 'spaces' ? 'active' : ''}" data-action="zone" data-zone="spaces">
        Spaces
      </button>
    </div>

    <div class="sidebar-search-row">
      <div class="search-input-wrap">
        <span style="color:var(--text-muted);font-size:12px;">⌕</span>
        <input id="sidebar-search-input" type="search" placeholder="Search ${ui.activeZone === 'direct' ? 'people' : 'spaces'}…" value="${escapeHtml(ui.searchQuery)}" />
      </div>
      <button class="btn-icon" data-action="new-space" title="New Direct Chat, Circle or Finite Room">+</button>
    </div>

    ${
      catchUpItems.length > 0
        ? `
      <div class="catchup-strip"><button class="btn-pill" data-action="caught">Review highlights</button>
        <button class="catchup-head" data-action="toggle-catchup">
          <span>Catch-Up Strip · ${catchUpItems.length} active</span>
          <span>${ui.catchUpOpen ? '−' : '+'}</span>
        </button>
        ${
          ui.catchUpOpen
            ? `
          <div class="catchup-list">
            ${catchUpItems
              .map(
                (sp) => `
              <button class="catchup-item" data-action="jump" data-id="${escapeHtml(sp.id)}">
                <span style="font-weight:600;">${escapeHtml(sp.name)} · ${escapeHtml(highlight(sp)?.text?.slice(0, 54) || 'Shared media')}</span>
                <span style="color:var(--text-muted);font-family:var(--font-mono);font-size:10.5px;">${formatRelativeDate(sp.lastActivityAt)}</span>
              </button>
            `,
              )
              .join('')}
          </div>
        `
            : ''
        }
      </div>
    `
        : ''
    }

    <div class="sidebar-scroll">
      ${
        visibleList.length === 0
          ? `
        <div style="padding:28px 12px;text-align:center;color:var(--text-muted);font-size:13px;">
          No conversations found.<br/>
          <button class="btn-pill" style="margin-top:10px;" data-action="new-space">+ Start one</button>
        </div>
      `
          : visibleList
              .map((sp) => {
                const isActive = ui.activeView === 'chat' && ui.activeSpaceId === sp.id;
                return `
          <button class="chat-row ${isActive ? 'active' : ''}" data-action="open-space" data-id="${escapeHtml(sp.id)}">
            <span class="avatar" style="background:${escapeHtml(sp.avatarColor)};">${escapeHtml(sp.initials)}</span>
            <div class="chat-row-body">
              <div class="chat-row-top">
                <span class="chat-row-name">${escapeHtml(sp.name)}</span>
                <span class="chat-row-time">${formatRelativeDate(sp.lastActivityAt)}</span>
              </div>
              <div class="chat-row-bottom">
                <span class="chat-row-preview">${escapeHtml(getLastPreview(sp.id))}</span>
                ${
                  sp.kind === 'finite'
                    ? `<span class="finite-tag">${sp.dissolved ? 'Receipt' : 'Finite'}</span>`
                    : renderDensity(sp.unreadDensity)
                }
              </div>
            </div>
          </button>
        `;
              })
              .join('')
      }

      ${
        ui.activeZone === 'spaces' && dormantSpaces.length > 0
          ? `
        <div class="vault-section">
          <button class="vault-toggle" data-action="toggle-vault">
            <span>Dormant Vault (14d+) · ${dormantSpaces.length}</span>
            <span>${ui.vaultOpen ? '▴' : '▾'}</span>
          </button>
          ${
            ui.vaultOpen
              ? dormantSpaces
                  .map(
                    (sp) => `
            <button class="chat-row ${ui.activeSpaceId === sp.id ? 'active' : ''}" data-action="open-space" data-id="${escapeHtml(sp.id)}" style="opacity:0.78;">
              <span class="avatar" style="background:${escapeHtml(sp.avatarColor)};">${escapeHtml(sp.initials)}</span>
              <div class="chat-row-body">
                <div class="chat-row-top">
                  <span class="chat-row-name">${escapeHtml(sp.name)}</span>
                  <span class="chat-row-time">${formatRelativeDate(sp.lastActivityAt)}</span>
                </div>
                <div class="chat-row-bottom">
                  <span class="chat-row-preview">Silent · glides back up on next message</span>
                </div>
              </div>
            </button>
          `,
                  )
                  .join('')
              : ''
          }
        </div>
      `
          : ''
      }
    </div>
  `;

  const searchInput = container.querySelector('#sidebar-search-input');
  if (searchInput) {
    searchInput.oninput = (e) => {
      store.ui.searchQuery = e.target.value;
      renderSidebar(container);
      const nextInput = container.querySelector('#sidebar-search-input');
      if (nextInput) {
        nextInput.focus();
        nextInput.setSelectionRange(nextInput.value.length, nextInput.value.length);
      }
    };
  }

  container.onclick = (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'caught') return store.openModal('digest');
    if (action === 'jump') {
      const m = highlight(store.getSpace(btn.dataset.id));
      return m ? jump(m) : store.openSpace(btn.dataset.id);
    }
    if (action === 'zone') store.setZone(btn.dataset.zone);
    else if (action === 'open-space') store.openSpace(btn.dataset.id);
    else if (action === 'toggle-catchup') {
      store.ui.catchUpOpen = !store.ui.catchUpOpen;
      store.emit(false);
    } else if (action === 'toggle-vault') {
      store.ui.vaultOpen = !store.ui.vaultOpen;
      store.emit(false);
    } else if (action === 'new-space') {
      store.openModal('new-space');
    }
  };
}
