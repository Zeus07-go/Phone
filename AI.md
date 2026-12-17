# OYE 1.2.2 AI setup

No source changes are needed. Use an isolated project with the database steps in [README](README.md) completed. Run these commands from oye-production with Node 24 and the Supabase CLI. The supplied build is unconfigured.

## Public client

For a new installation run the following once. Preserve existing environment files on upgrade.

```powershell
npm ci
Copy-Item .env.example .env
notepad .env
```

Set OYE_SUPABASE_URL to https://PROJECT_REF.supabase.co and OYE_SUPABASE_ANON_KEY to the project's publishable or anon key. For local testing keep OYE_ENV=development and OYE_APP_DOMAIN=http://127.0.0.1:5173. Use the HTTPS app origin for staging. Keep provider secrets out of this file.

```powershell
npm run configure
npm run check:config
npm run build:www
Copy-Item .server.env.example .server.env
notepad .server.env
```

## Server only

Edit .server.env locally. Choose trusted HTTPS endpoints and models enabled for your provider account. These template values are examples. Check entitlement, retention and cost before use.

| Slot | URL | Model | Secret |
|---|---|---|---|
| Primary summary | PRIMARY_URL=https://generativelanguage.googleapis.com/v1beta/openai/chat/completions | PRIMARY_MODEL=gemini-2.5-flash | PRIMARY_KEY from Gemini |
| Optional fallback | FALLBACK_URL=https://api.openai.com/v1/chat/completions | FALLBACK_MODEL=gpt-4o-mini | FALLBACK_KEY from the fallback account |
| Optional transcription | STT_URL=https://api.openai.com/v1/audio/transcriptions | STT_MODEL=whisper-1 | STT_KEY from the speech provider |

Use OpenAI-compatible chat completions with JSON output and bearer authentication. Speech requires multipart audio transcription with JSON text output. Leave unused keys blank on a fresh install. Before uploading, remove unrelated blank lines containing settings you want to preserve on an existing project. Keep the file private. Generate a separate AI_DIAGNOSTIC_SECRET with the following command and paste the result into .server.env.

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
supabase login
$ref = Read-Host 'Same staging project reference as in .env'
supabase secrets set --env-file .server.env --project-ref $ref
.\scripts\deploy.ps1 -ProjectRef $ref
node --env-file=.server.env scripts/check-ai.mjs $ref
```

The deployment script updates all ten functions. For an AI-only function update after initial installation use the following commands. To rotate provider settings alone repeat the secrets command and diagnostic.

```powershell
supabase functions deploy summarize-ribbon --project-ref $ref --no-verify-jwt
supabase functions deploy transcribe --project-ref $ref --no-verify-jwt
node --env-file=.server.env scripts/check-ai.mjs $ref .\sample.wav
```

The optional last argument sends a real, short non-sensitive spoken WAV file. Diagnostics can incur charges. Check **Verified** for each intended slot individually. One successful slot can give a successful exit code. For HTTP errors check the project, function versions and matching diagnostic secret. For provider failures check model access, key, endpoint, JSON support and quota. The diagnostic bypasses conversation input and cannot prove consent or chat delivery.

## Test a conversation

1. Run `npm run dev` and sign in to two separate approved accounts. Create a Direct conversation. Enable External AI in Settings. Each member must open Search & info → Privacy & keys → Allow external AI.
2. Send two ordinary encrypted text messages such as “Confirmed we meet at noon” and “Action for Sam — reserve the room by Friday”. Select both with Fold and open the resulting ribbon. Check Persistent Summary for PRIMARY or FALLBACK and inspect the supporting messages. An on-device result alone does not verify provider use.
3. Withdraw consent on one account and fold fresh messages. Confirm local results. For speech, record a short voice note, choose Transcribe and review the disclosure before sending.
4. Without keys leave External AI off. Local extraction and search remain available. Consented analysis can send up to 24 masked text excerpts of 500 characters each plus 240 characters of room goal. Masking is imperfect. Speech sends audio separately. Never use confidential test material.
