import { readFileSync } from 'node:fs';
const ref = process.argv[2];
if (!/^[a-z0-9]{20}$/.test(ref) || !process.env.AI_DIAGNOSTIC_SECRET)
  throw Error('Pass the project ref and set AI_DIAGNOSTIC_SECRET in .server.env');
async function check(name, body, type) {
  const result = await fetch('https://' + ref + '.supabase.co/functions/v1/' + name, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(45000),
    headers: { 'x-oye-diagnostic': process.env.AI_DIAGNOSTIC_SECRET, 'content-type': type },
    body,
  });
  if (!result.ok)
    throw Error(
      'Diagnostic failed (' +
        result.status +
        '). Verify deployed functions, diagnostic secret and provider settings.',
    );
  const report = await result.json();
  console.log(report);
  if (!Object.values(report).includes('Verified')) process.exitCode = 1;
}
await check('summarize-ribbon', '{}', 'application/json');
if (process.argv[3]) await check('transcribe', readFileSync(process.argv[3]), 'audio/wav');
