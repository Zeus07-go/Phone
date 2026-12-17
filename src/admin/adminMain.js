import { PALETTES, applyTheme } from '../config/themes.js';
import {
  getCloudConfig,
  saveAdminCloudConfig,
  clearAdminCloudConfig,
  isSupabaseConfigured,
  generateRuntimeConfigFile,
} from '../config/env.js';
import { resetSupabaseClient } from '../services/supabaseClient.js';
import { authService } from '../services/authService.js';
import { fetchSiteSettings, updateSiteSettings, DEFAULT_SITE_SETTINGS } from '../services/siteSettingsService.js';
import {
  checkHasAnyAdmin,
  fetchAdminStats,
  fetchAdminAccounts,
  setAccountRole,
  purgeExpiredInkNow,
  runSiteHealthAudit,
} from './adminService.js';
import { createAnimatedLogo } from '../components/AnimatedLogo.js';

const root = document.getElementById('admin-root');
const toastRoot = document.getElementById('admin-toast-root');

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const adminState = {
  phase: 'booting', // 'setup' | 'auth' | 'promote-sql' | 'forbidden' | 'ready'
  tab: 'overview',  // 'overview' | 'integrations' | 'site' | 'accounts' | 'deploy'
  scheme: 'dark',
  palette: 'obsidian',
  hasAnyAdmin: false,
  session: null,
  profile: null,
  siteSettings: { ...DEFAULT_SITE_SETTINGS },
  stats: null,
  accounts: [],
  accountFilter: '',
  auditResults: [],
  auditRunning: false,
  authError: '',
  authNotice: '',
  signingIn: false,
  showConnOverride: false,
  toasts: [],
};

let headerLogoCtrl = null;
let bootInFlight = false;
let adminAuthUnsub = null;

function loadVisualPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem('oye_v1_prefs') || '{}');
    if (saved.palette) adminState.palette = saved.palette;
    if (saved.scheme) adminState.scheme = saved.scheme;
  } catch {}
  applyTheme(adminState.palette, adminState.scheme, true);
}

function toast(message) {
  const id = 'at_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5);
  adminState.toasts.push({ id, message });
  renderToasts();
  setTimeout(() => {
    adminState.toasts = adminState.toasts.filter((t) => t.id !== id);
    renderToasts();
  }, 3600);
}

function renderToasts() {
  toastRoot.innerHTML = adminState.toasts
    .map((t) => `<div class="toast"><span>${esc(t.message)}</span></div>`)
    .join('');
}

