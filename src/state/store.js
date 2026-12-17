import { restorePark, localDrop, queueDrop } from '../services/parkQueue.js';
import * as vault from '../services/vault.js';
import { resetSearch, updateSearch } from '../services/search.js';
window.addEventListener('oye-logout', resetSearch);
import { scheduleInsights } from '../services/intelligence.js';
import { decodeMessage } from '../services/storageAdapter.js';
import { forgetMedia, wrap, unwrap, refs, payload } from '../services/vault.js';
import { getSupabaseClient } from '../services/supabaseClient.js';
import { restore, enqueue, flush } from '../services/outbox.js';
import { route } from '../services/rules.js';
import { applyTheme } from '../config/themes.js';
import { isSupabaseConfigured } from '../config/env.js';
import { getSignedStorageUrl } from '../services/supabaseClient.js';
import { authService } from '../services/authService.js';
import { fetchSiteSettings, DEFAULT_SITE_SETTINGS } from '../services/siteSettingsService.js';
import { storageAdapter, mapMessageRow } from '../services/storageAdapter.js';
import { nativeBridge } from '../services/nativeBridge.js';
import { audioEngine } from '../services/audioEngine.js';
import { speechService } from '../services/speechService.js';
import { generateAdaptiveSummary, detectAutoFoldCandidate } from '../services/compressionEngine.js';

const DAY_MS = 24 * 3600 * 1000;

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatRelativeDate(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 60 * 1000) return 'now';
  if (diff < 3600 * 1000) return `${Math.floor(diff / 60000)}m`;
  if (diff < DAY_MS) return formatTime(ts);
  const days = Math.floor(diff / DAY_MS);
  if (days < 30) return `${days}d`;
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function isSpaceDormant(space) {
  if (!space || space.kind === 'direct' || space.kind === 'finite') return false;
  const days = space.dormantAfterDays || 14;
  return Date.now() - (space.lastActivityAt || 0) >= days * DAY_MS;
}

function createEmptyWorkspace(siteSettings = DEFAULT_SITE_SETTINGS) {
  return {
    user: {
      id: null,
      email: '',
      role: 'user',
      name: '',
      handle: '',
      avatarColor: '#B85C32',
      initials: 'OY',
    },
    spaces: [],
    messages: {},
    ribbons: {},
    parkedDrops: [],
    focusDigest: [],
    customModes: [],
    activeMode: 'open',
    drivingRules: { scope: 'all', autoBluetooth: true, smartFilter: true, voiceLoop: true },
    prefs: {
      palette: siteSettings.default_palette || 'obsidian',
      scheme: siteSettings.default_scheme || 'dark',
      grain: true,
      tactileAudio: true,
    },
  };
}

class OyeStore {
  constructor() {
    this.siteSettings = { ...DEFAULT_SITE_SETTINGS };
    this.state = createEmptyWorkspace(this.siteSettings);

    this.auth = {
      status: isSupabaseConfigured() ? 'booting' : 'unconfigured', // 'unconfigured' | 'maintenance' | 'booting' | 'unauthenticated' | 'authenticated'
      session: null,
      user: null,
      hydrating: false,
      pendingRoomCode: null,
    };

    this.ui = {
      activeZone: 'direct',
      activeView: 'chat',
      activeSpaceId: null,
      spaceTab: 'stream',
      shelfFilter: 'all',
      searchQuery: '',
      catchUpOpen: true,
      vaultOpen: false,
      modeMenuOpen: false,
      paletteMenuOpen: false,
      foldSelectMode: false,
      selectedMsgIds: new Set(),
      openThreadMsgIds: new Set(),
      speakingMsgId: null,
      drivingMinimized: false,
      mobileView: 'inbox',
      modal: null,
      toasts: [],
      dissolvingIds: new Set(),
      canInstallPwa: false,
    };

    this.listeners = new Set();
    this._sweeperTimer = null;
    this._authUnsub = null;
    this._enteringSession = false;

    applyTheme(this.state.prefs.palette, this.state.prefs.scheme, this.state.prefs.grain);
    audioEngine.setEnabled(this.state.prefs.tactileAudio !== false);
    this._syncFocusShieldDom();

    speechService.onSpeakingChange = (id) => {
      this.ui.speakingMsgId = id;
      this.emit();
    };
  }

  isCloudAuthenticated() {
    return this.auth.status === 'authenticated' && Boolean(this.auth.user?.id);
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    updateSearch(this.state, vault);
    scheduleInsights(this);
    for (const fn of this.listeners) fn(this.state, this.ui, this.auth, this.siteSettings);
  }

