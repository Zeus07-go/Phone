import { getCloudConfig, isSupabaseConfigured } from '../config/env.js';

let cachedClient = null;
let cachedKey = '';
import { createClient } from '../vendor.js';
export function resetSupabaseClient() {
  cachedClient = null;
  cachedKey = '';
}

export async function getSupabaseClient() {
  if (!isSupabaseConfigured()) return null;
  const { supabaseUrl, supabaseAnonKey } = getCloudConfig();
  const composite = `${supabaseUrl}::${supabaseAnonKey}`;
  if (cachedClient && cachedKey === composite) return cachedClient;

  try {
    cachedClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
      realtime: {
        params: { eventsPerSecond: 10 },
      },
    });
    cachedKey = composite;
    return cachedClient;
  } catch (err) {
    console.error('[OYE Supabase] Client init failed:', err);
    return null;
  }
}

export async function testSupabaseConnection() {
  const client = await getSupabaseClient();
  if (!client) return { ok: false, message: 'Supabase URL/Key not configured or SDK could not initialize.' };
  try {
    const { error } = await client.from('site_settings').select('id').limit(1);
    if (error && error.code !== 'PGRST116') {
      return { ok: false, message: `Schema check returned: ${error.message}` };
    }
    return { ok: true, message: 'Connected to Supabase successfully.' };
  } catch (err) {
    return { ok: false, message: err.message || 'Connection test failed.' };
  }
}

export async function uploadToSupabaseBucket(bucket, path, fileOrBlob) {
  const client = await getSupabaseClient();
  if (!client) return null;
  const { error } = await client.storage.from(bucket).upload(path, fileOrBlob, { upsert: false });
  if (error) {
    console.warn('[OYE Storage] Upload failed:', error.message);
    return null;
  }
  const { data: signed } = await client.storage.from(bucket).createSignedUrl(path, 3600);
  return signed?.signedUrl || null;
}

export async function getSignedStorageUrl(bucket, path) {
  if (!bucket || !path) return null;
  const client = await getSupabaseClient();
  if (!client) return null;
  const { data } = await client.storage.from(bucket).createSignedUrl(path, 3600);
  return data?.signedUrl || null;
}

export async function removeFromSupabaseBucket(bucket, path) {
  const client = await getSupabaseClient();
  if (!client || !path) return;
  try {
    await client.storage.from(bucket).remove([path]);
  } catch {}
}
