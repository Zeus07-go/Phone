import { getSupabaseClient } from './supabaseClient.js';

export const DEFAULT_SITE_SETTINGS = {
  id: 'default',
  site_name: 'OYE',
  tagline: 'Whispers by default. Speaks when it matters.',
  maintenance_mode: false,
  maintenance_message: 'OYE is undergoing brief scheduled maintenance. Please check back shortly.',
  allow_signups: true,
  default_palette: 'obsidian',
  default_scheme: 'dark',
  default_auto_compress: 14,
  max_upload_mb: 25,
  summary_endpoint: '',
  push_enabled: false,
  mobile_app_id: 'com.oye.messenger',
};

export async function fetchSiteSettings() {
  const sb = await getSupabaseClient();
  if (!sb) return { ...DEFAULT_SITE_SETTINGS };
  try {
    const { data, error } = await sb.from('site_settings').select('*').eq('id', 'default').maybeSingle();
    if (error || !data) return { ...DEFAULT_SITE_SETTINGS };
    return { ...DEFAULT_SITE_SETTINGS, ...data };
  } catch {
    return { ...DEFAULT_SITE_SETTINGS };
  }
}

export async function updateSiteSettings(patch, adminUserId) {
  const sb = await getSupabaseClient();
  if (!sb) throw new Error('Supabase is not configured.');
  const payload = {
    ...patch,
    updated_at: new Date().toISOString(),
    updated_by: adminUserId || null,
  };
  const { data, error } = await sb
    .from('site_settings')
    .update(payload)
    .eq('id', 'default')
    .select('*')
    .single();
  if (error) throw error;
  return data;
}
