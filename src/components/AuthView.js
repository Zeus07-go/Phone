import { phoneFlow } from './Tools.js';
import { BRAND_CONFIG } from '../config/brand.js';
import { authService } from '../services/authService.js';
import { store, escapeHtml } from '../state/store.js';
import { createAnimatedLogo } from './AnimatedLogo.js';

let authLogoCtrl = null;
let authTab = 'signin'; // 'signin' | 'signup' | 'magic'
let authError = '';
let authNotice = '';
let lastEmail = '';
let needsResend = false;
let submitting = false;

export function renderAuthView(container) {
  // Guard: never paint over the workspace if already authenticated
  if (store.auth.status !== 'unauthenticated') {
    container.innerHTML = '';
    return;
  }

  const scheme = store.state.prefs.scheme || 'dark';
  const site = store.siteSettings || {};
  const allowSignups = site.allow_signups !== false;
  const tagline = site.tagline || BRAND_CONFIG.tagline;

  if (!allowSignups && authTab === 'signup') {
    authTab = 'signin';
  }

  if (!authLogoCtrl) {
    authLogoCtrl = createAnimatedLogo({ variant: 'auth', scheme });
  } else {
    authLogoCtrl.setScheme(scheme);
  }

  container.innerHTML = `
    <div class="auth-screen">
      <div class="auth-topbar">
        <div class="scheme-switch" role="group" aria-label="Appearance">
          <button class="scheme-btn ${scheme === 'dark' ? 'active' : ''}" data-action="scheme" data-scheme="dark">☾ Night</button>
          <button class="scheme-btn ${scheme === 'light' ? 'active' : ''}" data-action="scheme" data-scheme="light">☀ Day</button>
        </div>
        <span class="badge-inline">Intentional acknowledgement</span>
      </div>

      <div class="auth-card">
        <div class="auth-brand-wrap">
          <div class="auth-logo-host"></div>
          <div class="auth-tagline">${escapeHtml(tagline)}</div>
        </div>

        <button class="btn-pill primary" id="phone-auth">Continue with phone · SMS</button><div class="segmented" style="width:100%;display:grid;grid-template-columns:${allowSignups ? '1fr 1fr 1fr' : '1fr 1fr'};">
          <button class="${authTab === 'signin' ? 'active' : ''}" data-action="tab" data-tab="signin">Sign In</button>
          ${allowSignups ? `<button class="${authTab === 'signup' ? 'active' : ''}" data-action="tab" data-tab="signup">Create Account</button>` : ''}
          <button class="${authTab === 'magic' ? 'active' : ''}" data-action="tab" data-tab="magic">Magic Link</button>
        </div>

        ${
          authError
            ? `
          <div class="auth-msg error">
            <div>${escapeHtml(authError)}</div>
            ${
              needsResend && lastEmail
                ? `
              <button type="button" class="btn-pill subtle" style="margin-top:8px;padding:5px 10px;font-size:11.5px;" data-action="resend-confirm">
                Resend Confirmation Email
              </button>
            `
                : ''
            }
          </div>
        `
            : ''
        }
        ${authNotice ? `<div class="auth-msg ok">${escapeHtml(authNotice)}</div>` : ''}

        ${
          authTab === 'signin'
            ? `
          <form id="auth-signin-form" class="auth-form">
            <div class="field-group">
              <label class="field-label">Email</label>
              <input class="field-input" type="email" name="email" placeholder="you@domain.com" value="${escapeHtml(lastEmail)}" required autocomplete="email" />
            </div>
            <div class="field-group">
              <label class="field-label">Password</label>
              <input class="field-input" type="password" name="password" placeholder="••••••••" required autocomplete="current-password" />
            </div>
            <button type="submit" class="btn-pill primary" style="justify-content:center;padding:11px;" ${submitting ? 'disabled' : ''}>
              ${submitting ? 'Signing in…' : 'Sign In'}
            </button>
          </form>
        `
            : ''
        }

        ${
          authTab === 'signup' && allowSignups
            ? `
          <form id="auth-signup-form" class="auth-form">
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
              <div class="field-group">
                <label class="field-label">Display Name</label>
                <input class="field-input" type="text" name="displayName" placeholder="Your name" required />
              </div>
              <div class="field-group">
                <label class="field-label">Unique @handle</label>
                <input class="field-input" type="text" name="handle" placeholder="@handle" required />
              </div>
            </div>
            <div class="field-group">
              <label class="field-label">Email</label>
              <input class="field-input" type="email" name="email" placeholder="you@domain.com" value="${escapeHtml(lastEmail)}" required autocomplete="email" />
            </div>
            <div class="field-group">
              <label class="field-label">Password (min 6 chars)</label>
              <input class="field-input" type="password" name="password" minlength="6" placeholder="••••••••" required autocomplete="new-password" />
            </div>
            <button type="submit" class="btn-pill primary" style="justify-content:center;padding:11px;" ${submitting ? 'disabled' : ''}>
              ${submitting ? 'Creating account…' : 'Create Account'}
            </button>
          </form>
        `
            : ''
        }

        ${
          authTab === 'magic'
            ? `
          <form id="auth-magic-form" class="auth-form">
            <div class="field-group">
              <label class="field-label">Email Address</label>
              <input class="field-input" type="email" name="email" placeholder="you@domain.com" value="${escapeHtml(lastEmail)}" required autocomplete="email" />
            </div>
            <button type="submit" class="btn-pill primary" style="justify-content:center;padding:11px;" ${submitting ? 'disabled' : ''}>
              ${submitting ? 'Sending link…' : 'Send Sign-In Link'}
            </button>
          </form>
        `
            : ''
        }

        ${
          !allowSignups
            ? `
          <div style="font-size:12px;color:var(--text-muted);text-align:center;">
            New registrations are currently paused by the site administrator.
          </div>
        `
            : ''
        }
      </div>
    </div>
  `;

  const host = container.querySelector('.auth-logo-host');
  if (host) {
    host.appendChild(authLogoCtrl.el);
    authLogoCtrl.sync();
  }

  container.querySelector('#phone-auth').onclick = () => phoneFlow('login');
  container.querySelector('#auth-signin-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    lastEmail = String(fd.get('email') || '').trim();
    const password = String(fd.get('password') || '');
    submitting = true;
    authError = '';
    authNotice = '';
    needsResend = false;
    renderAuthView(container);
    try {
      const data = await authService.signIn({ email: lastEmail, password });
      submitting = false;
      if (data?.session) {
        await store.handleAuthSuccess(data.session);
        return;
      }
      authError = 'Sign-in did not return an active session. Please check your email confirmation status.';
      renderAuthView(container);
    } catch (err) {
      submitting = false;
      const msg = err?.message || 'Sign-in failed.';
      authError = msg;
      needsResend = /not confirmed/i.test(msg);
      renderAuthView(container);
    }
  });

  container.querySelector('#auth-signup-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    lastEmail = String(fd.get('email') || '').trim();
    submitting = true;
    authError = '';
    authNotice = '';
    needsResend = false;
    renderAuthView(container);
    try {
      const res = await authService.signUp({
        email: lastEmail,
        password: String(fd.get('password') || ''),
        displayName: String(fd.get('displayName') || ''),
        handle: String(fd.get('handle') || ''),
      });
      submitting = false;
      if (res?.session) {
        await store.handleAuthSuccess(res.session);
        return;
      }
      authNotice = 'Account created! Open the confirmation email from Supabase, then sign in below.';
      authTab = 'signin';
      renderAuthView(container);
    } catch (err) {
      submitting = false;
      authError = err?.message || 'Could not create account.';
      renderAuthView(container);
    }
  });

  container.querySelector('#auth-magic-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    lastEmail = String(fd.get('email') || '').trim();
    submitting = true;
    authError = '';
    authNotice = '';
    needsResend = false;
    renderAuthView(container);
    try {
      await authService.sendMagicLink(lastEmail);
      submitting = false;
      authNotice = 'Sign-in link sent! Open it on this device to enter OYE.';
      renderAuthView(container);
    } catch (err) {
      submitting = false;
      authError = err?.message || 'Could not send sign-in link.';
      renderAuthView(container);
    }
  });

  container.onclick = async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'tab') {
      authTab = btn.dataset.tab;
      authError = '';
      authNotice = '';
      needsResend = false;
      renderAuthView(container);
    } else if (action === 'scheme') {
      store.setScheme(btn.dataset.scheme);
    } else if (action === 'resend-confirm' && lastEmail) {
      try {
        await authService.resendConfirmation(lastEmail);
        authError = '';
        needsResend = false;
        authNotice = `Confirmation email resent to ${lastEmail}.`;
      } catch (err) {
        authError = err?.message || 'Could not resend confirmation email.';
      }
      renderAuthView(container);
    }
  };
}
