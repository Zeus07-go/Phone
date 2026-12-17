import { createClient } from 'npm:@supabase/supabase-js@2';
Deno.serve(async (req) => {
  const secret = Deno.env.get('PURGE_SECRET');
  if (req.method !== 'POST' || !secret || req.headers.get('x-oye-secret') !== secret)
    return new Response(null, { status: 403 });
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data } = await sb.rpc('cleanup_batch').throwOnError();
  let removed = 0;
  for (const { bucket, path } of data) {
    const { error } = await sb.storage.from(bucket).remove([path]);
    if (error) continue;
    await sb.from('media_cleanup').delete().eq('bucket', bucket).eq('path', path).throwOnError();
    removed++;
  }
  return Response.json({ removed, pending: data.length - removed });
});
