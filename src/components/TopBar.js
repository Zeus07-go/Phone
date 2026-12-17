import { BRAND_CONFIG } from '../config/brand.js';
import { PALETTES } from '../config/themes.js';
import { store, escapeHtml } from '../state/store.js';
import { nativeBridge } from '../services/nativeBridge.js';
import { createAnimatedLogo } from './AnimatedLogo.js';
import { playSplashLoader } from './SplashLoader.js';

let persistentHeaderLogo = null;

export function renderTopBar(container) {
  const { state, ui } = store;
  const activeMode = store.getActiveModeObject();
  const activePalette = PALETTES.find((p) => p.id === state.prefs.palette) || PALETTES[0];
  const parkedCount = state.parkedDrops.length;

  if (!persistentHeaderLogo) {
    persistentHeaderLogo = createAnimatedLogo({ variant: 'header', scheme: state.prefs.scheme });
  } else {
    persistentHeaderLogo.setScheme(state.prefs.scheme);
  }

  container.innerHTML = `
    <div class="topbar-left">
      <button class="brand-lockup" data-action="go-home" title="${escapeHtml(store.siteSettings?.tagline || BRAND_CONFIG.tagline)}">
        <span class="brand-animated-host"></span>
      </button>
    </div>

    <div class="topbar-center">
      <div class="mode-pill-wrap">
        <button class="mode-pill" data-mode="${escapeHtml(state.activeMode)}" data-action="toggle-mode-menu" aria-expanded="${ui.modeMenuOpen}">
          <span class="mode-dot"></span>
          <span>${escapeHtml(activeMode.name)}</span>
          <span style="color:var(--text-muted);font-size:10px;">▾</span>
        </button>

        ${
          ui.modeMenuOpen
            ? `
          <div class="popover-menu" role="menu">
            ${[
              { id: 'open', name: 'Open', sub: 'Instant messaging · normal alerts' },
              { id: 'driving', name: 'Driving', sub: 'Hands-free Auto-TTS + STT voice loop' },
              { id: 'class', name: 'In Class', sub: 'Calm digest · only OYE Latch breaks through' },
              { id: 'deep', name: 'Deep Work', sub: 'Desaturates UI · batches all non-urgent chatter' },
            ]
              .map(
                (m) => `
              <button class="popover-item ${state.activeMode === m.id ? 'active' : ''}" data-action="set-mode" data-id="${m.id}">
                <div>
                  <div class="popover-item-title">${m.name}</div>
                  <div class="popover-item-sub">${m.sub}</div>
                </div>
                ${state.activeMode === m.id ? '<span style="color:var(--accent);">●</span>' : ''}
              </button>
            `,
              )
              .join('')}

            ${state.customModes.length > 0 ? `<div class="popover-divider"></div>` : ''}
            ${state.customModes
              .map(
                (cm) => `
              <button class="popover-item ${state.activeMode === cm.id ? 'active' : ''}" data-action="set-mode" data-id="${escapeHtml(cm.id)}">
                <div>
                  <div class="popover-item-title">${escapeHtml(cm.name)} <span class="kbd">${escapeHtml(cm.glyph)}</span></div>
                  <div class="popover-item-sub">${escapeHtml(cm.description || 'Custom OYE profile')}</div>
                </div>
                ${state.activeMode === cm.id ? '<span style="color:var(--accent);">●</span>' : ''}
              </button>
            `,
              )
              .join('')}

            <div class="popover-divider"></div>
            <button class="popover-item" data-action="open-custom-mode">
              <div>
                <div class="popover-item-title">+ New Custom Mode</div>
                <div class="popover-item-sub">Define custom Audio, Digest & Latch rules</div>
              </div>
            </button>
            <button class="popover-item" data-action="open-driving-rules">
              <div>
                <div class="popover-item-title">Driving & Auto-TTS Rules</div>
                <div class="popover-item-sub">Scope, Bluetooth trigger & OTP smart filter</div>
              </div>
            </button>
          </div>
        `
            : ''
        }
      </div>
    </div>

    <div class="topbar-right">
      ${
        ui.canInstallPwa
          ? `
        <button class="btn-pill primary hide-mobile" data-action="install-pwa" title="Install OYE App">
          Install App
        </button>
      `
          : ''
      }

      ${
        parkedCount > 0
          ? `
        <button class="btn-pill hide-mobile" data-action="open-parked" title="Parked Quiet Drops">
          <span>Parked</span>
          <span class="badge-inline">${parkedCount}</span>
        </button>
      `
          : ''
      }

      <button class="btn-pill hide-mobile" data-action="open-settings" title="Your Account & Preferences">
        <span>${escapeHtml(state.user.handle || state.user.name)}</span>
      </button>

      <!-- Global Night / Day Switch -->
      <div class="scheme-switch" role="group" aria-label="Appearance Scheme">
        <button class="scheme-btn ${state.prefs.scheme === 'dark' ? 'active' : ''}" data-action="set-scheme" data-scheme="dark" title="Night Mode">☾ <span class="hide-mobile">Night</span></button>
        <button class="scheme-btn ${state.prefs.scheme === 'light' ? 'active' : ''}" data-action="set-scheme" data-scheme="light" title="Day Mode">☀ <span class="hide-mobile">Day</span></button>
      </div>

      <!-- Atmosphere Palette Quick Switcher -->
      <div class="mode-pill-wrap hide-mobile">
        <button class="btn-pill" data-action="toggle-palette-menu" title="Switch Atmosphere Theme">
          <span style="width:10px;height:10px;border-radius:50%;background:var(--accent);display:inline-block;"></span>
          <span>${escapeHtml(state.prefs.scheme === 'dark' ? activePalette.name : activePalette.dayName)}</span>
        </button>
        ${
          ui.paletteMenuOpen
            ? `
          <div class="popover-menu align-right">
            ${PALETTES.map((p) => {
              const dots = state.prefs.scheme === 'dark' ? p.darkSwatches : p.lightSwatches;
              return `
                <button class="popover-item ${state.prefs.palette === p.id ? 'active' : ''}" data-action="set-palette" data-id="${p.id}">
                  <div>
                    <div class="popover-item-title">${escapeHtml(state.prefs.scheme === 'dark' ? p.name : p.dayName)}</div>
                    <div class="popover-item-sub">${escapeHtml(p.vibe)}</div>
                  </div>
                  <div class="swatch-dots">
                    ${dots
                      .slice(0, 4)
                      .map((hex) => `<span style="background:${hex}"></span>`)
                      .join('')}
                  </div>
                </button>
              `;
            }).join('')}
          </div>
        `
            : ''
        }
      </div>

      <button class="btn-icon ${ui.activeView === 'settings' ? 'active' : ''}" data-action="open-settings" title="Settings">
        ⚙
      </button>
    </div>
  `;

  const host = container.querySelector('.brand-animated-host');
  if (host) {
    host.appendChild(persistentHeaderLogo.el);
    persistentHeaderLogo.sync();
  }

  const lockupBtn = container.querySelector('[data-action="go-home"]');
  if (lockupBtn) {
    lockupBtn.ondblclick = (e) => {
      e.preventDefault();
      playSplashLoader();
    };
  }

  container.onclick = async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'go-home') {
      store.ui.activeView = 'chat';
      store.ui.mobileView = 'inbox';
      store.emit();
    } else if (action === 'toggle-mode-menu') {
      store.ui.modeMenuOpen = !store.ui.modeMenuOpen;
      store.ui.paletteMenuOpen = false;
      store.emit();
    } else if (action === 'toggle-palette-menu') {
      store.ui.paletteMenuOpen = !store.ui.paletteMenuOpen;
      store.ui.modeMenuOpen = false;
      store.emit();
    } else if (action === 'set-mode') {
      store.setMode(btn.dataset.id);
    } else if (action === 'set-scheme') {
      store.setScheme(btn.dataset.scheme);
    } else if (action === 'set-palette') {
      store.setPalette(btn.dataset.id);
      store.ui.paletteMenuOpen = false;
      store.emit();
    } else if (action === 'open-custom-mode') {
      store.openModal('custom-mode');
    } else if (action === 'open-driving-rules') {
      store.openModal('driving-rules');
    } else if (action === 'open-parked') {
      store.openModal('parked-drops');
    } else if (action === 'install-pwa') {
      await nativeBridge.promptPwaInstall();
    } else if (action === 'open-settings') {
      if (store.ui.activeView === 'settings') {
        store.ui.activeView = 'chat';
        store.emit();
      } else {
        store.openSettings();
      }
    }
  };
}
