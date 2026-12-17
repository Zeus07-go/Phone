import { QRCode, jsQR } from '../vendor.js';
import { dialog } from './Tools.js';
import { getSupabaseClient } from '../services/supabaseClient.js';
import { escapeHtml as h } from '../state/store.js';

export async function verifyFingerprint(fp) {
  if (!/^[a-f0-9]{64}$/.test(fp)) return;
  const d = dialog(
    'Compare fingerprint',
    `<p>Compare with the code shown on the other device. The image stays in this browser. A match does not approve a key automatically.</p><canvas style="width:min(100%,300px)"></canvas><p><code>${fp}</code></p><label>Scan photo or screenshot<input type="file" accept="image/*" /></label>`,
  );
  await QRCode.toCanvas(d.querySelector('canvas'), 'oye:device:1:' + fp, {
    width: 480,
    errorCorrectionLevel: 'M',
  });
  const out = d.querySelector('[role=status]');
  d.querySelector('input').onchange = async (e) => {
    try {
      const file = e.target.files[0];
      if (!file || file.size > 16 * 1024 * 1024) throw Error();
      const img = await createImageBitmap(file);
      const scale = Math.min(1, 1800 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = img.width * scale;
      c.height = img.height * scale;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, c.width, c.height);
      img.close();
      const decoded = jsQR(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
      if (!decoded) throw Error();
      out.textContent =
        decoded.data === 'oye:device:1:' + fp
          ? 'Fingerprint matches.'
          : 'Different fingerprint. Do not approve.';
    } catch {
      out.textContent = 'Unable to read the QR. Try a clear, cropped image.';
    }
  };
}
export async function inventory() {
  const d = dialog(
    'Authentication sessions',
    '<p>Supabase session records are separate from encryption keys. A listed session may be idle. To stop other refresh sessions, use Sign out other sessions in Devices & backup.</p><section></section>',
  );
  const sb = await getSupabaseClient();
  const { data, error } = await sb.rpc('session_inventory');
  d.querySelector('section').innerHTML =
    error || !data?.length
      ? 'Session inventory unavailable for this sign-in.'
      : data
          .map(
            (x) =>
              `<article class="shelf-card"><b>${x.is_current ? 'Current session' : 'Other session'}</b> · ${new Date(x.started).toLocaleString()}<p>${h(x.agent || 'No browser information')}</p></article>`,
          )
          .join('');
}
