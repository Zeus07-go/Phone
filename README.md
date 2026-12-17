# OYE 1.2.2 web | Operator guide

**Staging candidate for synthetic data.** The prebuilt public app in www intentionally has blank service settings. It will show setup until configured. No infrastructure has been provisioned. Read [release evidence](REPORT.md) and [security and architecture](SECURITY.md) before inviting users. The history folder contains obsolete Beta 1 material.

For a 1.2.1 staging upgrade apply only supabase/migrations/011_web.sql. From 1.2.0 apply 010_social.sql first. Refresh supabase/schedule.sql, update all Edge functions and add the alerts and group_events webhooks below. See [AI setup and diagnostics](AI.md) and [current results](REPORT.md). Previous release notes are archived under history.

## Windows PowerShell

Install Node 24, npm, Python 3 and Chrome. Extract the ZIP and open PowerShell in oye-production. Browser tests use a local fixture and simulated media.

```powershell
npm ci
npm test
npm run test:browser
Copy-Item .env.example .env
notepad .env
npm run configure
npm run check:config
npm run dev
```

Use http://127.0.0.1:5173/ . Stop with Ctrl+C. Tests work before configuration. Only run configure after filling the public values. It rewrites src/config/runtimeConfig.js. Builds replace www. For Edge use `$env:BROWSER='msedge'` before the browser test. Chrome was the tested browser.

| Setting | Value |
|---|---|
| OYE_ENV | development, staging or production. Use separate backend projects, secrets, browser profiles and domains for each. |
| OYE_SUPABASE_URL | HTTPS project origin without trailing slash |
| OYE_SUPABASE_ANON_KEY | Supabase publishable key or legacy anon JWT only |
| OYE_APP_DOMAIN | Exact HTTPS web origin, no path or trailing slash. Development also accepts HTTP localhost or 127.0.0.1 |
| OYE_VAPID_PUBLIC | Optional uncompressed P-256 public key, base64url without padding |
| OYE_RELAY_ONLY | true to require TURN for direct calls, otherwise false |

Validation checks shape and role locally. It cannot prove control of a domain, validity of credentials or provider availability. Never place private values in browser settings. A saved operator configuration overrides those values in that browser. Use a separate operator profile.

## Install or upgrade Supabase

