import { createClient } from 'npm:@supabase/supabase-js@2';
import { SignJWT, importPKCS8 } from 'npm:jose@6';
import webpush from 'npm:web-push@3';
import { route } from '../_shared/rules.js';
const env = (k: string) => Deno.env.get(k)!;
async function fcm() {
  const account = JSON.parse(env('FCM_ACCOUNT'));
  const url = 'https://oauth2.googleapis.com/token';
  const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/firebase.messaging' })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(account.client_email)
    .setAudience(url)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(await importPKCS8(account.private_key, 'RS256'));
  const res = await fetch(url, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  if (!res.ok) throw Error();
  return {
    access: (await res.json()).access_token,
    url: 'https://fcm.googleapis.com/v1/projects/' + account.project_id + '/messages:send',
  };
}
Deno.serve(async (req) => {
  if (!env('HOOK_SECRET') || req.headers.get('x-oye-secret') !== env('HOOK_SECRET'))
    return new Response(null, { status: 403 });
  try {
    const hook = await req.json();
    const alert = hook.table === 'alerts';
    const group = hook.table === 'group_calls',
      call = group || hook.table === 'calls';
    if (hook.type !== 'INSERT' || (!call && !alert && hook.table !== 'messages')) throw Error();
    const sb = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'));
    const { data: r } = await sb
      .from(hook.table)
      .select(
        alert
          ? 'recipient,kind,space_id,created_at'
          : group
            ? 'space_id,host,ended_at,created_at'
            : call
              ? 'space_id,caller,callee,created_at,state'
              : 'space_id,sender_id,priority,created_at,expires_at',
      )
      .eq('id', hook.record.id)
      .single()
      .throwOnError();
    const urgent = !call && r.priority === 'oye',
      ttl = call ? 60 : urgent ? 300 : 3600;
    const remaining = Math.floor(ttl - (Date.now() - Date.parse(r.created_at)) / 1000);
    if (
      remaining <= 0 ||
      (group ? r.ended_at : call && r.state !== 'ringing') ||
      (r.expires_at && Date.parse(r.expires_at) <= Date.now())
    )
      return Response.json({ expired: true });
    const { data: settings } = await sb.from('site_settings').select('push_enabled').single().throwOnError();
    if (!settings.push_enabled) return Response.json({ disabled: true });
    let members: any[];
    if (alert) {
      const { data: p } = await sb
        .from('profiles')
        .select('active_mode,driving_rules,prefs')
        .eq('id', r.recipient)
        .single()
        .throwOnError();
      if (r.space_id) {
        const { data: pref } = await sb
          .from('space_members')
          .select('muted,remind')
          .eq('user_id', r.recipient)
          .eq('space_id', r.space_id)
          .maybeSingle()
          .throwOnError();
        if (!pref?.remind || pref.muted) return Response.json({ skipped: true });
      }
      members = [{ profiles: p, user_id: r.recipient }];
    } else {
      const result = await sb
        .from('space_members')
        .select('user_id,muted,pinned,profiles(active_mode,driving_rules,prefs)')
        .eq('space_id', r.space_id)
        .neq('user_id', group ? r.host : call ? r.caller : r.sender_id)
        .throwOnError();
      members = result.data || [];
    }
    let auth,
      delivered = 0,
      failed = 0;
    for (const m of members as any[]) {
      if (call && (m.profiles.prefs?.noCalls || (!group && m.user_id !== r.callee))) continue;
      if (!alert) {
        const actor = group ? r.host : call ? r.caller : r.sender_id;
        const { data: blocks } = await sb
          .from('contacts')
          .select('owner')
          .in('owner', [actor, m.user_id])
          .in('peer', [actor, m.user_id])
          .eq('blocked', true)
          .throwOnError();
        if (blocks.length) continue;
      }
      const id = m.profiles.active_mode;
      let mode = { id, batchDigest: ['deep', 'class'].includes(id), allowLatch: true };
      if (!['open', 'driving', 'deep', 'class'].includes(id)) {
        const { data } = await sb
          .from('custom_modes')
          .select('*')
          .eq('user_id', m.user_id)
          .eq('id', id)
          .single();
        if (!data) continue;
        mode = { id, batchDigest: data.batch_digest, allowLatch: data.allow_latch };
      }
      const decision = route(mode, { ...m, id: r.space_id }, m.profiles.driving_rules, urgent);
      if (!decision.notify && !(alert && ['pending', 'login'].includes(r.kind))) continue;
      const { data: devices } = await sb
        .from('device_tokens')
        .select('token,platform')
        .eq('user_id', m.user_id)
        .throwOnError();
      const notification = {
        title: 'OYE',
        body: alert
          ? r.kind === 'login'
            ? 'New sign-in to OYE'
            : r.kind === 'pending'
              ? 'Device approval requested'
              : r.kind === 'contact'
                ? 'New contact request'
                : 'A room closes within an hour'
          : group
            ? 'Incoming group call'
            : call
              ? 'Incoming call'
              : decision.override
                ? 'Urgent OYE alert'
                : 'New message',
      };
      for (const { token, platform } of devices) {
        try {
          if (platform === 'android') {
            auth ??= await fcm();
            const response = await fetch(auth.url, {
              method: 'POST',
              headers: { Authorization: 'Bearer ' + auth.access, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                message: {
                  token,
                  notification,
                  android: {
                    priority: decision.override || call ? 'high' : 'normal',
                    ttl: remaining + 's',
                    notification: { channel_id: decision.override || call ? 'urgent' : 'messages' },
                  },
                },
              }),
            });
            if (!response.ok) throw Error();
          } else if (platform === 'web') {
            const sub = JSON.parse(token);
            const u = new URL(sub.endpoint);
            if (
              u.protocol !== 'https:' ||
              u.port ||
              u.username ||
              u.password ||
              !['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'].includes(
                u.hostname,
              )
            )
              throw Error();
            await webpush.sendNotification(
              sub,
              JSON.stringify({
                ...notification,
                call,
                silent: !decision.sound,
                priority: decision.override ? 'oye' : 'normal',
              }),
              {
                TTL: remaining,
                urgency: decision.override || call ? 'high' : 'normal',
                vapidDetails: {
                  subject: env('VAPID_SUBJECT'),
                  publicKey: env('VAPID_PUBLIC'),
                  privateKey: env('VAPID_PRIVATE'),
                },
              },
            );
          } else continue;
          delivered++;
        } catch {
          failed++;
        }
      }
    }
    return Response.json({ delivered, failed }, { status: failed ? 502 : 200 });
  } catch {
    return new Response(null, { status: 500 });
  }
});