  async startBackgroundEngines() {
    const params = new URLSearchParams(window.location.search);
    const roomCode = params.get('room');
    if (roomCode) {
      this.auth.pendingRoomCode = roomCode;
      window.history.replaceState({}, '', window.location.pathname);
    }

    nativeBridge.init({
      onDeepLinkRoom: (code) => {
        if (this.isCloudAuthenticated()) this.joinFiniteRoomByCode(code);
        else this.auth.pendingRoomCode = code;
      },
      onInstallReady: (ready) => {
        this.ui.canInstallPwa = Boolean(ready);
        this.emit();
      },
    });

    if (!isSupabaseConfigured()) {
      this.auth.status = 'unconfigured';
      this.emit();
      return;
    }

    if (!this._sweeperTimer) {
      this._sweeperTimer = setInterval(() => {
        if (!this.isCloudAuthenticated()) return;
        this._sweepExpiredInkedMessages();
        flush(this);
      }, 4000);
    }
    window.addEventListener('oye-headset', () => {
      if (this.isCloudAuthenticated() && this.state.drivingRules.headset) this.setMode('driving');
    });
    let syncTabs;
    window.addEventListener('storage', (e) => {
      if (!this.isCloudAuthenticated() || !e.key) return;
      const id = this.state.user.id;
      if (!e.key.startsWith('oye.pending.' + id + '.') && !e.key.startsWith('oye.park.' + id + '.')) return;
      clearTimeout(syncTabs);
      syncTabs = setTimeout(() => this.refreshCloudWorkspace(), 450);
    });
    window.addEventListener('online', () => {
      flush(this);
      this.refreshCloudWorkspace();
    });
    setInterval(async () => {
      if (!this.isCloudAuthenticated() || this.auth.hydrating || this.syncing || document.hidden) return;
      const uid = this.state.user.id,
        sb = await getSupabaseClient();
      const device = vault.current();
      if (device) {
        const res = await sb.from('devices').select('status').eq('fp', device.fp).maybeSingle();
        if (!res.error && res.data?.status === 'revoked' && device === vault.current()) {
          resetSearch();
          await this._leaveCloudSession();
          await sb.auth.signOut({ scope: 'local' });
          return;
        }
      }
      const { data: p } = await sb.rpc('my_settings');
      if (!p || p.id !== uid || uid !== this.state.user.id || this.syncing) return;
      if (p.active_mode && p.active_mode !== this.state.activeMode) this.setMode(p.active_mode, false);
    }, 15000);
    await this.bootProductionApp();
  }

  async bootProductionApp() {
    this.auth.status = 'booting';
    this.emit();

    try {
      this.siteSettings = await fetchSiteSettings();
      if (this.siteSettings.site_name) {
        document.title = `${this.siteSettings.site_name} — ${this.siteSettings.tagline || 'Messaging With Boundaries'}`;
      }

      try {
        const savedPrefs = JSON.parse(localStorage.getItem('oye_v1_prefs') || 'null');
        if (!savedPrefs) {
          this.state.prefs.palette = this.siteSettings.default_palette || 'obsidian';
          this.state.prefs.scheme = this.siteSettings.default_scheme || 'dark';
          applyTheme(this.state.prefs.palette, this.state.prefs.scheme, this.state.prefs.grain);
        }
      } catch {}

      if (this.siteSettings.maintenance_mode) {
        this.auth.status = 'maintenance';
        this.emit();
        return;
      }

      if (this._authUnsub) {
        this._authUnsub();
        this._authUnsub = null;
      }
      this._enteringSession = false;

      this._authUnsub = await authService.onAuthStateChange(async (event, session) => {
        if ((event === 'SIGNED_IN' || event === 'INITIAL_SESSION') && session?.user) {
          await this.handleAuthSuccess(session);
        } else if (event === 'SIGNED_OUT') {
          await this._leaveCloudSession();
        }
      });

      const session = await authService.getSession();
      if (session?.user) {
        await this.handleAuthSuccess(session);
      } else {
        this.auth.status = 'unauthenticated';
        this.emit();
      }
    } catch (err) {
      console.error('[OYE] Boot failed:', err);
      this.auth.status = 'unauthenticated';
      this.emit();
      this.toast('Could not reach backend. Check internet or Supabase configuration in /admin.html.');
    }
  }

  async handleAuthSuccess(session) {
    if (!session?.user) return;
    if (this._enteringSession) return;
    if (this.auth.status === 'authenticated' && this.auth.user?.id === session.user.id) {
      this.auth.session = session;
      return;
    }
    this._enteringSession = true;
    try {
      await this._enterCloudSession(session);
    } finally {
      this._enteringSession = false;
    }
  }

  async _enterCloudSession(session) {
    this.auth.session = session;
    this.auth.user = session.user;
    this.auth.hydrating = true;
    this.auth.status = 'authenticated';
    storageAdapter.setCloudSession(session.user.id);
    this.emit();

    try {
      const hydrated = await storageAdapter.hydrateFromSupabase(session.user, this.siteSettings);
      if (!this.auth.user || this.auth.user.id !== session.user.id) return;
      if (hydrated && hydrated.user.id === this.auth.user?.id) {
        this.state = hydrated;
        const keepActive = this.state.spaces.some((s) => s.id === this.ui.activeSpaceId);
        if (!keepActive) {
          this.ui.activeSpaceId = this.state.spaces[0]?.id || null;
        }
        applyTheme(this.state.prefs.palette, this.state.prefs.scheme, this.state.prefs.grain);
        audioEngine.setEnabled(this.state.prefs.tactileAudio !== false);
        this._syncFocusShieldDom();
      }

      await this._attachCloudRealtime();

      await restore(this);
      restorePark(this);
      vault.pruneVault(this.state).catch(() => {});
      flush(this);

      if (this.auth.pendingRoomCode) {
        const code = this.auth.pendingRoomCode;
        this.auth.pendingRoomCode = null;
        await this.joinFiniteRoomByCode(code);
      }
    } catch (err) {
      console.error('[OYE] Session load failed:', err);
      this.toast('Failed to load workspace data. Please refresh or contact the site administrator.');
    } finally {
      this.auth.hydrating = false;
      this.emit();
    }
  }

