import { serve, env } from '../_shared/user.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { readKey, verify, createMessage, readSignature } from 'npm:openpgp@6.3.3';
serve(async (req: Request, sb: any, user: any) => {
  const { actor, target, approve, time, signature } = await req.json();
  if (typeof approve !== 'boolean' || !Number.isFinite(time) || Math.abs(Date.now() - time) > 120000)
    throw Error();
  const { data } = await sb
    .from('devices')
    .select('armour')
    .eq('fp', actor)
    .eq('status', 'active')
    .single()
    .throwOnError();
  const key = await readKey({ armoredKey: data.armour });
  if (key.getFingerprint() !== actor) throw Error();
  const text = JSON.stringify(['oye-device-1', user.id, actor, target, approve, time]);
  const proof = await verify({
    message: await createMessage({ text }),
    verificationKeys: key,
    signature: await readSignature({ armoredSignature: signature }),
    expectSigned: true,
  });
  await proof.signatures[0].verified;
  const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'));
  await admin.rpc('signed_action', { account: user.id, actor, target, approve }).throwOnError();
  return { ok: true };
});
