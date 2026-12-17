import { writeFileSync } from 'node:fs';
import { RUNTIME_CONFIG } from '../src/config/runtimeConfig.js';
import { pathToFileURL } from 'node:url';
export function validate(cfg) {
  const { environment, supabaseUrl, supabaseAnonKey, appDomain, vapidPublic, relayOnly } = cfg;
  const ensure = (ok, label) => {
    if (!ok) throw Error('Invalid ' + label);
  };
  ensure(['development', 'staging', 'production'].includes(environment), 'environment');
  for (const [value, local] of [
    [supabaseUrl, false],
    [appDomain, true],
  ]) {
    let u;
    try {
      u = new URL(value);
    } catch {
      throw Error('Missing or invalid origin');
    }
    ensure(
      u.origin === value &&
        (u.protocol === 'https:' ||
          (local &&
            environment === 'development' &&
            /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(value))),
      'origin (use HTTPS without trailing slash)',
    );
  }
  let anon = false;
  if (/^[\w-]+\.[\w-]+\.[\w-]+$/.test(supabaseAnonKey)) {
    try {
      const jwt = JSON.parse(Buffer.from(supabaseAnonKey.split('.')[1], 'base64url'));
      anon = jwt.role === 'anon' && (!jwt.ref || jwt.ref === new URL(supabaseUrl).hostname.split('.')[0]);
    } catch {}
  }
  ensure(anon || /^sb_publishable_[a-zA-Z0-9_-]{20,}$/.test(supabaseAnonKey), 'public key');
  ensure(
    !vapidPublic || (/^B[\w-]{86}$/.test(vapidPublic) && Buffer.from(vapidPublic, 'base64url')[0] === 4),
    'VAPID public key',
  );
  ensure(typeof relayOnly === 'boolean', 'relay policy');
  return cfg;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const e = process.env,
    check = process.argv.includes('--check');
  const cfg = validate(
    check
      ? RUNTIME_CONFIG
      : {
          environment: e.OYE_ENV,
          supabaseUrl: e.OYE_SUPABASE_URL,
          supabaseAnonKey: e.OYE_SUPABASE_ANON_KEY,
          appDomain: e.OYE_APP_DOMAIN,
          vapidPublic: e.OYE_VAPID_PUBLIC || '',
          relayOnly: { true: true, false: false }[e.OYE_RELAY_ONLY],
          mobileAppId: 'com.oye.messenger',
          summaryEndpoint: '',
        },
  );
  if (!check)
    writeFileSync(
      'src/config/runtimeConfig.js',
      'export const RUNTIME_CONFIG = ' + JSON.stringify(cfg, null, 2) + ';\n',
    );
  console.log('Validated public settings for', cfg.environment, 'Push key present', !!cfg.vapidPublic);
}