  async refreshCloudWorkspace() {
    const version = (this.refreshVersion = (this.refreshVersion || 0) + 1);

    if (!this.isCloudAuthenticated()) return;
    const hydrated = await storageAdapter.hydrateFromSupabase(this.auth.user, this.siteSettings).catch(() => {
      this.toast('Sync interrupted');
      return null;
    });
    if (version !== this.refreshVersion) return;
    if (hydrated && hydrated.user.id === this.auth.user?.id) {
      const prevExpanded = Object.fromEntries(
        Object.entries(this.state.ribbons).map(([id, r]) => [id, r.expanded]),
      );
      this.state = hydrated;
      await restore(this);
      restorePark(this);
      vault.pruneVault(this.state).catch(() => {});
      for (const [id, exp] of Object.entries(prevExpanded)) {
        if (this.state.ribbons[id]) this.state.ribbons[id].expanded = exp;
      }
      if (!this.state.spaces.some((s) => s.id === this.ui.activeSpaceId)) {
        this.ui.activeSpaceId = this.state.spaces[0]?.id || null;
      }
      this.emit();
    }
  }

  async _attachCloudRealtime() {
    await storageAdapter.subscribeSupabaseRealtime({
      onReady: () => this.refreshCloudWorkspace().catch(() => this.toast('Sync interrupted')),
      onParkChange: () => this.refreshCloudWorkspace(),
      onDeviceChanged: (r) => {
        const v = vault.current();
        if (!v || r.fp !== v.fp || r.status === v.status) return;
        v.status = r.status;
        if (v.status === 'revoked') {
          resetSearch();
          this._leaveCloudSession()
            .then(() => getSupabaseClient())
            .then((sb) => sb.auth.signOut({ scope: 'local' }));
          return;
        }
        this.refreshCloudWorkspace();
      },
      onNewDevice: (r) => {
        if (r?.owner === this.state.user.id && r.status === 'pending')
          this.toast('New encryption device awaiting approval. Check Settings → Devices & backup.');
      },
      onRequest: (r) => {
        if (r?.recipient === this.state.user.id && this.state.activeMode === 'open')
          this.toast('New contact request in Settings');
      },
      onPreference: async (r) => {
        if (r.user_id !== this.state.user.id) return;
        const sb = await getSupabaseClient();
        const { data } = await sb.rpc('my_spaces').eq('space_id', r.space_id).maybeSingle();
        const sp = this.getSpace(r.space_id);
        if (data && sp) {
          Object.assign(sp, { membership: data, pinned: data.pinned, muted: data.muted });
          this.state.focusDigest = this.state.focusDigest.filter(
            (m) => m.spaceId !== sp.id || m.createdAt > Date.parse(data.caught_up),
          );
          this.emit();
        }
      },
      onMessageInsert: async (row) => {
        if (!row?.id || !row?.space_id) return;
        const fromSelf = String(row.sender_id) === String(this.state.user.id);
        const msg = mapMessageRow(await decodeMessage(row));
        if (!row.cipher_version) {
          if (msg.voiceStoragePath) {
            const url = await getSignedStorageUrl('oye-voice', msg.voiceStoragePath);
            if (url) msg.voiceUrl = url;
          }
          for (const att of msg.attachments) {
            if (att.storagePath) {
              const url = await getSignedStorageUrl(att.storageBucket || 'oye-media', att.storagePath);
              if (url) att.url = url;
            }
          }
        }
        this._ingestIncomingMessage(msg, fromSelf);
      },

      onMessageUpdate: async (row) => {
        if (!row?.id || !row?.space_id) return;
        const list = this.state.messages[row.space_id] || [];
        const existing = list.find((m) => m.id === row.id);
        if (!existing) return;
        if (row.edited_at) {
          const decoded = await decodeMessage(row);
          existing.text = decoded.body;
          existing.locked = decoded.locked;
        }
        existing.edited = !!row.edited_at;
        existing.acknowledgedBy = row.acknowledged_by || [];
        const wasStamped = existing.stamped;
        existing.stamped = Boolean(row.stamped);
        existing.stampedAt = row.stamped_at ? new Date(row.stamped_at).getTime() : null;
        existing.ribbonId = row.ribbon_id || null;
        if (row.ink_mode) {
          existing.inked = {
            mode: row.ink_mode,
            label: row.ink_label || existing.inked?.label || 'Inked',
            durationMs: Number(row.ink_duration_ms || existing.inked?.durationMs || 0),
            expiresAt: row.expires_at ? new Date(row.expires_at).getTime() : null,
          };
        }
        if (!wasStamped && existing.stamped && String(existing.senderId) === String(this.state.user.id)) {
          audioEngine.playTick(880);
        }
        this.emit();
      },

      onMessageDelete: (oldRow) => {
        if (!oldRow?.id) return;
        const sid = oldRow.space_id;
        const spacesToCheck = sid ? [sid] : Object.keys(this.state.messages);
        for (const s of spacesToCheck) {
          const list = this.state.messages[s] || [];
          if (list.some((m) => m.id === oldRow.id)) {
            forgetMedia(list.find((m) => m.id === oldRow.id));
            this.ui.dissolvingIds.add(oldRow.id);
            this.emit();
            setTimeout(() => {
              this.state.messages[s] = (this.state.messages[s] || []).filter((m) => m.id !== oldRow.id);
              this.ui.dissolvingIds.delete(oldRow.id);
              this.emit();
            }, 460);
          }
        }
      },

      onRibbonChange: () => this.refreshCloudWorkspace(),
      onThreadInsert: async (row) => {
        if (!row?.id || !row?.message_id) return;
        const list = this.state.messages[row.space_id] || [];
        const msg = list.find((m) => m.id === row.message_id);
        if (!msg) return;
        if (!msg.threads) msg.threads = [];
        if (msg.threads.some((t) => t.id === row.id)) return;
        msg.threads.push({
          id: row.id,
          senderId: row.sender_id,
          senderName: row.sender_name,
          text: row.cipher_version
            ? await unwrap(row.space_id, row.id, 'reply/' + row.message_id, row.sender_id, row.body).catch(
                () => 'Unavailable',
              )
            : row.body,
          createdAt: new Date(row.created_at).getTime(),
        });
        this.emit();
      },

      onSpaceUpdate: (row) => {
        if (!row?.id) return;
        const sp = this.getSpace(row.id);
        if (!sp) return;
        if (row.last_activity_at) sp.lastActivityAt = new Date(row.last_activity_at).getTime();
        sp.dissolved = Boolean(row.dissolved);
        sp.goal = row.goal;
        sp.expiresAt = Date.parse(row.expires_at) || null;
        if (row.receipt_json) sp.receipt = row.receipt_json;
        this.emit();
      },

      onMembershipInsert: (row) => {
        if (row?.user_id === this.auth.user?.id && !this.getSpace(row.space_id)) {
          this.refreshCloudWorkspace();
        }
      },

      onSiteSettingsUpdate: (row) => {
        if (!row) return;
        this.siteSettings = { ...this.siteSettings, ...row };
        if (this.siteSettings.maintenance_mode) {
          this.auth.status = 'maintenance';
        }
        this.emit();
      },
    });
  }

