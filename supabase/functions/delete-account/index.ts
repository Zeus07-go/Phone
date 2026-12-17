import { serve, env } from '../_shared/user.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';
serve(async (req: Request, sb: any, user: any) => {
  if ((await req.json()).confirm !== 'DELETE') throw Error();
  const { data } = await sb.rpc('session_inventory').throwOnError();
  const active = data.find((s: any) => s.is_current);
  if (
    !active ||
    !Number.isFinite(Date.parse(active.started)) ||
    Date.now() - Date.parse(active.started) > 300000
  )
    throw Error();
  const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'));
  // Only paths owned by this account in OYE buckets. List through a restricted RPC.
  let removed = 0;
  for (let i = 0; i < 50; i++) {
    const { data: batch } = await sb.rpc('my_account_files').throwOnError();
    if (!batch.length) {
      const { error } = await admin.auth.admin.deleteUser(user.id);
      if (error)
        return { error: 'Files removed. Account deletion remains pending. Retry after a fresh login.' };
      return { ok: true };
    }
    for (const bucket of new Set<string>(batch.map((x: any) => x.bucket))) {
      const names = batch.filter((x: any) => x.bucket === bucket).map((x: any) => x.path);
      const { error } = await admin.storage.from(bucket).remove(names);
      if (error) return { error: 'Unable to remove all account files. Retry before signing out.' };
      removed += names.length;
    }
  }
  return { error: 'Removed ' + removed + ' files. Repeat deletion to process the remaining files.' };
});
