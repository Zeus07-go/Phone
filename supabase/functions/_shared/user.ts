import { createClient } from 'npm:@supabase/supabase-js@2';
export const env = (name: string) => Deno.env.get(name)!;
export const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Cache-Control': 'no-store',
};
export function serve(handler: any, diagnostic?: any) {
  Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers });
    try {
      if (
        diagnostic &&
        req.method === 'POST' &&
        env('AI_DIAGNOSTIC_SECRET') &&
        req.headers.get('x-oye-diagnostic') === env('AI_DIAGNOSTIC_SECRET')
      )
        return Response.json(await diagnostic(req), { headers: { 'cache-control': 'no-store' } });
      const auth = req.headers.get('authorization') || '';
      const sb = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
        global: { headers: { Authorization: auth } },
      });
      const {
        data: { user },
        error,
      } = await sb.auth.getUser(auth.replace(/^Bearer /i, ''));
      if (error || !user || req.method !== 'POST') throw Error();
      return Response.json(await handler(req, sb, user), { headers });
    } catch {
      return new Response(null, { headers, status: 403 });
    }
  });
}