  async _leaveCloudSession() {
    window.dispatchEvent(new Event('oye-logout'));
    speechService.stopSpeaking();
    speechService.stopDictation();
    this.ui.toasts = [];
    this.ui.stopReading = false;
    speechService.lastId = null;
    await storageAdapter.unsubscribeSupabaseRealtime();
    storageAdapter.setCloudSession(null);
    this.auth.session = null;
    this.auth.user = null;
    this.state = createEmptyWorkspace(this.siteSettings);
    this.ui.activeSpaceId = null;
    this.ui.activeView = 'chat';
    this.ui.modal = null;
    this.auth.status = 'unauthenticated';
    this.emit();
  }

  async signOut() {
    try {
      await nativeBridge.unregister(this.state.user.id);
    } catch {
      this.toast('Unable to revoke push subscription');
    }
    try {
      await authService.signOut();
    } catch {
      return this.toast('Sign out failed. Reconnect and retry.');
    }
    await this._leaveCloudSession();
    this.toast('Signed out');
  }

  toast(message, { type = 'info', duration = 3400 } = {}) {
    const id = 't_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    this.ui.toasts.push({ id, message, type });
    this.emit();
    setTimeout(() => {
      this.ui.toasts = this.ui.toasts.filter((t) => t.id !== id);
      this.emit();
    }, duration);
  }

  _syncProfileCloud() {
    if (!this.isCloudAuthenticated()) return;
    const { user, activeMode, drivingRules, prefs } = structuredClone({
      user: this.state.user,
      activeMode: this.state.activeMode,
      drivingRules: this.state.drivingRules,
      prefs: this.state.prefs,
    });
    const pending = (this.syncing || Promise.resolve())
      .then(() => storageAdapter.syncProfileToCloud(user, activeMode, drivingRules, prefs))
      .catch(async () => {
        if (this.state.user.id !== user.id) return;
        this.toast('Could not save settings. Check connection or handle.');
        try {
          await this.refreshCloudWorkspace();
        } catch {}
      })
      .finally(() => {
        if (this.syncing === pending) this.syncing = null;
      });
    this.syncing = pending;
    return pending;
  }

  setPalette(paletteId) {
    this.state.prefs.palette = paletteId;
    applyTheme(this.state.prefs.palette, this.state.prefs.scheme, this.state.prefs.grain);
    audioEngine.playTick(720);
    this._syncProfileCloud();
    this.emit();
  }

  setScheme(scheme) {
    this.state.prefs.scheme = scheme;
    applyTheme(this.state.prefs.palette, this.state.prefs.scheme, this.state.prefs.grain);
    audioEngine.playTick(scheme === 'dark' ? 540 : 820);
    this._syncProfileCloud();
    this.emit();
  }

  setGrain(enabled) {
    this.state.prefs.grain = Boolean(enabled);
    applyTheme(this.state.prefs.palette, this.state.prefs.scheme, this.state.prefs.grain);
    this._syncProfileCloud();
    this.emit();
  }

  setTactileAudio(enabled) {
    this.state.prefs.tactileAudio = Boolean(enabled);
    audioEngine.setEnabled(this.state.prefs.tactileAudio);
    if (enabled) audioEngine.playTick(760);
    this._syncProfileCloud();
    this.emit();
  }

  updateProfile({ name, handle, avatarColor }) {
    if (name) {
      this.state.user.name = name.trim();
      this.state.user.initials = name.trim().slice(0, 2).toUpperCase();
    }
    if (handle) {
      const clean = handle.trim();
      this.state.user.handle = clean.startsWith('@') ? clean : '@' + clean;
    }
    if (avatarColor) this.state.user.avatarColor = avatarColor;
    this._syncProfileCloud();
    this.emit();
  }

