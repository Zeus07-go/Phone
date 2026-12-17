import { createClient } from 'npm:@supabase/supabase-js@2';
import { RoomServiceClient, WebhookReceiver } from 'npm:livekit-server-sdk@2';
Deno.serve(async (req) => {
  const secret = Deno.env.get('GROUP_SWEEP_SECRET');
  if (req.method !== 'POST') return new Response(null, { status: 403 });
  let selected: string | undefined;
  if (!secret || req.headers.get('x-oye-secret') !== secret) {
    try {
      const receiver = new WebhookReceiver(Deno.env.get('SFU_KEY')!, Deno.env.get('SFU_SECRET')!);
      const event = await receiver.receive(await req.text(), req.headers.get('authorization') || '');
      if (event.event !== 'participant_joined' || !event.room?.name)
        return new Response(null, { status: 204 });
      selected = event.room.name;
    } catch {
      return new Response(null, { status: 403 });
    }
  }
  const url = Deno.env.get('SFU_URL');
  if (!url?.startsWith('wss://')) return new Response(null, { status: 503 });
  const service = new RoomServiceClient(
    url.replace(/^wss:/, 'https:'),
    Deno.env.get('SFU_KEY')!,
    Deno.env.get('SFU_SECRET')!,
  );
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const rooms = selected ? [{ name: selected }] : await service.listRooms();

  let ended = 0,
    removed = 0,
    failed = 0;
  for (const { name } of rooms) {
    if (!/^oye-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(name)) continue;
    try {
      const cid = name.slice(4);
      const { data: known } = await sb
        .from('group_calls')
        .select('id')
        .eq('id', cid)
        .maybeSingle()
        .throwOnError();
      if (!known) continue;
      const { data: members } = await sb.rpc('reconcile_group', { cid }).throwOnError();
      if (!Array.isArray(members)) throw Error();
      if (!members.length) {
        await service.deleteRoom(name);
        ended++;
        continue;
      }
      for (const p of await service.listParticipants(name)) {
        if (!members.includes(p.identity)) {
          await service.removeParticipant(name, p.identity);
          removed++;
        }
      }
    } catch {
      failed++;
    }
  }
  return Response.json({ ended, removed, failed }, { status: failed ? 502 : 200 });
});
