import { getSupabaseClient } from '../services/supabaseClient.js';
import { getCloudConfig } from '../config/env.js';

export async function checkHasAnyAdmin() {
  const sb = await getSupabaseClient();
  if (!sb) return false;
  try {
    const { data, error } = await sb.rpc('has_any_admin');
    if (error) return false;
    return Boolean(data);
  } catch {
    return false;
  }
}

export async function fetchAdminStats() {
  const sb = await getSupabaseClient();
  if (!sb) throw new Error('Supabase is not configured.');
  const { data, error } = await sb.rpc('admin_get_site_stats');
  if (error) throw error;
  return data || {};
}

export async function fetchAdminAccounts() {
  const sb = await getSupabaseClient();
  if (!sb) throw new Error('Supabase is not configured.');
  const { data, error } = await sb.rpc('admin_list_accounts');
  if (error) throw error;
  return data || [];
}

export async function setAccountRole(userId, role) {
  const sb = await getSupabaseClient();
  if (!sb) throw new Error('Supabase is not configured.');
  const { error } = await sb.rpc('admin_set_user_role', { p_user_id: userId, p_role: role });
  if (error) throw error;
  return true;
}

export async function purgeExpiredInkNow() {
  const sb = await getSupabaseClient();
  if (!sb) throw new Error('Supabase is not configured.');
  const { data, error } = await sb.rpc('admin_purge_expired_ink');
  if (error) throw error;
  return Number(data || 0);
}

export async function runSiteHealthAudit() {
  const cfg = getCloudConfig();
  const checks = [];

  if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) {
    return [{ name: 'Supabase Credentials', status: 'err', detail: 'Project URL or Publishable/Anon Key missing.' }];
  }

  const t0 = performance.now();
  const sb = await getSupabaseClient();
  if (!sb) {
    return [{ name: 'Supabase SDK', status: 'err', detail: 'Could not initialize Supabase client.' }];
  }

  try {
    const { data, error } = await sb.from('site_settings').select('id, site_name').eq('id', 'default').maybeSingle();
    const ms = Math.round(performance.now() - t0);
    if (error) {
      checks.push({ name: 'Database & site_settings', status: 'err', detail: error.message });
    } else if (!data) {
      checks.push({ name: 'Database & site_settings', status: 'warn', detail: 'Connected, but default site_settings row missing. Run supabase/schema.sql.' });
    } else {
      checks.push({ name: 'Database & site_settings', status: 'ok', detail: `Connected (${ms} ms)` });
    }
  } catch (err) {
    checks.push({ name: 'Database & site_settings', status: 'err', detail: err.message || 'Unreachable' });
  }

  try {
    const { data, error } = await sb.auth.getSession();
    if (error) checks.push({ name: 'Supabase Auth', status: 'err', detail: error.message });
    else checks.push({ name: 'Supabase Auth', status: 'ok', detail: data?.session ? `Signed in (${data.session.user.email})` : 'Ready (not signed in)' });
  } catch (err) {
    checks.push({ name: 'Supabase Auth', status: 'err', detail: err.message });
  }

  try {
    const { data, error } = await sb.rpc('has_any_admin');
    if (error) {
      checks.push({ name: 'Admin RBAC & RPCs', status: 'err', detail: 'Run supabase/schema.sql & policies.sql.' });
    } else {
      checks.push({
        name: 'Admin RBAC & RPCs',
        status: data ? 'ok' : 'warn',
        detail: data ? 'Admin account exists. Test policies separately.' : 'Schema ready — promote first admin in SQL Editor',
      });
    }
  } catch (err) {
    checks.push({ name: 'Admin RBAC & RPCs', status: 'err', detail: err.message });
  }

  try {
    const { error: recErr } = await sb.storage.from('oye-receipts').list('', { limit: 1 });
    if (recErr) {
      checks.push({ name: 'Storage Buckets', status: 'warn', detail: 'Could not verify buckets. Ensure supabase/storage.sql ran.' });
    } else {
      checks.push({ name: 'Storage Buckets', status: 'ok', detail: 'Storage API reachable & oye-receipts active' });
    }
  } catch {
    checks.push({ name: 'Storage Buckets', status: 'warn', detail: 'Storage check skipped' });
  }

  checks.push({name:'External summaries',status:'warn',detail:'Verify summarize-ribbon in Supabase. Local extracts are the default.'})
  return checks;
}