  getActiveModeObject() {
    const builtIn = {
      open: {
        id: 'open',
        name: 'Open',
        glyph: 'OPEN',
        autoTts: false,
        desaturate: false,
        batchDigest: false,
        allowLatch: true,
      },
      driving: {
        id: 'driving',
        name: 'Driving',
        glyph: 'DRV',
        autoTts: true,
        desaturate: false,
        batchDigest: false,
        allowLatch: true,
      },
      class: {
        id: 'class',
        name: 'In Class',
        glyph: 'CLS',
        autoTts: false,
        desaturate: true,
        batchDigest: true,
        allowLatch: true,
      },
      deep: {
        id: 'deep',
        name: 'Deep Work',
        glyph: 'DEEP',
        autoTts: false,
        desaturate: true,
        batchDigest: true,
        allowLatch: true,
      },
    };
    if (builtIn[this.state.activeMode]) return builtIn[this.state.activeMode];
    const custom = this.state.customModes.find((m) => m.id === this.state.activeMode);
    return custom || builtIn.open;
  }

  _syncFocusShieldDom() {
    const m = this.getActiveModeObject();
    document.body.setAttribute('data-focus-shield', m.desaturate ? 'true' : 'false');
  }

  setMode(modeId, persist = true) {
    const prev = this.getActiveModeObject();
    speechService.stopSpeaking();
    speechService.stopDictation();
    this.ui.stopReading = false;
    speechService.lastId = null;
    this.state.activeMode = modeId;
    this.ui.modeMenuOpen = false;
    this.ui.drivingMinimized = false;
    this._syncFocusShieldDom();
    audioEngine.playTick(640);
    if (persist) this._syncProfileCloud();

    if (modeId === 'open') {
      if (prev.batchDigest && this.state.focusDigest.length > 0) {
        this.openModal('digest');
      }
    }
    if (modeId === 'driving') {
      this.toast('Driving Mode active — Auto-TTS armed');
    }
    this.emit();
  }

  async saveCustomMode(mode) {
    try {
      await storageAdapter.syncCustomModeToCloud(mode);
    } catch {
      return this.toast('Mode could not be saved');
    }
    const idx = this.state.customModes.findIndex((m) => m.id === mode.id);
    if (idx >= 0) this.state.customModes[idx] = mode;
    else this.state.customModes.push(mode);

    this.setMode(mode.id);
    this.toast(`Custom mode "${mode.name}" active`);
  }

  updateDrivingRules(patch) {
    speechService.stopSpeaking();
    this.state.drivingRules = { ...this.state.drivingRules, ...patch };
    this._syncProfileCloud();
    this.emit();
  }

  async clearFocusDigest(sid) {
    const workspace = this.state;
    try {
      const sb = await getSupabaseClient();
      const { data: cutoff } = await sb.rpc('catch_up_to', { sid: sid || null }).throwOnError();
      if (this.state !== workspace) return;
      for (const sp of workspace.spaces)
        if (!sid || sid === sp.id) {
          sp.unreadDensity = 0;
          sp.membership.caught_up = cutoff;
        }
      workspace.focusDigest = workspace.focusDigest.filter(
        (m) => (sid && m.spaceId !== sid) || m.createdAt > Date.parse(cutoff),
      );
      if (!sid) this.closeModal();
      this.emit();
    } catch {
      this.toast('Could not save catch-up. Try again online.');
    }
  }
  setZone(zone) {
    this.ui.activeZone = zone;
    this.ui.activeView = 'chat';
    this.emit();
  }

  openSpace(spaceId) {
    this.ui.activeSpaceId = spaceId;
    this.ui.activeView = 'chat';
    this.ui.spaceTab = 'stream';
    this.ui.foldSelectMode = false;
    this.ui.selectedMsgIds.clear();
    this.ui.mobileView = 'chat';
    const sp = this.getSpace(spaceId);
    if (sp) {
      sp.unreadDensity = 0;
      this.ui.activeZone = sp.kind === 'direct' ? 'direct' : 'spaces';
    }
    this.emit();
  }

  openSettings() {
    this.ui.activeView = 'settings';
    this.ui.mobileView = 'chat';
    this.emit();
  }

  openModal(type, payload = {}) {
    this.ui.modal = { type, payload };
    if (type === 'digest') {
      const workspace = this.state;
      getSupabaseClient()
        .then(async (sb) => {
          const { data } = await sb
            .from('calls')
            .select('id,space_id,video,created_at')
            .eq('callee', workspace.user.id)
            .eq('state', 'missed')
            .order('created_at', { ascending: false })
            .limit(100);
          const rooms = await sb
            .from('group_calls')
            .select('id,space_id,host,created_at,video,ended_at')
            .order('created_at', { ascending: false })
            .limit(100);
          const responses = await sb.from('group_responses').select('cid');
          if (this.state === workspace && data) {
            workspace.missed = data.concat(
              (rooms.data || []).filter(
                (r) =>
                  r.ended_at &&
                  r.host !== workspace.user.id &&
                  responses.data &&
                  !responses.data.some((x) => x.cid === r.id),
              ),
            );
            this.emit();
          }
        })
        .catch(() => {});
    }
    this.ui.modeMenuOpen = false;
    this.ui.paletteMenuOpen = false;
    this.emit();
  }

