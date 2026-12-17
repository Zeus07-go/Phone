import { requests } from './Requests.js';
import { security } from './Security.js';
import { history } from '../services/calls.js';
import { phoneFlow, dialog } from './Tools.js';
import { getSupabaseClient } from '../services/supabaseClient.js';
import { PALETTES } from '../config/themes.js';
import { nativeBridge } from '../services/nativeBridge.js';
import { store, escapeHtml } from '../state/store.js';
import { playSplashLoader } from './SplashLoader.js';

export function renderSettingsView(container) {
  const { state, ui } = store;

  container.innerHTML = `
    <div class="chat-header">
      <div class="chat-header-left">
        <button class="btn-icon" data-action="back-chat" title="Back to conversations">←</button>
        <div>
          <div class="chat-title">Preferences & Account</div>
          <div class="chat-subtitle">Profile, atmospheres, sensory cues & hands-free rules</div>
        </div>
      </div>
      <div class="chat-header-actions">
        <button class="btn-pill subtle" data-action="refresh-cloud">Sync Now</button>
        <button class="btn-pill" style="color:var(--danger);" data-action="sign-out">Sign Out</button>
      </div>
    </div>

    <div class="settings-stage">
      <!-- 1. Account Summary -->
      <section class="settings-card">
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;">
          <div style="display:flex;align-items:center;gap:12px;">
            <span class="avatar color-live" style="background:${escapeHtml(state.user.avatarColor)};">${escapeHtml(state.user.initials)}</span>
            <div>
              <div style="font-family:var(--font-display);font-weight:700;font-size:15px;">
                ${escapeHtml(state.user.name)} <span class="font-mono" style="font-size:12px;color:var(--text-muted);">${escapeHtml(state.user.handle)}</span>
              </div>
              <div style="font-size:12.5px;color:var(--text-muted);">
                ${escapeHtml(state.user.email)}
              </div>
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${ui.canInstallPwa ? `<button class="btn-pill primary" data-action="install-pwa">Install App</button>` : ''}
            <button class="btn-pill subtle" data-action="open-driving-rules">Driving Auto-TTS Rules</button>
            <button class="btn-pill subtle" data-action="replay-splash">Replay Splash</button>
          </div>
        </div>
      </section>

      <section class="settings-card"><h3>Account, privacy & devices</h3>
      <p>${store.auth.user?.phone_confirmed_at ? 'Verified mobile ending ' + escapeHtml(store.auth.user.phone?.slice(-4)) : 'No verified mobile'} · Numbers are private.</p>
      <div class="tool-row"><button id="change">Verify or change mobile</button><button id="lookup">Find by phone</button><button id="requests">Contact requests</button>
      <button id="security">Devices & backup</button><button id="window">Schedule mode</button><button id="push">Enable notifications</button><button id="off">Disable notifications</button><button id="digest">Focus digest</button><button id="parked">Parked messages</button><button id="history">Calls</button></div>
      ${[
        ['discoverable', 'Allow verified people with my number to find my handle'],
        ['noCalls', 'Block new incoming calls'],
        [
          'cloudAI',
          'External AI · analyze recent conversation excerpts and room goals with primary and fallback providers. Requires everyone’s consent. Saved summaries are shared.',
        ],
      ]
        .map(
          ([key, title]) =>
            `<label><input type="checkbox" data-pref="${key}" ${state.prefs[key] ? 'checked' : ''}> ${title}</label>`,
        )
        .join('')}
      <p>New messages use signed OpenPGP. Older messages are marked Legacy. Compare fingerprints under Search & info. Speech services may process audio remotely.</p>
      </section>
      <!-- 2. Atmosphere Themes (6 Palettes x Night / Day = 12 States) -->
      <section class="settings-card">
        <div>
          <h3>Atmosphere Themes (12 States)</h3>
          <div style="font-size:12.5px;color:var(--text-muted);margin-top:2px;">Switch freely between all 6 curated palettes in Night or Day mode.</div>
        </div>

        <div class="palette-swatch-grid">
          ${PALETTES.map((p) => {
            const dots = state.prefs.scheme === 'dark' ? p.darkSwatches : p.lightSwatches;
            return `
              <button class="palette-chip ${state.prefs.palette === p.id ? 'active' : ''}" data-action="pick-palette" data-id="${p.id}">
                <div class="swatch-dots">
                  ${dots.map((hex) => `<span style="background:${hex}"></span>`).join('')}
                </div>
                <div style="font-family:var(--font-display);font-weight:600;font-size:13px;">
                  ${escapeHtml(state.prefs.scheme === 'dark' ? p.name : p.dayName)}
                </div>
                <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(p.vibe)}</div>
              </button>
            `;
          }).join('')}
        </div>

        <div style="display:flex;gap:16px;flex-wrap:wrap;padding-top:6px;">
          <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
            <input type="checkbox" id="pref-grain" ${state.prefs.grain ? 'checked' : ''} />
            2% Analog Film Grain
          </label>
          <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
            <input type="checkbox" id="pref-audio" ${state.prefs.tactileAudio !== false ? 'checked' : ''} />
            Tactile UI & OYE Latch Audio
          </label>
        </div>
      </section>

      <!-- 3. Profile Editor -->
      <form class="settings-card" id="profile-form" style="max-width:540px;">
        <h3>Your Profile</h3>
        <div class="field-group">
          <label class="field-label">Display Name</label>
          <input class="field-input" name="name" value="${escapeHtml(state.user.name)}" required />
        </div>
        <div class="field-group">
          <label class="field-label">Unique @handle</label>
          <input class="field-input" name="handle" value="${escapeHtml(state.user.handle)}" required />
        </div>
        <div class="field-group">
          <label class="field-label">Avatar Accent</label>
          <input type="color" name="avatarColor" value="${escapeHtml(state.user.avatarColor)}" style="width:48px;height:32px;border:none;background:none;cursor:pointer;" />
        </div>
        <button type="submit" class="btn-pill primary" style="align-self:flex-start;">Save Profile</button>
      </form>
    </div>
  `;

  container.querySelector('#pref-grain')?.addEventListener('change', (e) => store.setGrain(e.target.checked));
  container
    .querySelector('#pref-audio')
    ?.addEventListener('change', (e) => store.setTactileAudio(e.target.checked));

  container.querySelector('#profile-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    store.updateProfile({
      name: fd.get('name'),
      handle: fd.get('handle'),
      avatarColor: fd.get('avatarColor'),
    });
  });

  container.querySelector('#security').onclick = security;
  container.querySelector('#window').onclick = async () => {
    const sb = await getSupabaseClient();
    const { data: w, error } = await sb.from('mode_windows').select().maybeSingle();
    if (error) return store.toast('Unable to load schedule');
    const d = dialog(
      'Mode schedule',
      w
        ? `<p>${escapeHtml(w.mode)} · ${new Date(w.starts).toLocaleString()} to ${new Date(w.ends).toLocaleString()}</p><button class="btn-pill" id="clear">Cancel schedule</button>`
        : `<form class="auth-form">
    <select name="mode" class="field-select"><option value="deep">Deep Work</option><option value="class">In Class</option><option value="driving">Driving · read aloud</option>${state.customModes.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)}</option>`).join('')}</select>
    <label>Starts<input type="datetime-local" class="field-input" name="starts" required></label>
    <label>Ends<input type="datetime-local" class="field-input" name="ends" required></label>
    <label>Repeat<select name="repeat" class="field-select"><option value="">Once</option><option value="1">Daily</option><option value="7">Weekly</option></select></label><p> Schedule uses ${Intl.DateTimeFormat().resolvedOptions().timeZone}. Returns to Open if still in this mode at the end.</p>
    <button class="btn-pill primary">Schedule</button></form>`,
    );
    if (w)
      d.querySelector('#clear').onclick = async () => {
        const { error } = await sb.from('mode_windows').delete().eq('user_id', state.user.id);
        d.close();
        if (error) return store.toast('Cancellation failed');
        if (w.activated && w.mode === state.activeMode) store.setMode('open');
      };
    else
      d.querySelector('form').onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const starts = new Date(fd.get('starts')),
          ends = new Date(fd.get('ends'));
        const out = d.querySelector('[role=status]');
        if (!(ends > starts && ends > Date.now())) return (out.textContent = 'Select a later end time.');
        const { error } = await sb.from('mode_windows').insert({
          user_id: state.user.id,
          mode: fd.get('mode'),
          repeat_days: Number(fd.get('repeat')) || null,
          zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          starts: starts.toISOString(),
          ends: ends.toISOString(),
        });
        if (error) return (out.textContent = 'Could not save the schedule');
        d.close();
        store.toast('Mode scheduled');
      };
  };
  container.querySelector('#digest').onclick = () => store.openModal('digest');
  for (const k of ['push', 'off'])
    container.querySelector('#' + k).onclick = async () => {
      try {
        if (k === 'push') {
          if (!store.siteSettings.push_enabled) return store.toast('Push disabled by site operator');
          await nativeBridge.registerPushToken(state.user.id);
        } else await nativeBridge.unregister(state.user.id);
        store.toast(k === 'push' ? 'Notifications enabled' : 'Notifications disabled');
      } catch {
        store.toast('Check notification permission and service setup');
      }
    };
  container.querySelector('#history').onclick = history;
  for (const k of ['change', 'lookup']) container.querySelector('#' + k).onclick = () => phoneFlow(k);
  container.querySelector('#requests').onclick = requests;
  container.querySelector('#parked').onclick = () => store.openModal('parked-drops');
  container.querySelectorAll('[data-pref]').forEach(
    (el) =>
      (el.onchange = () => {
        state.prefs[el.dataset.pref] = el.checked;
        store._syncProfileCloud();
      }),
  );
  container.onclick = async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'back-chat') {
      store.ui.activeView = 'chat';
      store.emit();
    } else if (action === 'pick-palette') {
      store.setPalette(btn.dataset.id);
    } else if (action === 'sign-out') {
      await store.signOut();
    } else if (action === 'refresh-cloud') {
      await store.refreshCloudWorkspace();
      store.toast('Conversations synced');
    } else if (action === 'install-pwa') {
      await nativeBridge.promptPwaInstall();
    } else if (action === 'open-driving-rules') {
      store.openModal('driving-rules');
    } else if (action === 'replay-splash') {
      playSplashLoader();
    }
  };
}