1. Use an isolated Supabase staging project. For an upgrade, snapshot Auth, database, functions, secrets and private objects, prove restore in isolation, export end-user recovery material and suspend traffic, old clients, webhooks and cron. Inspect existing policies, custom grants, object URLs, room invite codes and pending drops. Use a maintenance window. Do not apply these scripts to a live production project without explicit approval.
2. **Fresh project** — in SQL Editor run supabase/schema.sql, policies.sql, storage.sql, then every file in supabase/migrations from 001 through 011 in order, once. The baseline assumes standard Supabase roles, API grants, Auth, Storage and supabase_realtime. Keep access closed until all migrations are applied.
3. **Beta 1 with 001–004 already applied** — run only 005_private.sql, 006_lifecycle.sql, 007_signaling.sql, 008_devices.sql, 009_retention.sql, 010_social.sql and 011_web.sql, in order. Confirm each transaction committed. Do not replay the baseline. The SQL files use the supplied numbering scheme, not the Supabase CLI timestamp convention. Review the legacy transition below before enabling jobs.
4. Check RLS as three ordinary identities, private buckets, schema cache, Realtime publication and effective client privileges. Confirm that messages, membership, calls and group_calls update in two browsers. Check Auth URLs and add exact web callbacks. Configure SMTP, email confirmation, SMS provider, phone signup, secure changes with old and new verification, five-minute OTP expiry and server-side resend, verification and abuse limits. Client cooldowns alone are insufficient. SMS and SMTP can incur charges. See [Auth configuration](https://supabase.com/docs/guides/auth/phone-login) and [rate limits](https://supabase.com/docs/guides/auth/rate-limits). Link an existing identity before creating another account.
5. Enable Cron, run supabase/schedule.sql once and inspect cron.job and cron.job_run_details. Ensure only one oye-minute job is active. This drives mode windows, Park, room closure, calls and message purge. Monitor failed drops and media_cleanup separately.
6. If an operator is necessary, verify the account UUID independently before setting its profile role to admin in SQL Editor. Run `npm run admin` locally and visit /admin.html. Stop the server and run `npm run build:www` to restore the public build. Host administrative tools separately with access controls. Do not upload the operator build.

### Legacy and rollback

Beta history, attachments, summaries and old exports can contain plaintext. Keep them classified as legacy and restrict access. The migrations do not silently re-encrypt, purge or retroactively authenticate them. Review sensitive history before adding members. Recreate pending legacy drops using the upgraded client after confirming the recipient list. Old jobs can fail validation. Let users export or resolve old unsent items on their original browser. Require every member to initialize a device before sending. Retire older clients and cached service workers. Rotate inherited invitations and review previously issued media URLs.

If validation fails, isolate the project, stop jobs and new sends, preserve new ciphertext and device records, then restore the tested snapshot, matched backend and client on an isolated origin. Reconcile post-snapshot transactions separately. Older clients cannot read new ciphertext. Never downgrade policies on a populated upgraded system. Clearing browser site data can permanently remove keys.

## Functions and services

Use the Supabase CLI with an account authorized for the chosen staging project. Supply secrets through the dashboard or a protected local .server.env copied from .server.env.example. Leave unused integrations unset. Standard SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY come from the Edge environment. The deployment script validates a standard Supabase origin and targets functions only. Each function authenticates inside its handler through Auth, a user-scoped RPC or its private webhook header. The script disables gateway JWT verification for these handlers. Retest unauthenticated denial after deployment.

```powershell
supabase login
$ref = Read-Host 'Staging project reference'
.\scripts\deploy.ps1 -ProjectRef $ref -WhatIf
supabase secrets set --env-file .server.env --project-ref $ref
.\scripts\deploy.ps1 -ProjectRef $ref
npm run check:config
npm run build:www
```

| Integration | Operator action and acceptance check |
|---|---|
| Direct calls | Set STUN_URL, TURN_URLS with comma-separated turn and turns URLs, and TURN_SECRET matching a coturn REST secret. Configure TLS, firewall relay range, peer restrictions and quotas. Test relay-only from two networks and inspect the selected ICE pair. Bandwidth and hosting cost money. |
| Group calls | Use a LiveKit deployment with WSS and HTTPS room service at the same host. Set SFU_URL to its wss origin, SFU_KEY and SFU_SECRET. Schedule a private POST every minute to functions/v1/group-sweep with x-oye-secret matching a dedicated GROUP_SWEEP_SECRET. For prompt revocation add a public.group_events INSERT webhook to the same endpoint with the same secret header. Configure LiveKit to send signed participant_joined events directly to that endpoint with its signing key matching SFU_KEY and SFU_SECRET. Use a dedicated LiveKit project. Host heartbeat lapses over three minutes can close the call. Test three participants, host ending, unauthorized token denial, member removal and cleanup after crash. Provision relay capacity and budget for media traffic. |
| Push | Generate a VAPID pair offline. Set VAPID_PUBLIC, VAPID_PRIVATE, VAPID_SUBJECT as a mailto URI and a random HOOK_SECRET. Match the public value in .env. Enable push_enabled in site_settings. Add INSERT webhooks for public.messages, public.calls, public.group_calls and public.alerts. POST to https://PROJECT_REF.supabase.co/functions/v1/push-notify with x-oye-secret equal to HOOK_SECRET. Avoid webhook body logs. Opt in from Settings, test mute, Latch, expired calls and background delivery. |
| Object deletion | Set a different random PURGE_SECRET. Configure a private scheduler to POST every minute to https://PROJECT_REF.supabase.co/functions/v1/purge-media with x-oye-secret equal to PURGE_SECRET. Use a secret store for the header. Check removed and pending counts and alert on persistent backlog. No object purge occurs from Cron SQL alone. |
| Summary | Set PRIMARY_URL to the Gemini OpenAI-compatible chat completions endpoint in the template. Select PRIMARY_MODEL and PRIMARY_KEY only after a successful model entitlement and structured JSON test. Configure FALLBACK_URL, FALLBACK_MODEL and FALLBACK_KEY for a trusted compatible provider. Check [pricing](https://ai.google.dev/gemini-api/docs/pricing), [limits](https://ai.google.dev/gemini-api/docs/rate-limits), [retirements](https://ai.google.dev/gemini-api/docs/deprecations) and data terms for the account. No Gemini 2.5 availability or free access is assumed. Test a denied request before consent and fallback on bad output. |
| Transcription | Set STT_URL to an HTTPS multipart transcription endpoint accepting file, model and optional language, STT_MODEL and STT_KEY. Expect JSON with a text field. Test recordings under 10 MiB, denied consent, invalid codecs and timeouts. Review audio retention and billing first. |

Serve only www at the HTTPS origin root. Disable directory listing, set nosniff, Referrer-Policy no-referrer and frame-ancestors 'none' via a CSP response header. Narrow network origins for your services. Revalidate index.html, sw.js and runtimeConfig.js at every release. Keep hashed inline scripts intact. Confirm the public host returns 404 for admin.html, .env, supabase and node_modules. Check PWA installation and upgrade on actual target browsers. Repeat the acceptance checks in REPORT.md before considering production.

