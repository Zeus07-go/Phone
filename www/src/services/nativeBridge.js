import { getCloudConfig } from '../config/env.js';
import { getSupabaseClient } from './supabaseClient.js';

class NativeBridge {
  constructor() {
    this.deferredInstallPrompt = null;
    this.onInstallAvailable = null;
  }

  isNative() {
    return Boolean(
      window.Capacitor &&
      typeof window.Capacitor.isNativePlatform === 'function' &&
      window.Capacitor.isNativePlatform(),
    );
  }

  getPlatform() {
    if (!this.isNative()) return 'web';
    return window.Capacitor.getPlatform?.() || 'android';
  }

  init({ onDeepLinkRoom, onInstallReady } = {}) {
    window.Capacitor?.Plugins?.OyeDevice?.addListener('headset', () =>
      window.dispatchEvent(new Event('oye-headset')),
    );
    this.onInstallAvailable = onInstallReady || null;

    // 1. Register Service Worker for Web PWA
    if (!this.isNative() && 'serviceWorker' in navigator && window.location.protocol !== 'file:') {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    // 2. Capture PWA install prompt (Android Chrome / Desktop Chrome / Edge)
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.deferredInstallPrompt = e;
      if (this.onInstallAvailable) this.onInstallAvailable(true);
    });

    // 3. Capacitor Deep Links (oye://room/<code> or https://your-domain/?room=<code>)
    const CapApp = window.Capacitor?.Plugins?.App;
    if (this.isNative() && CapApp?.addListener) {
      CapApp.addListener('appUrlOpen', ({ url }) => {
        if (!url || !onDeepLinkRoom) return;
        try {
          const parsed = new URL(url);
          const roomParam = parsed.searchParams.get('room');
          if (roomParam) return onDeepLinkRoom(roomParam);
          const match = parsed.pathname.match(/\/room\/([^/]+)/i);
          if (match?.[1]) onDeepLinkRoom(match[1]);
        } catch {}
      });
    }
  }

  canPromptPwaInstall() {
    return Boolean(this.deferredInstallPrompt);
  }

  async promptPwaInstall() {
    if (!this.deferredInstallPrompt) return false;
    this.deferredInstallPrompt.prompt();
    const { outcome } = await this.deferredInstallPrompt.userChoice;
    this.deferredInstallPrompt = null;
    if (this.onInstallAvailable) this.onInstallAvailable(false);
    return outcome === 'accepted';
  }

  // Tactile haptics (Capacitor native Haptics on Android/iOS, navigator.vibrate on mobile web)
  impact(style = 'Light') {
    const Haptics = window.Capacitor?.Plugins?.Haptics;
    if (this.isNative() && Haptics?.impact) {
      Haptics.impact({ style }).catch(() => {});
    } else if (navigator.vibrate) {
      navigator.vibrate(style === 'Heavy' ? 35 : 14);
    }
  }

  async registerPushToken(userId) {
    const sb = await getSupabaseClient();
    const Push = window.Capacitor?.Plugins?.PushNotifications;
    let token;
    if (this.isNative()) {
      if (!Push || (await Push.requestPermissions()).receive !== 'granted') throw Error();
      for (const id of ['urgent', 'messages'])
        await Push.createChannel({ id, name: id, importance: id === 'urgent' ? 5 : 3 });
      token = await new Promise(async (resolve, reject) => {
        const handles = [];
        const finish = (value) => {
          clearTimeout(timer);
          handles.forEach((h) => h.remove());
          value ? resolve(value) : reject(Error());
        };
        const timer = setTimeout(() => finish(null), 20000);
        try {
          handles.push(await Push.addListener('registration', (t) => finish(t.value)));
          handles.push(await Push.addListener('registrationError', () => finish(null)));
          await Push.register();
        } catch {
          finish(null);
        }
      });
    } else {
      if (!getCloudConfig().vapidPublic || (await Notification.requestPermission()) !== 'granted')
        throw Error();
      const registration = await navigator.serviceWorker.ready;
      const sub = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: getCloudConfig().vapidPublic,
      });
      token = JSON.stringify(sub);
    }
    await sb
      .from('device_tokens')
      .upsert(
        { user_id: userId, platform: this.getPlatform(), token, updated_at: new Date().toISOString() },
        { onConflict: 'user_id,token' },
      )
      .throwOnError();
    localStorage.setItem('oye.push.' + userId, token);
  }
  async unregister(id) {
    const key = 'oye.push.' + id,
      token = localStorage.getItem(key);
    if (!token) return;
    const sb = await getSupabaseClient();
    await sb.from('device_tokens').delete().eq('user_id', id).eq('token', token).throwOnError();
    localStorage.removeItem(key);
  }
}
export const nativeBridge = new NativeBridge();