function downloadRuntimeConfig(cfg) {
  const content = generateRuntimeConfigFile(cfg);
  const blob = new Blob([content], { type: 'application/javascript' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'runtimeConfig.js';
  a.click();
  URL.revokeObjectURL(url);
  toast('Downloaded runtimeConfig.js — place it in src/config/runtimeConfig.js before deploying');
}

function getPromoteSqlForCurrentUser() {
  const uid = adminState.session?.user?.id || 'YOUR_USER_UUID';
  return `update public.profiles set role = 'admin' where id = '${uid}';`;
}

async function loadAdminData() {
  const [settings, stats, accounts] = await Promise.all([
    fetchSiteSettings(),
    fetchAdminStats().catch(() => null),
    fetchAdminAccounts().catch(() => []),
  ]);
  adminState.siteSettings = settings;
  adminState.stats = stats;
  adminState.accounts = accounts;
}

async function bootAdmin() {
  if (bootInFlight) return;
  bootInFlight = true;
  try {
    loadVisualPrefs();

    if (!isSupabaseConfigured()) {
      adminState.phase = 'setup';
      render();
      return;
    }

    adminState.phase = 'booting';
    render();

    adminState.hasAnyAdmin = await checkHasAnyAdmin();
    const session = await authService.getSession();

    if (!session?.user) {
      adminState.session = null;
      adminState.profile = null;
      adminState.phase = 'auth';
      render();
      return;
    }

    adminState.session = session;
    adminState.profile = await authService.getMyProfile(session.user.id);

    if (adminState.profile?.role === 'admin') {
      await loadAdminData();
      adminState.phase = 'ready';
    } else if (!adminState.hasAnyAdmin) {
      adminState.phase = 'promote-sql';
    } else {
      adminState.phase = 'forbidden';
    }
    render();
  } catch (err) {
    console.error('[OYE Admin] Boot error:', err);
    adminState.phase = 'setup';
    render();
    toast(err?.message || 'Admin boot error — verify Supabase credentials.');
  } finally {
    bootInFlight = false;
  }
}

function renderHeader() {
  return `
    <header class="admin-header">
      <div class="admin-brand">
        <span class="admin-logo-host"></span>
        <span class="admin-badge">Site Admin Console</span>
      </div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <a class="btn-pill subtle" href="./index.html" target="_blank" rel="noopener">Open Public Messenger ↗</a>
        <div class="scheme-switch" role="group">
          <button class="scheme-btn ${adminState.scheme === 'dark' ? 'active' : ''}" data-action="scheme" data-scheme="dark">☾ Night</button>
          <button class="scheme-btn ${adminState.scheme === 'light' ? 'active' : ''}" data-action="scheme" data-scheme="light">☀ Day</button>
        </div>
        ${adminState.session ? `
          <button class="btn-pill" style="color:var(--danger);" data-action="sign-out">Sign Out</button>
        ` : ''}
      </div>
    </header>
  `;
}

function renderIntegrationsPanel({ isInitialSetup = false } = {}) {
  const cfg = getCloudConfig();
  return `
    <section class="admin-panel">
      <div class="admin-panel-head">
        <div>
          <h2>${isInitialSetup ? 'Step 1 · Connect Supabase & Integrations' : 'Supabase & Site Integrations'}</h2>
          <div style="font-size:13px;color:var(--text-muted);margin-top:3px;">
            Configure the shared backend powering both the public web messenger and Capacitor mobile apps.
          </div>
        </div>
        <span class="badge-inline">${isSupabaseConfigured() ? '● Keys Configured' : '○ Awaiting Keys'}</span>
      </div>

      <form id="admin-integrations-form" style="display:flex;flex-direction:column;gap:14px;">
        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label">Supabase Project URL *</label>
            <input class="field-input" name="supabaseUrl" placeholder="https://YOUR_PROJECT_ID.supabase.co" value="${esc(cfg.supabaseUrl)}" required />
          </div>
          <div class="field-group">
            <label class="field-label">Supabase Publishable / Anon Key *</label>
            <input class="field-input" name="supabaseAnonKey" type="password" placeholder="sb_publishable_... or eyJ..." value="${esc(cfg.supabaseAnonKey)}" required />
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label">Web Push public VAPID key</label>
            <input class="field-input" name="vapidPublic" value="${esc(cfg.vapidPublic)}" />
          </div>
          <div class="field-group">
            <label class="field-label">Public App Domain (For Finite Room Links)</label>
            <input class="field-input" name="appDomain" placeholder="https://oye.yourdomain.com" value="${esc(cfg.appDomain)}" />
          </div>
        </div>

        <div class="field-group" style="max-width:340px;">
          <label class="field-label">Mobile Capacitor App ID</label>
          <input class="field-input" name="mobileAppId" placeholder="com.oye.messenger" value="${esc(cfg.mobileAppId)}" />
        </div>

        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
          <button type="submit" class="btn-pill primary">Save & Connect</button>
          <button type="button" class="btn-pill" data-action="run-audit" ${adminState.auditRunning ? 'disabled' : ''}>
            ${adminState.auditRunning ? 'Running Audit…' : 'Run Health Audit'}
          </button>
          <button type="button" class="btn-pill subtle" data-action="download-runtime-config">
            Download runtimeConfig.js (For Deploy)
          </button>
          ${isSupabaseConfigured() ? `
            <button type="button" class="btn-pill" style="color:var(--danger);margin-left:auto;" data-action="clear-origin-config">Reset Local Override</button>
          ` : ''}
        </div>
      </form>

      ${adminState.auditResults.length > 0 ? `
        <div class="audit-list">
          ${adminState.auditResults.map((c) => `
            <div class="audit-row">
              <div>
                <strong>${esc(c.name)}</strong>
                <div style="font-size:12px;color:var(--text-muted);">${esc(c.detail)}</div>
              </div>
              <span class="audit-pill ${esc(c.status)}">${c.status === 'ok' ? 'PASS' : c.status === 'warn' ? 'NOTE' : 'FAIL'}</span>
            </div>
          `).join('')}
        </div>
      ` : ''}

      <div class="privacy-banner">
        <span>
          <strong>Deploying for public users?</strong> Saving here activates Supabase on this browser origin immediately.
          Click <strong>Download runtimeConfig.js</strong> and drop it into <code>src/config/runtimeConfig.js</code> before deploying or building Android/iOS so every user connects automatically.
        </span>
      </div>
    </section>
  `;
}

function renderActiveTab() {
  const s = adminState.stats || {};
  const site = adminState.siteSettings;

  if (adminState.tab === 'overview') {
    return `
      <section class="admin-panel">
        <div class="admin-panel-head">
          <div>
            <h2>Site Overview & Infrastructure</h2>
            <div style="font-size:13px;color:var(--text-muted);margin-top:3px;">
              Signed in as <strong>${esc(adminState.profile?.display_name)}</strong> (${esc(adminState.profile?.handle)})
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn-pill subtle" data-action="refresh-stats">Refresh Metrics</button>
            <button class="btn-pill" data-action="run-audit">Run Health Audit</button>
            <button class="btn-pill primary" data-action="purge-ink">Purge Expired Vanish Ink</button>
          </div>
        </div>

        <div class="privacy-banner">
          <span><strong>Database Access Boundary:</strong> Site Admins manage infrastructure, integrations, settings, and account roles only. Private DMs, group messages, and parked drops are enforced member-only at the Postgres RLS layer.</span>
        </div>

        <div class="stat-grid">
          <div class="stat-card"><span class="stat-label">Registered Users</span><span class="stat-value">${s.total_users ?? '—'}</span></div>
          <div class="stat-card"><span class="stat-label">Site Admins</span><span class="stat-value">${s.total_admins ?? '—'}</span></div>
          <div class="stat-card"><span class="stat-label">Total Spaces</span><span class="stat-value">${s.total_spaces ?? '—'}</span></div>
          <div class="stat-card"><span class="stat-label">Direct Chats</span><span class="stat-value">${s.direct_spaces ?? '—'}</span></div>
          <div class="stat-card"><span class="stat-label">Permanent Circles</span><span class="stat-value">${s.circle_spaces ?? '—'}</span></div>
          <div class="stat-card"><span class="stat-label">Active Finite Rooms</span><span class="stat-value">${s.active_finite_rooms ?? '—'}</span></div>
          <div class="stat-card"><span class="stat-label">Blur Ribbons</span><span class="stat-value">${s.total_ribbons ?? '—'}</span></div>
          <div class="stat-card"><span class="stat-label">Active Vanish Ink</span><span class="stat-value">${s.active_vanish_ink ?? '—'}</span></div>
          <div class="stat-card"><span class="stat-label">Expired Ink Pending</span><span class="stat-value">${s.expired_vanish_ink ?? '—'}</span></div>
          <div class="stat-card"><span class="stat-label">Push Devices</span><span class="stat-value">${s.registered_devices ?? '—'}</span></div>
        </div>

        ${adminState.auditResults.length > 0 ? `
          <div class="audit-list">
            ${adminState.auditResults.map((c) => `
              <div class="audit-row">
                <div>
                  <strong>${esc(c.name)}</strong>
                  <div style="font-size:12px;color:var(--text-muted);">${esc(c.detail)}</div>
                </div>
                <span class="audit-pill ${esc(c.status)}">${c.status === 'ok' ? 'PASS' : c.status === 'warn' ? 'NOTE' : 'FAIL'}</span>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </section>
    `;
  }

  if (adminState.tab === 'integrations') {
    return renderIntegrationsPanel({ isInitialSetup: false });
  }

  if (adminState.tab === 'site') {
    return `
      <section class="admin-panel">
        <div class="admin-panel-head">
          <div>
            <h2>Site Controls & Public Defaults</h2>
            <div style="font-size:13px;color:var(--text-muted);margin-top:3px;">
              Changes write directly to <code>public.site_settings</code> and sync to the public messenger.
            </div>
          </div>
          <span class="badge-inline">${site.maintenance_mode ? '● Maintenance ON' : '● Public Live'}</span>
        </div>

        <form id="admin-site-settings-form" style="display:flex;flex-direction:column;gap:14px;">
          <div class="form-grid-2">
            <div class="field-group">
              <label class="field-label">Site Name</label>
              <input class="field-input" name="site_name" value="${esc(site.site_name)}" required />
            </div>
            <div class="field-group">
              <label class="field-label">Public Tagline</label>
              <input class="field-input" name="tagline" value="${esc(site.tagline)}" required />
            </div>
          </div>

          <div class="toggle-row">
            <div>
              <strong>Allow Public Registrations</strong>
              <div style="font-size:12px;color:var(--text-muted);">Hides registration in the app. Also restrict new accounts in Supabase Auth.</div>
            </div>
            <input type="checkbox" name="allow_signups" ${site.allow_signups !== false ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--accent);" />
          </div>

          <div class="toggle-row">
            <div>
              <strong>Maintenance Mode</strong>
              <div style="font-size:12px;color:var(--text-muted);">Pauses the public messenger and displays your maintenance notice below.</div>
            </div>
            <input type="checkbox" name="maintenance_mode" ${site.maintenance_mode ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--accent);" />
          </div>

          <div class="field-group">
            <label class="field-label">Maintenance Notice Message</label>
            <textarea class="field-textarea" name="maintenance_message" rows="2">${esc(site.maintenance_message)}</textarea>
          </div>

          <div class="form-grid-2">
            <div class="field-group">
              <label class="field-label">Default Atmosphere Palette</label>
              <select class="field-select" name="default_palette">
                ${PALETTES.map((p) => `<option value="${p.id}" ${site.default_palette === p.id ? 'selected' : ''}>${esc(p.name)} / ${esc(p.dayName)}</option>`).join('')}
              </select>
            </div>
            <div class="field-group">
              <label class="field-label">Default Scheme</label>
              <select class="field-select" name="default_scheme">
                <option value="dark" ${site.default_scheme === 'dark' ? 'selected' : ''}>Night (Dark)</option>
                <option value="light" ${site.default_scheme === 'light' ? 'selected' : ''}>Day (Light)</option>
              </select>
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field-group">
              <label class="field-label">Default Auto-Compress Threshold (msgs)</label>
              <input class="field-input" type="number" name="default_auto_compress" min="6" max="200" value="${esc(site.default_auto_compress || 14)}" />
            </div>
            <div class="field-group">
              <label class="field-label">Max Attachment Upload Size (MB)</label>
              <input class="field-input" type="number" name="max_upload_mb" min="1" max="100" value="${esc(site.max_upload_mb || 25)}" />
            </div>
          </div>

          <div class="toggle-row">
            <div>
              <strong>Push Notification Routing Enabled</strong>
              <div style="font-size:12px;color:var(--text-muted);">Tracks whether the push-notify Edge Function & mobile FCM/APNs bridge is active.</div>
            </div>
            <input type="checkbox" name="push_enabled" ${site.push_enabled ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--accent);" />
          </div>

          <div style="display:flex;justify-content:flex-end;">
            <button type="submit" class="btn-pill primary">Save Site Controls</button>
          </div>
        </form>
      </section>
    `;
  }

  if (adminState.tab === 'accounts') {
    const q = adminState.accountFilter.toLowerCase();
    const rows = adminState.accounts.filter((a) =>
      !q ||
      (a.display_name || '').toLowerCase().includes(q) ||
      (a.handle || '').toLowerCase().includes(q) ||
      (a.email || '').toLowerCase().includes(q)
    );
    return `
      <section class="admin-panel">
        <div class="admin-panel-head">
          <div>
            <h2>Registered Accounts & Roles (${adminState.accounts.length})</h2>
            <div style="font-size:13px;color:var(--text-muted);margin-top:3px;">
              Manage site administrator permissions. Emails come securely from <code>auth.users</code> (passwords remain bcrypt-hashed and unreadable).
            </div>
          </div>
          <input class="field-input" id="admin-account-filter" placeholder="Filter by name, @handle, or email…" value="${esc(adminState.accountFilter)}" style="max-width:260px;" />
        </div>

        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead>
              <tr>
                <th>Account</th>
                <th>Handle</th>
                <th>Email</th>
                <th>Role</th>
                <th>Joined</th>
                <th style="text-align:right;">Access Control</th>
              </tr>
            </thead>
            <tbody>
              ${rows.map((u) => `
                <tr>
                  <td>
                    <div style="display:flex;align-items:center;gap:10px;">
                      <span class="avatar sm color-live" style="background:${esc(u.avatar_color || '#B85C32')};">${esc((u.display_name || 'OY').slice(0, 2).toUpperCase())}</span>
                      <strong>${esc(u.display_name)}</strong>
                    </div>
                  </td>
                  <td class="font-mono" style="font-size:12px;color:var(--text-secondary);">${esc(u.handle)}</td>
                  <td style="font-size:12px;color:var(--text-muted);">${esc(u.email || '—')}</td>
                  <td><span class="badge-inline ${u.role === 'admin' ? 'oye' : ''}">${esc(u.role.toUpperCase())}</span></td>
                  <td class="font-mono" style="font-size:11.5px;color:var(--text-muted);">${new Date(u.created_at).toLocaleDateString()}</td>
                  <td style="text-align:right;">
                    ${u.role === 'admin'
                      ? `<button class="btn-pill subtle" style="padding:5px 10px;font-size:11.5px;" data-action="set-role" data-uid="${esc(u.id)}" data-role="user">Demote to User</button>`
                      : `<button class="btn-pill primary" style="padding:5px 10px;font-size:11.5px;" data-action="set-role" data-uid="${esc(u.id)}" data-role="admin">Promote to Admin</button>`}
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </section>
    `;
  }

  return `
    <section class="admin-panel">
      <h2>SQL & Deployment Toolkit</h2>
      <div style="font-size:13px;color:var(--text-secondary);">
        1. Run these three hardened SQL files in your Supabase SQL Editor (in exact order):
      </div>
      <pre class="code-block">supabase/schema.sql
supabase/policies.sql
supabase/storage.sql</pre>

      <div style="font-size:13px;color:var(--text-secondary);">
        2. Enable <code>pg_cron</code> in Supabase Extensions and schedule automatic server-side Vanish Ink purging:
      </div>
      <pre class="code-block">select cron.schedule(
  'oye-ink-purge',
  '*/5 * * * *',
  $$select public.purge_expired_inked_messages();$$
);</pre>

      <div style="font-size:13px;color:var(--text-secondary);">
        3. Deploy optional Supabase Edge Functions:
      </div>
      <pre class="code-block">supabase functions deploy summarize-ribbon
supabase functions deploy push-notify</pre>

      <div style="font-size:13px;color:var(--text-secondary);">
        4. Build Mobile Android / iOS Apps (automatically excludes <code>admin.html</code> from consumer bundle):
      </div>
      <pre class="code-block">npm install @capacitor/core @capacitor/cli @capacitor/android @capacitor/ios @capacitor/app @capacitor/haptics @capacitor/push-notifications
npm run build:www
npx cap add android
npm run android</pre>
    </section>
  `;
}

function render() {
  if (!headerLogoCtrl) {
    headerLogoCtrl = createAnimatedLogo({ variant: 'header', scheme: adminState.scheme });
  } else {
    headerLogoCtrl.setScheme(adminState.scheme);
  }

  let body = '';

  if (adminState.phase === 'booting') {
    body = `
      <div style="margin:auto;padding:48px;font-family:var(--font-mono);font-size:12px;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.1em;">
        Checking Admin Session…
      </div>
    `;
  } else if (adminState.phase === 'setup') {
    body = `
      <div style="width:100%;max-width:780px;margin:28px auto;padding:0 18px;">
        ${renderIntegrationsPanel({ isInitialSetup: true })}
      </div>
    `;
  } else if (adminState.phase === 'auth') {
    body = `
      <div style="width:100%;max-width:460px;margin:36px auto;padding:0 18px;display:flex;flex-direction:column;gap:16px;">
        <div class="admin-panel">
          <div>
            <h2>Admin Sign In</h2>
            <div style="font-size:13px;color:var(--text-muted);margin-top:4px;">
              Sign in with your administrator email and password to manage OYE site settings and integrations.
            </div>
          </div>

          ${adminState.authError ? `<div class="auth-msg error">${esc(adminState.authError)}</div>` : ''}
          ${adminState.authNotice ? `<div class="auth-msg ok">${esc(adminState.authNotice)}</div>` : ''}

          <form id="admin-signin-form" class="auth-form">
            <div class="field-group">
              <label class="field-label">Admin Email</label>
              <input class="field-input" type="email" name="email" placeholder="you@domain.com" required autocomplete="email" />
            </div>
            <div class="field-group">
              <label class="field-label">Password</label>
              <input class="field-input" type="password" name="password" placeholder="••••••••" required autocomplete="current-password" />
            </div>
            <button type="submit" class="btn-pill primary" style="justify-content:center;padding:11px;" ${adminState.signingIn ? 'disabled' : ''}>
              ${adminState.signingIn ? 'Signing in…' : 'Sign In to Admin Console'}
            </button>
          </form>

          <div style="padding-top:10px;border-top:1px solid var(--border-subtle);display:flex;justify-content:space-between;align-items:center;">
            <span style="font-size:12px;color:var(--text-muted);">Need to change Supabase keys?</span>
            <button class="btn-pill subtle" style="padding:5px 10px;font-size:11.5px;" data-action="toggle-conn-override">
              ${adminState.showConnOverride ? 'Hide Keys' : 'Edit Connection'}
            </button>
          </div>
        </div>

        ${adminState.showConnOverride ? renderIntegrationsPanel({ isInitialSetup: false }) : ''}
      </div>
    `;
  } else if (adminState.phase === 'promote-sql') {
    const sql = getPromoteSqlForCurrentUser();
    body = `
      <div style="width:100%;max-width:580px;margin:48px auto;padding:0 18px;">
        <div class="admin-panel">
          <span class="admin-badge" style="align-self:flex-start;">Secure First-Time Admin Setup</span>
          <h2>Promote Your Account in Supabase SQL Editor</h2>
          <p style="margin:0;font-size:13.5px;color:var(--text-secondary);line-height:1.6;">
            Signed in as <strong>${esc(adminState.profile?.display_name || adminState.session?.user?.email)}</strong>.
            For security, admin ownership cannot be claimed over the public API. Run this one-line SQL statement in your Supabase <strong>SQL Editor</strong> to promote your account, then click <strong>Verify & Enter Console</strong>:
          </p>
          <pre class="code-block">${esc(sql)}</pre>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <button class="btn-pill" data-action="copy-promote-sql">Copy SQL</button>
            <button class="btn-pill primary" data-action="recheck-admin">Verify & Enter Console</button>
          </div>
        </div>
      </div>
    `;
  } else if (adminState.phase === 'forbidden') {
    body = `
      <div style="width:100%;max-width:480px;margin:48px auto;padding:0 18px;">
        <div class="admin-panel" style="text-align:center;align-items:center;">
          <span class="audit-pill err">403 · ACCESS DENIED</span>
          <h2>Administrator Role Required</h2>
          <p style="margin:0;font-size:13.5px;color:var(--text-secondary);">
            Your account (<strong>${esc(adminState.profile?.handle || adminState.session?.user?.email)}</strong>) is a standard messenger user.
            Ask an existing site administrator to promote your account, or return to the public messenger.
          </p>
          <div style="display:flex;gap:10px;">
            <a class="btn-pill primary" href="./index.html">Open Public Messenger</a>
            <button class="btn-pill" data-action="sign-out">Sign Out</button>
          </div>
        </div>
      </div>
    `;
  } else {
    body = `
      <div class="admin-shell">
        <nav class="admin-nav" aria-label="Admin Navigation">
          ${[
            { id: 'overview', label: 'Overview & Health' },
            { id: 'integrations', label: 'Integrations & Keys' },
            { id: 'site', label: 'Site Controls' },
            { id: 'accounts', label: 'Accounts & Roles' },
            { id: 'deploy', label: 'SQL & Deploy' },
          ].map((item) => `
            <button class="admin-nav-btn ${adminState.tab === item.id ? 'active' : ''}" data-action="nav" data-tab="${item.id}">
              <span>${item.label}</span>
            </button>
          `).join('')}
        </nav>
        <main class="admin-content">
          ${renderActiveTab()}
        </main>
      </div>
    `;
  }

  root.innerHTML = renderHeader() + body;

  const logoHost = root.querySelector('.admin-logo-host');
  if (logoHost) {
    logoHost.appendChild(headerLogoCtrl.el);
    headerLogoCtrl.sync();
  }

  bindEvents();
}

function bindEvents() {
  root.querySelector('#admin-integrations-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const saved = saveAdminCloudConfig({
      supabaseUrl: fd.get('supabaseUrl'),
      supabaseAnonKey: fd.get('supabaseAnonKey'),
      vapidPublic: fd.get('vapidPublic'),
      appDomain: fd.get('appDomain'),
      mobileAppId: fd.get('mobileAppId'),
    });
    resetSupabaseClient();
    toast('Supabase integration saved — testing connection…');
    adminState.auditResults = await runSiteHealthAudit();
    if (adminState.phase === 'ready') {
      try {
        await updateSiteSettings(
          { mobile_app_id: saved.mobileAppId },
          adminState.session?.user?.id
        );
      } catch {}
      render();
    } else {
      await bootAdmin();
    }
  });

  root.querySelector('#admin-signin-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    adminState.signingIn = true;
    adminState.authError = '';
    adminState.authNotice = '';
    render();
    try {
      await authService.signIn({ email: String(fd.get('email') || ''), password: String(fd.get('password') || '') });
      adminState.signingIn = false;
      await bootAdmin();
    } catch (err) {
      adminState.signingIn = false;
      adminState.authError = err?.message || 'Sign-in failed.';
      render();
    }
  });

  root.querySelector('#admin-site-settings-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      adminState.siteSettings = await updateSiteSettings(
        {
          site_name: String(fd.get('site_name') || 'OYE').trim(),
          tagline: String(fd.get('tagline') || '').trim(),
          allow_signups: fd.get('allow_signups') === 'on',
          maintenance_mode: fd.get('maintenance_mode') === 'on',
          maintenance_message: String(fd.get('maintenance_message') || '').trim(),
          default_palette: String(fd.get('default_palette') || 'obsidian'),
          default_scheme: String(fd.get('default_scheme') || 'dark'),
          default_auto_compress: Math.max(6, Number(fd.get('default_auto_compress') || 14)),
          max_upload_mb: Math.max(1, Number(fd.get('max_upload_mb') || 25)),
          push_enabled: fd.get('push_enabled') === 'on',
        },
        adminState.session?.user?.id
      );
      toast('Site settings saved & pushed live');
      render();
    } catch (err) {
      toast(err.message || 'Could not save site settings');
    }
  });

  const accFilter = root.querySelector('#admin-account-filter');
  if (accFilter) {
    accFilter.oninput = (e) => {
      adminState.accountFilter = e.target.value;
      render();
      const re = root.querySelector('#admin-account-filter');
      if (re) {
        re.focus();
        re.setSelectionRange(re.value.length, re.value.length);
      }
    };
  }

  root.onclick = async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'scheme') {
      adminState.scheme = btn.dataset.scheme;
      applyTheme(adminState.palette, adminState.scheme, true);
      render();
    } else if (action === 'nav') {
      adminState.tab = btn.dataset.tab;
      render();
    } else if (action === 'toggle-conn-override') {
      adminState.showConnOverride = !adminState.showConnOverride;
      render();
    } else if (action === 'copy-promote-sql') {
      try {
        await navigator.clipboard.writeText(getPromoteSqlForCurrentUser());
        toast('SQL copied — run it in Supabase SQL Editor, then click Verify');
      } catch {
        toast('Select and copy the SQL manually');
      }
    } else if (action === 'recheck-admin') {
      await bootAdmin();
    } else if (action === 'run-audit') {
      const form = root.querySelector('#admin-integrations-form');
      if (form) {
        const fd = new FormData(form);
        if (fd.get('supabaseUrl') && fd.get('supabaseAnonKey')) {
          saveAdminCloudConfig({
            supabaseUrl: fd.get('supabaseUrl'),
            supabaseAnonKey: fd.get('supabaseAnonKey'),
            vapidPublic: fd.get('vapidPublic'),
            appDomain: fd.get('appDomain'),
            mobileAppId: fd.get('mobileAppId'),
          });
          resetSupabaseClient();
        }
      }
      adminState.auditRunning = true;
      render();
      adminState.auditResults = await runSiteHealthAudit();
      adminState.auditRunning = false;
      render();
    } else if (action === 'download-runtime-config') {
      const form = root.querySelector('#admin-integrations-form');
      const cfg = form
        ? {
            supabaseUrl: form.querySelector('[name="supabaseUrl"]')?.value || '',
            supabaseAnonKey: form.querySelector('[name="supabaseAnonKey"]')?.value || '',
            vapidPublic: form.querySelector('[name="vapidPublic"]')?.value || '',
            appDomain: form.querySelector('[name="appDomain"]')?.value || '',
            mobileAppId: form.querySelector('[name="mobileAppId"]')?.value || 'com.oye.messenger',
          }
        : getCloudConfig();
      downloadRuntimeConfig(cfg);
    } else if (action === 'clear-origin-config') {
      clearAdminCloudConfig();
      resetSupabaseClient();
      toast('Cleared browser override config');
      await bootAdmin();
    } else if (action === 'refresh-stats') {
      await loadAdminData();
      toast('Site metrics refreshed');
      render();
    } else if (action === 'purge-ink') {
      try {
        const n = await purgeExpiredInkNow();
        await loadAdminData();
        toast(`Purged ${n} expired Vanish Ink message(s)`);
        render();
      } catch (err) {
        toast(err.message || 'Purge failed');
      }
    } else if (action === 'set-role') {
      try {
        await setAccountRole(btn.dataset.uid, btn.dataset.role);
        await loadAdminData();
        toast('Account role updated');
        render();
      } catch (err) {
        toast(err.message || 'Role update failed');
      }
    } else if (action === 'sign-out') {
      await authService.signOut();
      adminState.session = null;
      adminState.profile = null;
      toast('Signed out of Admin Console');
      await bootAdmin();
    }
  };
}

async function initAdmin() {
  await bootAdmin();
  if (isSupabaseConfigured() && !adminAuthUnsub) {
    adminAuthUnsub = await authService.onAuthStateChange(async (event) => {
      if (event === 'SIGNED_IN' && adminState.phase === 'auth') {
        await bootAdmin();
      }
    });
  }
}

initAdmin();