  closeModal() {
    this.ui.modal = null;
    this.emit();
  }

  getSpace(spaceId) {
    return this.state.spaces.find((s) => s.id === spaceId) || null;
  }

  getActiveSpace() {
    return this.getSpace(this.ui.activeSpaceId);
  }

  async startCloudDirectChat(profile) {
    try {
      const spaceId = await storageAdapter.createDirectSpaceCloud(profile.id);
      await this.refreshCloudWorkspace();
      this.openSpace(spaceId);
      this.closeModal();
      this.toast(`Chat opened with ${profile.display_name}`);
    } catch (err) {
      this.toast(err.message || 'Could not start direct chat');
    }
  }

  async createCloudGroupSpace({ kind, name, goal = '', memberIds = [], durationHours = 72 }) {
    try {
      const spaceId = await storageAdapter.createGroupSpaceCloud({
        kind,
        name,
        goal,
        memberIds,
        durationHours,
      });
      await this.refreshCloudWorkspace();
      this.openSpace(spaceId);
      this.closeModal();
      this.toast(kind === 'finite' ? `Finite Room "${name}" created` : `Circle "${name}" created`);
    } catch (err) {
      this.toast(err.message || 'Could not create space');
    }
  }

  async joinFiniteRoomByCode(code) {
    const cleanCode = String(code || '').trim();
    if (!cleanCode) return null;
    try {
      const spaceId = await storageAdapter.joinFiniteRoomCloud(cleanCode);
      await this.refreshCloudWorkspace();
      this.openSpace(spaceId);
      this.closeModal();
      this.toast('Joined Finite Room');
      return this.getSpace(spaceId);
    } catch (err) {
      this.toast(err.message || 'Finite Room invite code not found');
      return null;
    }
  }

  async manage(sid, act, value = '') {
    try {
      const sb = await getSupabaseClient();
      await sb.rpc('manage_group', { sid, act, value }).throwOnError();
      await this.refreshCloudWorkspace();
      if (act === 'finish') this.toast('Room closed. Receipt follows on the next server tick.');
    } catch {
      this.toast('Group update failed');
    }
  }

  async sendMessage({
    spaceId,
    text = '',
    type = 'text',
    attachments = [],
    voiceDurationSec = 0,
    voiceItem = null,
    voiceUrl = '',
    voiceStoragePath = '',
    transcript = '',
    priority = 'normal',
    inked = null,
  }) {
    const space = this.getSpace(spaceId);
    if (!space) return null;
    if (space.kind === 'finite' && space.dissolved) {
      this.toast('This Finite Room has dissolved into its Receipt Card.');
      return null;
    }

    const wasDormant = isSpaceDormant(space);
    const msg = {
      id: crypto.randomUUID(),
      pending: true,
      spaceId,
      senderId: this.state.user.id,
      senderName: this.state.user.name,
      text: text.trim(),
      type: attachments.length > 0 && type === 'text' ? 'media' : type,
      attachments,
      voiceDurationSec,
      voiceItem,
      voiceUrl,
      voiceStoragePath,
      transcript,
      transcriptOpen: false,
      createdAt: Date.now(),
      stamped: false,
      stampedAt: null,
      priority,
      inked,
      ribbonId: null,
      threads: [],
    };

    if (!this.state.messages[spaceId]) this.state.messages[spaceId] = [];
    this.state.messages[spaceId].push(msg);
    space.lastActivityAt = msg.createdAt;

    if (wasDormant) {
      this.toast(`"${space.name}" woke up from the Vault`);
    }

    if (priority === 'oye') {
      audioEngine.playLatchSnap();
      nativeBridge.impact('Heavy');
      this.toast(`Preparing urgent alert for ${space.name}`, { type: 'oye-alert' });
    } else {
      audioEngine.playTick(740);
    }

    await enqueue(this, msg);

    if (!msg.pending) {
      const candidate = detectAutoFoldCandidate(
        this.state.messages[spaceId],
        space.autoCompressThreshold || this.siteSettings.default_auto_compress || 14,
      );
      if (candidate) {
        await this.compressMessagesIntoRibbon(
          spaceId,
          candidate.map((m) => m.id),
          'Auto-Compressed Thread',
        );
      }
    }

    this.emit();
    return msg;
  }

