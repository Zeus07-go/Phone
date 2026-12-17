import test from 'node:test';
import assert from 'node:assert/strict';
import { route, command } from '../supabase/functions/_shared/rules.js';
import { detectAutoFoldCandidate, buildAdaptiveSummaryLocal } from '../src/services/compressionEngine.js';
import { speechService as speech } from '../src/services/speechService.js';
test('mode and mute precedence', () => {
  for (const id of ['class', 'deep', 'custom']) {
    const mode = { id, batchDigest: true, allowLatch: true },
      sp = { id: 'x', pinned: true };
    assert.equal(route(mode, sp, {}).digest, true);
    assert.equal(route(mode, sp, { allowed: { [id]: ['x'] } }).notify, true);
    sp.muted = true;
    assert.equal(route(mode, sp, { allowed: { [id]: ['x'] } }).notify, false);
    assert.equal(route(mode, sp, {}, true).notify, true);
    assert.equal(route({ ...mode, allowLatch: false }, sp, {}, true).notify, false);
  }
  assert.equal(route({ id: 'open' }, {}, {}).notify, true);
});
test('driving scopes and confirmation', () => {
  const sp = { kind: 'circle', id: 'x' },
    read = (rules) => route({ autoTts: true }, sp, rules).read;
  assert.ok(read({ scope: 'all' }));
  assert.ok(!read({ scope: 'direct' }));
  assert.ok(!read({ scope: 'pinned' }));
  assert.ok(!read({ scope: 'pinned', selected: ['x'] }));
  assert.ok(read({ scope: 'selected', selected: ['x'] }));
  assert.ok(!read({ scope: 'all', exclude: ['x'] }));
  assert.ok(!route({ allowLatch: true, batchDigest: true }, sp, { trustedOnly: true }, true).notify);
  assert.equal(command('OYE, resume reading.', 'ready'), 'resume reading');
  sp.pinned = true;
  assert.ok(read({ scope: 'pinned' }));
  sp.muted = true;
  assert.ok(!read({ scope: 'all' }));
  assert.ok(read({ scope: 'all', readMuted: true }));
  assert.equal(command('oye send it', 'ready'), undefined);
  assert.equal(command('Please OYE stamp it', 'ready'), undefined);
  assert.equal(command('OYE, send it.', 'review'), 'send it');
  assert.equal(command('OYE cancel', 'recording'), 'cancel');
  assert.equal(command('OYE, stamp it', 'off'), undefined);
});
test('speech retains queued messages and announces sender first', () => {
  const out = [];
  globalThis.window = {
    speechSynthesis: {
      cancel() {},
      speak(u) {
        out.push(u);
      },
    },
  };
  globalThis.SpeechSynthesisUtterance = class {
    constructor(text) {
      this.text = text;
    }
  };
  for (const id of ['one', 'two', 'three']) speech.enqueue({ id, text: id, prefixName: 'Ada' });
  for (let i = 0; i < 3; i++) out[i].onend();
  assert.deepEqual(
    out.map((u) => u.text),
    ['Ada says: one', 'Ada says: two', 'Ada says: three'],
  );
  assert.ok(!speech.applySmartFilter('OTP 123456').includes('123456'));
});
test('fold preserves anchors and questions', () => {
  const list = Array.from({ length: 15 }, (_, createdAt) => ({
    text: 'Meet tomorrow?',
    senderName: 'A',
    createdAt,
  }));
  list[1].stamped = true;
  list[2].pending = true;
  list[3].inked = {};
  const fold = detectAutoFoldCandidate(list);
  assert.ok(fold.every((m) => !m.inked && !m.pending && !m.stamped));
  assert.match(buildAdaptiveSummaryLocal(list).points[0], /^Question/);
});

test('local excerpts, time and file references follow original IDs', () => {
  const r = buildAdaptiveSummaryLocal([
    { id: 'one', text: 'Confirmed: Tomorrow', attachments: [{ name: 'agenda.pdf' }], senderName: 'A' },
  ]);
  assert.equal(r.points.length, r.sources.length);
  assert.ok(r.sources.every((ids) => ids[0] === 'one'));
});
