import { serve, env } from '../_shared/user.ts';
import { AccessToken } from 'npm:livekit-server-sdk@2';
serve(async (req: Request, sb: any, user: any) => {
  const { cid } = await req.json();
  const { data } = await sb.rpc('group_access', { cid }).throwOnError();
  if (!data || !env('SFU_URL')?.startsWith('wss://') || !env('SFU_KEY') || !env('SFU_SECRET')) throw Error();
  const token = new AccessToken(env('SFU_KEY'), env('SFU_SECRET'), { identity: user.id, ttl: '90s' });
  token.addGrant({
    roomJoin: true,
    room: 'oye-' + data,
    canPublish: true,
    canSubscribe: true,
    canPublishData: false,
  });
  return { url: env('SFU_URL'), token: await token.toJwt() };
});