  _ingestIncomingMessage(msg, fromSelf = false) {
    const space = this.getSpace(msg.spaceId);
    if (!space) {
      this.refreshCloudWorkspace();
      return;
    }
    const list = this.state.messages[msg.spaceId] || (this.state.messages[msg.spaceId] = []);
    if (list.some((m) => m.id === msg.id)) return;

    list.push(msg);
    list.sort((a, b) => a.createdAt - b.createdAt);
    space.lastActivityAt = Math.max(space.lastActivityAt || 0, msg.createdAt);
    if (this.ui.activeSpaceId !== msg.spaceId && !fromSelf) {
      space.unreadDensity = Math.min(3, (space.unreadDensity || 0) + 1);
    }

    const mode = this.getActiveModeObject();
    if (!fromSelf) {
      const decision = route(
        mode,
        space,
        this.state.drivingRules,
        msg.priority === 'oye' && Date.now() - msg.createdAt < 300000,
      );
      if (decision.sound && decision.notify && !decision.override && this.ui.activeSpaceId !== msg.spaceId)
        audioEngine.playTick(550);
      if (decision.override) {
        if (decision.sound) audioEngine.playLatchSnap();
        if (decision.vibrate) nativeBridge.impact('Heavy');
        this.toast(`OYE OVERRIDE · ${msg.senderName}: ${msg.text || 'Urgent ping'}`, {
          type: 'oye-alert',
          duration: 6000,
        });
      } else if (decision.digest) {
        this.state.focusDigest.push({
          id: msg.id,
          spaceId: msg.spaceId,
          spaceName: space.name,
          senderName: msg.senderName,
          text: msg.text || msg.transcript || '(Attachment)',
          createdAt: msg.createdAt,
        });
      }

      if (!msg.locked && decision.read && !this.ui.stopReading) {
        const spokenBody = msg.text || msg.transcript || 'sent an attachment';
        speechService.enqueue({
          id: msg.id,
          prefixName: space.kind === 'direct' ? msg.senderName : msg.senderName + ' in ' + space.name,
          text: spokenBody,
          smartFilter: this.state.drivingRules.smartFilter,
        });
      }
    }
    this.emit();
  }

  async toggleStamp(spaceId, msgId) {
    const m = this.state.messages[spaceId]?.find((m) => m.id === msgId);
    if (!m || m.senderId === this.state.user.id || m.acknowledgedBy?.includes(this.state.user.id))
      return false;
    try {
      const sb = await getSupabaseClient(),
        { data } = await sb.rpc('stamp', { mid: msgId }).single().throwOnError();
      const row = mapMessageRow(data);
      Object.assign(m, {
        stamped: true,
        stampedAt: row.stampedAt,
        acknowledgedBy: row.acknowledgedBy,
        inked: row.inked,
      });
      nativeBridge.impact('Light');
      this.emit();
      return true;
    } catch {
      this.toast('Could not acknowledge. Please retry.');
      return false;
    }
  }

  toggleVoiceTranscript(spaceId, msgId) {
    const list = this.state.messages[spaceId] || [];
    const msg = list.find((m) => m.id === msgId);
    if (!msg) return;
    msg.transcriptOpen = !msg.transcriptOpen;
    audioEngine.playTick(700);
    this.emit();
  }

  async addThreadReply(spaceId, msgId, text) {
    const clean = text.trim();
    if (!clean) return;
    const list = this.state.messages[spaceId] || [];
    const msg = list.find((m) => m.id === msgId);
    if (!msg) return;
    if (!msg.threads) msg.threads = [];
    const reply = {
      id: 'th_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
      senderId: this.state.user.id,
      senderName: this.state.user.name,
      text: clean,
      createdAt: Date.now(),
    };
    try {
      await storageAdapter.syncThreadReplyToCloud(spaceId, msgId, reply);
    } catch {
      return this.toast('Reply failed');
    }
    if (!msg.threads.some((t) => t.id === reply.id)) msg.threads.push(reply);
    this.ui.openThreadMsgIds.add(msgId);
    audioEngine.playTick(740);

    this.emit();
  }

  _sweepExpiredInkedMessages() {
    const now = Date.now();
    const toPurge = [];
    for (const [spaceId, list] of Object.entries(this.state.messages)) {
      for (const msg of list) {
        if (
          msg.inked &&
          !msg.pending &&
          ((msg.inked.expiresAt &&
            msg.inked.expiresAt <= now &&
            !(msg.stamped && msg.inked.mode === 'duration')) ||
            (msg.inked.mode === 'room' && this.getSpace(spaceId)?.dissolved)) &&
          !this.ui.dissolvingIds.has(msg.id)
        ) {
          toPurge.push({ spaceId, msg });
          this.ui.dissolvingIds.add(msg.id);
        }
      }
    }
    if (toPurge.length === 0) return;

    this.state.focusDigest = this.state.focusDigest.filter((x) => !this.ui.dissolvingIds.has(x.id));
    this.emit();
    setTimeout(() => {
      for (const { spaceId, msg } of toPurge) {
        this.state.messages[spaceId] = (this.state.messages[spaceId] || []).filter((m) => m.id !== msg.id);
        this.ui.dissolvingIds.delete(msg.id);
        forgetMedia(msg);
      }
      this.emit();
    }, 520);
  }

  async compressMessagesIntoRibbon(spaceId, msgIds, customTitle = '') {
    const list = this.state.messages[spaceId] || [];
    const idSet = new Set(msgIds);
    const targets = list.filter(
      (m) => idSet.has(m.id) && !m.locked && !m.legacy && !m.ribbonId && !m.stamped && !m.pending && !m.inked,
    );
    if (targets.length < 2) {
      this.toast('Select at least 2 messages to fold into a Blur Ribbon.');
      return null;
    }

    const ribbonId = 'ribbon_' + Date.now();
    const title = customTitle.trim() || `Folded Conversation (${targets.length} messages)`;
    const summary = await generateAdaptiveSummary(targets, title, this.state.prefs.cloudAI);

    const ribbon = {
      id: ribbonId,
      spaceId,
      title,
      messageCount: targets.length,
      expanded: false,
      createdAt: Date.now(),
      summary,
    };

    try {
      const sb = await getSupabaseClient();
      await sb
        .rpc('fold_messages', {
          sid: spaceId,
          rid: ribbonId,
          ids: targets.map((m) => m.id),
          heading: 'Blur Ribbon',
          summary: {
            author: this.state.user.id,
            cipher: await wrap(spaceId, ribbonId, 'summary', { title, summary }),
          },
        })
        .throwOnError();
    } catch {
      return this.toast('Fold failed. Refresh and try again.');
    }
    this.state.ribbons[ribbonId] = ribbon;
    for (const m of targets) m.ribbonId = ribbonId;
    this.ui.foldSelectMode = false;
    this.ui.selectedMsgIds.clear();
    audioEngine.playTick(580);
    this.emit();
    this.toast(`Folded ${targets.length} messages into a Blur Ribbon`);
    return ribbon;
  }

