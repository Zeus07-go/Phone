import { createClient } from 'npm:@supabase/supabase-js@2';
const env = (key: string) => Deno.env.get(key)!;
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Cache-Control': 'no-store',
};
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers });
  const sb = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'));
  const { data } = await sb.auth.getUser((req.headers.get('authorization') || '').replace(/^Bearer /i, ''));
  if (!data.user || !env('TURN_SECRET') || !env('TURN_URLS'))
    return new Response(null, { headers, status: 403 });
  const username = Math.floor(Date.now() / 1000 + 3600) + ':' + crypto.randomUUID();
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(env('TURN_SECRET')),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  );
  const credential = btoa(
    String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(username)))),
  );
  return Response.json(
    { iceServers: [{ urls: env('STUN_URL') }, { urls: env('TURN_URLS').split(','), username, credential }] },
    { headers },
  );
});
