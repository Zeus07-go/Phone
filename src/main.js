import { stopRecordings } from './components/Composer.js';
import { history as callHistory, listenCalls } from './services/calls.js';
import { store, escapeHtml } from './state/store.js';
import { renderAuthView } from './components/AuthView.js';
import { renderTopBar } from './components/TopBar.js';
import { renderSidebar } from './components/Sidebar.js';
import { renderChatView } from './components/ChatView.js';
import { renderSettingsView } from './components/SettingsView.js';
import { renderDrivingOverlay } from './components/DrivingOverlay.js';
import { renderModals } from './components/Modals.js';
import { playSplashLoader } from './components/SplashLoader.js';
import { createAnimatedLogo } from './components/AnimatedLogo.js';

const authRoot = document.getElementById('auth-root');
const appShell = document.getElementById('app');
const topbarRoot = document.getElementById('topbar-root');
const sidebarRoot = document.getElementById('sidebar-root');
const mainStage = document.getElementById('main-stage');
const dockRoot = document.getElementById('dock-root');
const drivingRoot = document.getElementById('driving-overlay-root');
const modalRoot = document.getElementById('modal-root');
const toastRoot = document.getElementById('toast-root');

let statusLogoCtrl = null;

function renderPublicStatusScreen({ badge, title, body, showAdminHint = false }) {
  const scheme = store.state.prefs.scheme || 'dark';
  if (!statusLogoCtrl) {
    statusLogoCtrl = createAnimatedLogo({ variant: 'auth', scheme });
  } else {
    statusLogoCtrl.setScheme(scheme);
  }

  authRoot.innerHTML = `
    <div class="auth-screen">
      <div class="auth-card" style="text-align:center;align-items:center;">
        <div class="status-logo-host"></div>
        <span class="badge-inline">${escapeHtml(badge)}</span>
        <h2 style="font-size:20px;">${escapeHtml(title)}</h2>
        <p style="margin:0;font-size:13.5px;color:var(--text-secondary);line-height:1.6;">
          ${escapeHtml(body)}
        </p>
        ${
          showAdminHint
            ? `
          <div style="padding-top:10px;border-top:1px solid var(--border-subtle);width:100%;font-size:12px;color:var(--text-muted);">
            Site administrator? Configure integrations at <a href="./admin.html">/admin.html</a>
          </div>
        `
            : ''
        }
      </div>
    </div>
  `;
  const host = authRoot.querySelector('.status-logo-host');
  if (host) {
    host.appendChild(statusLogoCtrl.el);
    statusLogoCtrl.sync();
  }
}

function renderDock() {
  const { ui } = store;
  dockRoot.innerHTML = `
    <button class="dock-btn ${ui.mobileView === 'inbox' && ui.activeZone === 'direct' ? 'active' : ''}" data-dock="direct">Direct</button>
    <button class="dock-btn ${ui.mobileView === 'inbox' && ui.activeZone === 'spaces' ? 'active' : ''}" data-dock="spaces">Spaces</button>
    <button class="dock-btn" data-dock="calls">Calls</button>
    <button class="dock-btn ${ui.activeView === 'settings' ? 'active' : ''}" data-dock="settings">Settings</button>
  `;
  dockRoot.onclick = (e) => {
    const btn = e.target.closest('[data-dock]');
    if (!btn) return;
    const target = btn.dataset.dock;
    if (target === 'calls') return callHistory();
    if (target === 'settings') {
      store.openSettings();
    } else {
      store.ui.activeZone = target;
      store.ui.activeView = 'chat';
      store.ui.mobileView = 'inbox';
      store.emit();
    }
  };
}

function renderToasts() {
  toastRoot.innerHTML = store.ui.toasts
    .map(
      (t) => `
    <div class="toast ${t.type === 'oye-alert' ? 'oye-alert' : ''}">
      <span>${escapeHtml(t.message)}</span>
    </div>
  `,
    )
    .join('');
}

function renderAll() {
  const status = store.auth.status;
  stopRecordings(
    status === 'authenticated' &&
      store.ui.activeView === 'chat' &&
      store.ui.spaceTab === 'stream' &&
      (store.ui.mobileView === 'chat' || innerWidth > 850) &&
      store.state.activeMode !== 'driving'
      ? store.state.user.id + ':' + store.ui.activeSpaceId
      : null,
  );
  if (status !== 'authenticated') {
    for (const root of [mainStage, modalRoot, sidebarRoot, drivingRoot, topbarRoot]) root.replaceChildren();
  }

  if (status === 'unconfigured') {
    appShell.hidden = true;
    renderPublicStatusScreen({
      badge: 'SETUP PENDING',
      title: 'OYE is Getting Ready',
      body: 'This OYE instance is waiting for backend configuration from the site administrator.',
      showAdminHint: false,
    });
    renderToasts();
    return;
  }

  if (status === 'maintenance') {
    appShell.hidden = true;
    renderPublicStatusScreen({
      badge: 'MAINTENANCE',
      title: 'Scheduled Maintenance',
      body:
        store.siteSettings?.maintenance_message ||
        'OYE is temporarily paused for maintenance. Please check back shortly.',
      showAdminHint: false,
    });
    renderToasts();
    return;
  }

  if (status === 'booting') {
    appShell.hidden = true;
    authRoot.innerHTML = `
      <div class="auth-screen">
        <div style="font-family:var(--font-mono);font-size:12px;letter-spacing:0.1em;color:var(--text-muted);text-transform:uppercase;">
          Connecting to OYE…
        </div>
      </div>
    `;
    renderToasts();
    return;
  }

  if (status === 'unauthenticated') {
    appShell.hidden = true;
    renderAuthView(authRoot);
    renderToasts();
    return;
  }

  authRoot.innerHTML = '';
  appShell.hidden = false;
  appShell.setAttribute('data-mobile-view', store.ui.mobileView);

  if (store.state.user.id) listenCalls();
  renderTopBar(topbarRoot);
  renderSidebar(sidebarRoot);

  if (store.ui.activeView === 'settings') {
    renderSettingsView(mainStage);
  } else {
    renderChatView(mainStage);
  }

  renderDock();
  renderDrivingOverlay(drivingRoot);
  renderModals(modalRoot);
  renderToasts();
}

document.addEventListener('click', (e) => {
  if (!e.target.closest('.mode-pill-wrap')) {
    if (store.ui.modeMenuOpen || store.ui.paletteMenuOpen) {
      store.ui.modeMenuOpen = false;
      store.ui.paletteMenuOpen = false;
      renderTopBar(topbarRoot);
    }
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && store.ui.modal) {
    store.closeModal();
  }
});

store.subscribe(renderAll);
renderAll();
if (!matchMedia('(prefers-reduced-motion: reduce)').matches) playSplashLoader();
const showNetwork = () => (document.body.dataset.offline = String(!navigator.onLine));
showNetwork();
window.addEventListener('online', showNetwork);
window.addEventListener('offline', showNetwork);
store.startBackgroundEngines();