  toggleRibbonExpand(ribbonId) {
    const r = this.state.ribbons[ribbonId];
    if (!r) return;
    r.expanded = !r.expanded;
    audioEngine.playTick(r.expanded ? 760 : 560);
    this.emit();
  }

  async updateRibbonSummary(ribbonId, { title, overview, pointsText }) {
    const r = this.state.ribbons[ribbonId];
    if (!r) return;
    if (title !== undefined) r.title = title.trim() || r.title;
    if (overview !== undefined) r.summary.overview = overview.trim();
    if (pointsText !== undefined) {
      r.summary.sources = [];
      r.summary.provider = 'Edited by member';
      r.summary.points = pointsText
        .split('\n')
        .map((s) => s.replace(/^[-•*]\s*/, '').trim())
        .filter(Boolean);
    }
    try {
      await storageAdapter.syncRibbonToCloud(r);
    } catch {
      this.toast('Summary update failed');
      return this.refreshCloudWorkspace();
    }
    this.closeModal();
    this.emit();
    this.toast('Blur Ribbon summary updated');
  }

  async unfoldRibbonPermanently(ribbonId) {
    const r = this.state.ribbons[ribbonId];
    if (!r) return;
    try {
      await storageAdapter.deleteRibbonFromCloud(ribbonId);
    } catch {
      return this.toast('Unpack failed');
    }
    const list = this.state.messages[r.spaceId] || [];
    for (const m of list) {
      if (m.ribbonId === ribbonId) {
        m.ribbonId = null;
      }
    }
    delete this.state.ribbons[ribbonId];

    this.emit();
    this.toast('Blur Ribbon unpacked back to stream');
  }

  async parkMessage({
    spaceId,
    text,
    triggerType,
    scheduledAt = null,
    momentLabel = '',
    inked = null,
    attachments = [],
  }) {
    const space = this.getSpace(spaceId);
    if (!space) return;
    const drop = {
      id: 'drop_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
      spaceId,
      spaceName: space.name,
      text: text.trim(),
      attachments,
      inked,
      triggerType,
      scheduledAt,
      momentLabel,
      createdAt: Date.now(),
    };
    try {
      if (!navigator.onLine) {
        await queueDrop(this, drop);
        this.toast('Park saved on this browser. Reconnect before delivery.');
        return true;
      }
      await storageAdapter.syncParkedDropToCloud(drop);
    } catch {
      this.toast('Park failed. Check your connection.');
      return false;
    }
    this.state.parkedDrops.unshift(drop);
    this.toast('Saved in Parked');
    return true;
  }
  async changeDrop(id, action) {
    const sb = await getSupabaseClient(),
      d = this.state.parkedDrops.find((d) => d.id === id);
    if (!d) return;
    try {
      if (d.localOnly) return await localDrop(this, d, action);
      if (d.locked && action !== 'cancel') return this.toast('Locked message. Cancel and recompose.');
      if (action === 'release') await sb.rpc('send_now', { did: id }).throwOnError();
      else {
        let query = sb.from('parked_drops');
        if (action === 'edit') {
          const text = prompt('Update parked text', d.text)?.trim();
          if (!text) return;
          const patch = {
            sealed_payload: {
              text: await wrap(d.spaceId, id, 'post/normal', payload({ ...d, text })),
              attachments: refs(d.attachments),
              inked: d.inked,
            },
          };
          const mode = prompt(
            'Delivery · scheduled, when_free, recipient, arrival or manual',
            d.triggerType === 'moment'
              ? ['arrival', 'recipient'].includes(d.momentLabel)
                ? d.momentLabel
                : 'manual'
              : d.triggerType,
          )?.trim();
          if (!mode) return;
          if (!['scheduled', 'when_free', 'recipient', 'arrival', 'manual'].includes(mode))
            return this.toast('Unknown delivery option');
          patch.trigger_type = ['manual', 'recipient', 'arrival'].includes(mode) ? 'moment' : mode;
          patch.moment_label = ['recipient', 'arrival'].includes(mode)
            ? mode
            : mode === 'manual'
              ? 'Manual release'
              : null;
          patch.scheduled_at = null;
          if (mode === 'scheduled') {
            const time = Date.parse(
              prompt(
                'Delivery date and time (ISO)',
                new Date(d.scheduledAt || Date.now() + 3600000).toISOString(),
              ),
            );
            if (!(time > Date.now())) return this.toast('Choose a future date');
            patch.scheduled_at = new Date(time).toISOString();
          }
          query = query.update(patch);
        } else query = query.delete();
        await query.eq('id', id).select('id').single().throwOnError();
      }
      await this.refreshCloudWorkspace();
    } catch {
      this.toast('Update failed or already sent');
    }
  }
}
export const store = new OyeStore();
