import { serve, env } from '../_shared/user.ts';
const formats: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/flac': 'flac',
};
const configured = () =>
  !!env('STT_KEY') && !!env('STT_MODEL') && (!env('STT_URL') || env('STT_URL').startsWith('https://'));
async function recognize(file: File, language: string, signal: AbortSignal) {
  const ext = formats[file.type.split(';')[0]];
  if (!ext || !file.size || file.size > 10485760) throw Error();
  const form = new FormData();
  form.set('file', file, 'note.' + ext);
  form.set('model', env('STT_MODEL'));
  if (/^[a-z]{2}$/.test(language)) form.set('language', language);
  const r = await fetch(env('STT_URL') || 'https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env('STT_KEY') },
    body: form,
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  });
  if (!r.ok) throw Error();
  const { text } = await r.json();
  if (typeof text !== 'string' || !text.trim()) throw Error();
  return { text: text.slice(0, 50000) };
}
serve(
  async (req: Request, sb: any) => {
    if (!configured()) return { error: 'Transcription needs a server key, model and HTTPS endpoint.' };
    if (req.headers.get('content-type')?.includes('application/json')) return { configured: true };
    if (Number(req.headers.get('content-length')) > 12582912) throw Error();
    const form = await req.formData(),
      file = form.get('file');
    if (!(file instanceof File) || !(await sb.rpc('ai_allowed', { sid: form.get('sid') })).data)
      throw Error();
    await sb.rpc('ai_budget').throwOnError();
    return recognize(file, String(form.get('language')), req.signal);
  },
  async (req: Request) => {
    if (!configured()) return { error: 'Missing STT settings' };
    if (Number(req.headers.get('content-length')) > 10485760) return { error: 'Sample too large' };
    const file = new File([await req.blob()], 'sample', {
      type: req.headers.get('content-type') || 'audio/wav',
    });
    await recognize(file, '', req.signal);
    return { STT: 'Verified' };
  },
);
