import test from 'node:test';
import assert from 'node:assert/strict';
import { fact, topics, catchUp, resources, completion } from '../src/services/insights.js';
const msg = (id, text, patch = {}) => ({
  id: String(id),
  spaceId: 's',
  createdAt: id * 1000,
  senderId: 'b',
  text,
  attachments: [],
  ...patch,
});
const sp = {
  id: 's',
  name: 'Museum trip',
  goal: 'Museum exhibition',
  owner: true,
  kind: 'finite',
  membership: { caught_up: new Date(0).toISOString() },
};
test('topic links a time revision, preserves edits and ignores private sources', () => {
  const r = { r: { summary: { points: ['My correction'] } } };
  const list = [
    msg(1, "Let's meet at 5 PM.", { ribbonId: 'r' }),
    msg(2, 'Actually, everyone agreed on 6 PM.'),
    msg(3, 'Changed to 7 PM', { inked: {} }),
  ];
  assert.equal(topics(list, r).get('r').items.at(-1).id, '2');
  assert.equal(fact(list[1]).kind, 'Confirmed change');
  assert.deepEqual(r.r.summary.points, ['My correction']);
  assert.equal(topics(list, r, { 2: null }).get('r').items.length, 1);
  list[1].text = 'Perhaps another day?';
  assert.equal(fact(list[1]).kind, 'Question');
  assert.equal(topics(list, r).get('r').items.length, 1);
});
test('digest ranks mentions, missed calls, deduplicates and applies cursor', () => {
  const state = {
    spaces: [sp],
    messages: {
      s: [msg(1, 'Hi'), msg(2, 'Hi'), msg(3, '@pat can you help?'), msg(4, 'Hidden', { locked: true })],
    },
    user: { id: 'a', handle: '@pat' },
    missed: [{ id: 'c', space_id: 's', created_at: new Date(4000).toISOString() }],
  };
  assert.deepEqual(
    catchUp(state)[0].items.map((m) => m.id),
    ['3', 'c', '2'],
  );
  assert.equal(
    catchUp({ ...state, spaces: [{ ...sp, membership: { caught_up: new Date(5000).toISOString() } }] })
      .length,
    0,
  );
});
test('resource duplicates, events, file search and edited sources', () => {
  const list = [
    msg(1, 'Dinner tomorrow https://example.org'),
    msg(2, 'https://example.org', { attachments: [{ kind: 'video', name: 'Trip.mp4' }] }),
  ];
  assert.equal(resources(list, '', 'links')[0].duplicates, 1);
  assert.equal(resources(list, '', 'events').length, 1);
  assert.equal(resources(list, 'trip', 'videos').length, 1);
  list[0].text = 'Removed';
  assert.equal(resources(list, '', 'events').length, 0);
});
test('completion requires owner and affirmative evidence', () => {
  assert.equal(completion(sp, [msg(1, 'Museum exhibition not finished')]), undefined);
  assert.equal(completion(sp, [msg(2, 'Museum exhibition completed')]).id, '2');
  assert.equal(completion({ ...sp, owner: false }, [msg(2, 'Museum exhibition completed')]), undefined);
});

test('new folded updates retain earlier topic links without duplicating cached entries', () => {
  const ribbons = { r: {}, later: {} },
    list = [msg(1, 'Gallery meeting at 4 PM', { ribbonId: 'r' })];
  topics(list, ribbons);
  list.push(msg(2, 'Confirmed: Gallery meeting at 6 PM', { ribbonId: 'later' }));
  for (let i = 0; i < 2; i++)
    assert.deepEqual(
      topics(list, ribbons)
        .get('r')
        .items.map((x) => x.id),
      ['1', '2'],
    );
  list.pop();
  assert.equal(topics(list, ribbons).get('r').items.length, 1);
});
