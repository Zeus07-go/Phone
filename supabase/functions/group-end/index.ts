import { serve, env } from '../_shared/user.ts';
import { RoomServiceClient } from 'npm:livekit-server-sdk@2';
serve(async (req: Request, sb: any, user: any) => {
  const { cid } = await req.json();
  const { data } = await sb
    .from('group_calls')
    .select('id,host,ended_at')
    .eq('id', cid)
    .single()
    .throwOnError();
  if (data.host !== user.id) throw Error();
  if (!data.ended_at)
    await sb
      .from('group_calls')
      .update({ ended_at: new Date().toISOString() })
      .eq('id', data.id)
      .select('id')
      .single()
      .throwOnError();
  if (!env('SFU_URL')?.startsWith('wss://')) throw Error();
  const service = new RoomServiceClient(
    env('SFU_URL').replace(/^wss:/, 'https:'),
    env('SFU_KEY'),
    env('SFU_SECRET'),
  );
  await service.deleteRoom('oye-' + data.id);
  return { ok: true };
});
