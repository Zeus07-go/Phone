import { getSupabaseClient } from './supabaseClient.js';

function normalizeHandle(raw, fallbackEmail = 'user') {
  const base = (raw || fallbackEmail.split('@')[0] || 'oye')
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[^a-z0-9_]/g, '');
  return '@' + (base || 'oye_' + Math.random().toString(36).slice(2, 6));
}

class AuthService {
  async getSession() {
    const sb = await getSupabaseClient();
    if (!sb) return null;
    const { data, error } = await sb.auth.getSession();
    if (error) return null;
    return data?.session || null;
  }

  async onAuthStateChange(cb) {
    const sb = await getSupabaseClient();
    if (!sb) return () => {};
    const { data } = sb.auth.onAuthStateChange((event, session) => {
      // Defer outside Supabase's internal auth lock to prevent JS v2 deadlocks
      setTimeout(() => cb(event, session), 0);
    });
    return () => data?.subscription?.unsubscribe();
  }

  async signUp({ email, password, displayName, handle, avatarColor = '#B85C32' }) {
    const sb = await getSupabaseClient();
    if (!sb) throw new Error('Service is not configured yet.');
    const cleanHandle = normalizeHandle(handle, email);
    const cleanName = (displayName || cleanHandle.slice(1)).trim();

    const { data, error } = await sb.auth.signUp({
      email: email.trim(),
      password,
      options: {
        emailRedirectTo: window.location.origin + window.location.pathname,
        data: {
          display_name: cleanName,
          handle: cleanHandle,
          avatar_color: avatarColor,
        },
      },
    });
    if (error) throw error;
    return data;
  }

  async resendConfirmation(email) {
    const sb = await getSupabaseClient();
    if (!sb) throw new Error('Service is not configured yet.');
    const { error } = await sb.auth.resend({
      type: 'signup',
      email: email.trim(),
      options: {
        emailRedirectTo: window.location.origin + window.location.pathname,
      },
    });
    if (error) throw error;
    return true;
  }

  async signIn({ email, password }) {
    const sb = await getSupabaseClient();
    if (!sb) throw new Error('Service is not configured yet.');
    const { data, error } = await sb.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error) throw error;
    return data;
  }

  async sendMagicLink(email) {
    const sb = await getSupabaseClient();
    if (!sb) throw new Error('Service is not configured yet.');
    const { error } = await sb.auth.signInWithOtp({
      email: email.trim(),
      options: {
        emailRedirectTo: window.location.origin + window.location.pathname,
      },
    });
    if (error) throw error;
    return true;
  }

  async signOut() {
    const sb = await getSupabaseClient();
    if (!sb) return;
    try {
      await sb.auth.signOut({ scope: 'local' }).then(({ error }) => {
        if (error) throw error;
      });
    } catch {
      throw Error('Logout failed');
    }
  }

  async getMyProfile(userId) {
    const sb = await getSupabaseClient();
    if (!sb || !userId) return null;
    const { data } = await sb.rpc('my_settings');
    return data || null;
  }

  async searchProfiles(query) {
    const sb = await getSupabaseClient();
    if (!sb) return [];
    const { data, error } = await sb.rpc('search_profiles', { p_query: query || '' });
    if (error) return [];
    return data || [];
  }
}

export const authService = new AuthService();
