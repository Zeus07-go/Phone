import { zipSync } from '../vendor.js';
import { store, escapeHtml as h } from '../state/store.js';
import { dialog } from './Tools.js';
import { download } from '../services/vault.js';
import { fact, eligible } from '../services/insights.js';

export function receipt(space) {
  const msgs = store.state.messages[space.id].filter(eligible);
  const images = msgs.flatMap((m) =>
    (m.attachments || [])
      .filter((a) => a.kind === 'image' && a.url?.startsWith('blob:'))
      .map((a) => ({ ...a, source: m.id })),
  );
  const answered = new Set(
    msgs
      .filter((m) => ['Resolved', 'Completed'].includes(fact(m).kind))
      .map((m) => fact(m).ai?.related)
      .filter(Boolean),
  );
  const rows = msgs.flatMap((m) => {
    const f = fact(m),
      files = (m.attachments || []).filter((a) => a.kind !== 'image').map((a) => a.name);
    if (
      !m.stamped &&
      !files.length &&
      ![
        'Decision',
        'Confirmed change',
        'Question',
        'Action',
        'Completed',
        'Event',
        'Proposed event',
        'Location',
        'Deadline',
        'Resolved',
        'Link',
      ].includes(f.kind) &&
      !f.text.includes('https://')
    )
      return [];
    return [
      {
        source: m.id,
        kind: answered.has(m.id) ? 'Answered or completed' : f.kind,
        authorId: m.senderId,
        author: m.senderName,
        text: f.text,
        files,
        stamp: m.stamped,
      },
    ];
  });
  const dates = [msgs[0]?.createdAt, space.receipt?.dissolvedAt || space.expiresAt]
    .filter(Boolean)
    .map((t) => new Date(t).toLocaleDateString())
    .join(' – ');
  const d = dialog(
    'Room receipt',
    `<p>Choose what to include. Exports are readable outside OYE.</p>
 <details><summary>Choose participants and attribution</summary>${space.memberProfiles.map((p, i) => `<label class="insight-row"><input type="checkbox" data-person="${i}"> ${h(p.display_name)}</label>`).join('')}</details><small>Names inside messages and photographs may still appear.</small>
 <details><summary>Choose highlights and photographs</summary>
 ${rows.map((r, i) => `<label class="insight-row"><input type="checkbox" data-row="${i}" checked> ${h(r.kind)} · ${h(r.text.slice(0, 100) || r.files.join(', '))}</label>`).join('')}
 <div class="tool-row">${images.map((a, i) => `<label><input type="checkbox" data-photo="${i}"><img width="88" alt="${h(a.name)}" src="${h(a.url)}"></label>`).join('')}</div></details>
 <div class="tool-row"><button id="expand">Expand</button><button id="png">Save PNG</button><button id="pdf">Print / PDF</button><button id="json">JSON</button><button id="share" hidden>Share PNG</button></div><div id="receipt-pages"></div>`,
  );
  d.classList.add('receipt-dialog');
  const pages = d.querySelector('#receipt-pages'),
    status = d.querySelector('[role=status]');
  let record,
    files = [],
    generation = 0;
  const update = async () => {
    const version = ++generation;
    files = [];
    pages.replaceChildren();
    status.textContent = 'Preparing preview…';
    const people = [...d.querySelectorAll('[data-person]:checked')].map(
      (c) => space.memberProfiles[c.dataset.person],
    );
    const named = people.length > 0;
    const photos = [...d.querySelectorAll('[data-photo]:checked')].map((c) => images[c.dataset.photo]);
    record = {
      title: space.name,
      goal: space.goal,
      dates,
      participants: people.map((p) => p.display_name),
      highlights: [...d.querySelectorAll('[data-row]:checked')].map((c) => ({
        ...rows[c.dataset.row],
        authorId: undefined,
        author: people.some((p) => p.id === rows[c.dataset.row].authorId)
          ? rows[c.dataset.row].author
          : undefined,
      })),
      photos: photos.map((a) => ({ source: a.source, name: a.name })),
    };
    let ctx, y;
    function page() {
      const canvas = document.createElement('canvas');
      canvas.width = 900;
      canvas.height = 1220;
      pages.append(canvas);
      ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff9ed';
      ctx.fillRect(0, 0, 900, 1220);
      ctx.fillStyle = '#163e39';
      ctx.fillRect(0, 0, 900, 104);
      ctx.fillStyle = '#fff9ed';
      ctx.font = 'bold 34px Georgia';
      ctx.fillText('OYE    /    Room receipt', 54, 66);
      ctx.font = '22px Arial';
      ctx.fillText(String(pages.children.length).padStart(2, '0'), 805, 64);
      ctx.fillStyle = '#b1512f';
      ctx.fillRect(54, 1168, 792, 3);
      y = 165;
    }
    function line(text, size = 25, bold = false) {
      const font = (bold ? 'bold ' : '') + size + 'px ' + (size > 30 ? 'Georgia' : 'Arial');
      ctx.font = font;
      const draw = (t) => {
        if (y > 1130) page();
        ctx.font = font;
        ctx.fillStyle = bold ? '#a34124' : '#193d38';
        ctx.fillText(t, 54, y);
        y += size + 12;
      };
      let buffer = '';
      for (const word of String(text).split(/\s+/)) {
        if (ctx.measureText(buffer + word).width > 780 && buffer) {
          draw(buffer);
          buffer = '';
        }
        for (const c of word) {
          if (ctx.measureText(buffer + c).width > 780) {
            draw(buffer);
            buffer = '';
          }
          buffer += c;
        }
        buffer += ' ';
      }
      if (buffer) draw(buffer);
    }
    page();
    line(space.name, 42, true);
    line(dates);
    if (space.goal) line(space.goal);
    if (named) line(record.participants.join(' · '), 22);
    for (const r of record.highlights) {
      y += 18;
      if (y > 1070) page();
      line([r.stamp ? 'Stamped' : '', r.kind, r.author].filter(Boolean).join(' · '), 22, true);
      if (r.text) line(r.text);
      if (r.files.length) line(r.files.join(' · '), 23);
    }
    for (const [number, a] of photos.entries()) {
      const img = new Image();
      img.src = a.url;
      await img.decode();
      if (generation !== version || !d.open) return;
      const scale = Math.min(790 / img.naturalWidth, 470 / img.naturalHeight),
        height = img.naturalHeight * scale;
      if (y + height > 1140) page();
      const photo = document.createElement('canvas');
      photo.width = Math.max(1, Math.round(img.naturalWidth * scale * 1.5));
      photo.height = Math.max(1, Math.round(img.naturalHeight * scale * 1.5));
      photo.getContext('2d').drawImage(img, 0, 0, photo.width, photo.height);
      record.photos[number].image = photo.toDataURL('image/jpeg', 0.9);
      ctx.drawImage(img, 54, y, img.naturalWidth * scale, height);
      y += height + 46;
    }
    const generated = await Promise.all(
      [...pages.children].map(
        (c, i) =>
          new Promise((resolve, reject) =>
            c.toBlob((b) =>
              b
                ? resolve(new File([b], 'oye-receipt-' + (i + 1) + '.png', { type: 'image/png' }))
                : reject(Error()),
            ),
          ),
      ),
    );
    if (generation !== version) return;
    files = generated;
    d.querySelector('#png').textContent = files.length > 1 ? 'Save PNG pages (.zip)' : 'Save PNG';
    status.textContent =
      files.length + ' page(s) · Review before sharing. Selected photographs are embedded in JSON.';
    d.querySelector('#share').hidden = !navigator.canShare?.({ files });
  };
  const refresh = () =>
    update().catch(() => {
      status.textContent = 'Preview unavailable. Deselect unavailable photos and retry.';
    });
  d.onchange = refresh;
  refresh();
  d.onclick = async (e) => {
    const id = e.target.id;
    if (id === 'expand') {
      e.target.textContent = d.classList.toggle('expanded') ? 'Compact' : 'Expand';
      return;
    }
    if (!['png', 'share', 'pdf', 'json'].includes(id) || !files.length) return;
    if (store.getSpace(space.id) !== space) {
      d.close();
      return store.toast('Reopen the updated receipt.');
    }
    if (!confirm('Export the displayed content outside encrypted storage?')) return;
    if (id === 'json')
      download('receipt.json', new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' }));
    if (id === 'png') {
      if (files.length === 1) download(files[0].name, files[0]);
      else {
        const entries = await Promise.all(
          files.map(async (file) => [file.name, new Uint8Array(await file.arrayBuffer())]),
        );
        download(
          'oye-receipt-pages.zip',
          new Blob([zipSync(Object.fromEntries(entries), { level: 0 })], { type: 'application/zip' }),
        );
      }
    }
    if (id === 'pdf') window.print();
    if (id === 'share')
      try {
        await navigator.share({ files });
      } catch {
        status.textContent = 'Sharing cancelled or unavailable.';
      }
  };
}
