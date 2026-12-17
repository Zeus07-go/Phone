// Derived locally from signed sources. Never overwrite an edited Ribbon.
export const eligible = (m) => !m.pending && !m.locked && !m.inked && !m.legacy;
const date =
  /\b(?:today|tonight|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w* \d{1,2}|\d{1,4}[-/]\d{1,2}(?:[-/]\d{1,4})?|\d{1,2}(?::\d\d\s*(?:am|pm)?|\s*(?:am|pm)))\b/i;
const meeting =
  /\b(meet(?:ing)?|appointment|call|flight|event|dinner|lunch|party|workshop|conference|visit)\b/i;
const changed = /\b(changed|rescheduled|moved to|actually|instead|revised|update)\b/i;
const confirmed = /^(?:confirmed|decided|final):|\b(?:everyone|we all) agreed (?:on|to|that)\b/i;
const words = (t) =>
  new Set(
    (t.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []).filter(
      (x) =>
        ![
          'have',
          'will',
          'what',
          'that',
          'this',
          'your',
          'with',
          'from',
          'when',
          'they',
          'lets',
          'please',
          'confirmed',
          'decided',
          'actually',
          'agreed',
          'everyone',
          'tomorrow',
          'today',
          'about',
          'should',
          'could',
          'would',
          'there',
          'think',
          'also',
          'meeting',
          'meet',
        ].includes(x),
    ),
  );
const facts = new WeakMap();
export function fact(m) {
  const text = (m.text || m.transcript || '').trim(),
    cached = facts.get(m);
  const ai = m.semantic?.text === m.text ? m.semantic : null;
  if (cached?.text === text && cached.ai === ai) return cached;
  const timed = date.test(text),
    event = meeting.test(text),
    change = changed.test(text);
  const kind = text.includes('?')
    ? 'Question'
    : /^(rejected|declined|cancelled):/i.test(text)
      ? 'Rejected'
      : /^(resolved|answered):/i.test(text)
        ? 'Resolved'
        : /\b(maybe|perhaps|could|suggest|propose|might|not agreed|unconfirmed)\b/i.test(text)
          ? 'Suggestion'
          : confirmed.test(text)
            ? change
              ? 'Confirmed change'
              : 'Decision'
            : /\b(deadline|due by|due on)\b/i.test(text)
              ? 'Deadline'
              : /^(action|todo|assigned):|^@\S+ (?:will|to) /i.test(text)
                ? 'Action'
                : /^(venue|location|address):/i.test(text)
                  ? 'Location'
                  : change
                    ? 'Update'
                    : /^announcement:/i.test(text)
                      ? 'Announcement'
                      : event && timed
                        ? 'Event'
                        : timed
                          ? 'Date'
                          : /https?:\/\//i.test(text)
                            ? 'Link'
                            : m.attachments?.length
                              ? 'File'
                              : 'Discussion';
  const label = ai?.kind && ai.kind !== 'Discussion' && kind !== 'Question' ? ai.kind : kind;
  const result = {
    text,
    kind: label,
    timed: timed || !!ai?.deadline,
    event: event || ['Event', 'Proposed event'].includes(label),
    change: change || label === 'Confirmed change',
    keys: words(text),
    ai,
  };
  if (ai?.topic) result.keys.add('topic/' + ai.topic.toLowerCase());
  facts.set(m, result);
  return result;
}
const history = new WeakMap();
export function topics(messages, ribbons, pins = {}) {
  const sig = messages.map((m) => [
    m,
    m.createdAt,
    m.id,
    m.ribbonId,
    eligible(m),
    m.text,
    m.transcript,
    m.semantic,
    pins[m.id],
    !!ribbons[m.ribbonId],
  ]);
  const previous = history.get(messages);
  const reuse =
    previous &&
    previous.sig.length <= sig.length &&
    previous.sig.every((r, i) => r.every((v, j) => sig[i][j] === v));
  const { index, byTerm, scheduled, links } = reuse
    ? previous
    : { index: new Map(), byTerm: new Map(), scheduled: [], links: new Map() };
  for (const m of messages.slice(reuse ? previous.sig.length : 0)) {
    if (!eligible(m)) continue;
    const f = fact(m);
    if (m.ribbonId && ribbons[m.ribbonId]) {
      let t = index.get(m.ribbonId);
      if (!t) {
        t = { id: m.ribbonId, items: [], clock: false, keys: new Set() };
        index.set(t.id, t);
      }
      if (!t.clock && f.timed && f.event) {
        scheduled.push(t);
        t.clock = true;
      }
      for (const key of f.keys) {
        if (!byTerm.has(key)) byTerm.set(key, new Set());
        byTerm.get(key).add(t);
        t.keys.add(key);
      }
      t.end = m.createdAt;
      links.set(m.id, t);
      if (
        [
          'Resolved',
          'Completed',
          'Update',
          'Proposed event',
          'Resource',
          'Goal evidence',
          'Date',
          'Link',
          'File',
          'Decision',
          'Confirmed change',
          'Question',
          'Deadline',
          'Action',
          'Suggestion',
          'Rejected',
          'Location',
          'Event',
        ].includes(f.kind) &&
        (!Object.hasOwn(pins, m.id) || pins[m.id] === m.ribbonId)
      )
        t.items.push(m);
    }
    if (Object.hasOwn(pins, m.id)) {
      const manual = index.get(pins[m.id]);
      if (manual && manual.id !== m.ribbonId) {
        manual.items.push(m);
        links.set(m.id, manual);
      }
      continue;
    }
    const related = links.get(f.ai?.related);
    if (related && related.id !== m.ribbonId) {
      related.items.push(m);
      links.set(m.id, related);
      continue;
    }
    if (f.kind === 'Discussion') continue;
    const scores = new Map();
    for (const k of f.keys)
      for (const t of byTerm.get(k) || []) if (t.id !== m.ribbonId) scores.set(t, (scores.get(t) || 0) + 1);
    const ranked = [...scores].sort((a, b) => b[1] - a[1]);
    let topic = ranked[0]?.[0];
    if (ranked.length > 1 && ranked[0][1] === ranked[1][1]) continue;
    if (
      !topic &&
      f.timed &&
      f.change &&
      scheduled.length === 1 &&
      scheduled[0].id !== m.ribbonId &&
      m.createdAt - scheduled[0].end < 7 * 86400000
    )
      topic = scheduled[0];
    if (topic) {
      topic.items.push(m);
      links.set(m.id, topic);
    }
  }
  history.set(messages, { index, sig, byTerm, scheduled, links });
  return index;
}
export function catchUp(state) {
  const groups = [];
  for (const sp of state.spaces) {
    const after = Date.parse(sp.membership?.caught_up) || 0,
      items = [],
      seen = new Set();
    const add = (m, kind, score, text) => {
      const k = (m.call ? m.id : m.senderId) + '|' + kind + '|' + text.toLowerCase().trim();
      if (seen.has(k)) return;
      seen.add(k);
      items.push({ ...m, spaceName: sp.name, kind, score, text });
    };
    const resolved = new Set();
    for (const m of [...(state.messages[sp.id] || [])].reverse()) {
      if (eligible(m) && ['Resolved', 'Completed'].includes(fact(m).kind) && fact(m).ai?.related)
        resolved.add(fact(m).ai.related);
      if (resolved.has(m.id)) continue;
      if (!eligible(m) || m.dismissed || m.senderId === state.user.id || m.createdAt <= after) continue;
      const f = fact(m),
        direct =
          f.kind === 'Question' &&
          (sp.kind === 'direct' ||
            (state.user.handle && f.text.toLowerCase().includes(state.user.handle.toLowerCase())));
      const score = direct
        ? 95
        : {
            'Confirmed change': 90,
            Decision: 84,
            Deadline: 86,
            Question: 68,
            Action: 80,
            Announcement: 76,
            Update: 70,
            Event: 58,
            Link: 48,
            File: 48,
          }[f.kind] || 20;
      add(
        m,
        direct ? 'Asked you' : f.kind,
        Math.max(score, (f.ai?.relevance || 0) * 16, m.priority === 'oye' ? 100 : m.stamped ? 72 : 0),
        f.text || m.attachments?.map((a) => a.name).join(', ') || 'Voice note',
      );
    }
    for (const c of state.missed || [])
      if (c.space_id === sp.id && Date.parse(c.created_at) > after)
        add(
          { id: c.id, spaceId: sp.id, senderName: sp.name, createdAt: Date.parse(c.created_at), call: true },
          'Missed call',
          89,
          c.video ? 'Video call' : 'Audio call',
        );
    items.sort((a, b) => b.score - a.score || b.createdAt - a.createdAt);
    if (items.length) groups.push({ sp, items });
  }
  return groups.sort((a, b) => b.items[0].score - a.items[0].score);
}
export function resources(messages, term = '', category = 'all') {
  const result = [],
    seen = new Map();
  for (const m of messages) {
    if (m.pending || m.locked || m.inked) continue;
    const f = fact(m);
    function add(type, title, a) {
      if (category !== 'all' && type !== category) return;
      if (![title, m.senderName, f.text].join(' ').toLowerCase().includes(term.toLowerCase())) return;
      const k = type + '|' + (a?.storagePath || a?.id || title);
      if (seen.has(k)) {
        seen.get(k).duplicates++;
        return;
      }
      const r = { type, title, m, a, duplicates: 0 };
      seen.set(k, r);
      result.push(r);
    }
    for (const a of m.attachments || [])
      add(a.kind === 'image' ? 'photos' : a.kind === 'video' ? 'videos' : 'files', a.name, a);
    for (const link of f.text.match(/https?:\/\/[^\s<>]+/gi) || []) add('links', link);
    if (f.timed) add('dates', f.text);
    if (f.event && (f.timed || f.ai?.kind === 'Event' || f.ai?.kind === 'Proposed event')) {
      const when = /(today|tomorrow|tonight)/i.exec(f.text);
      let date = '';
      if (when) {
        const d = new Date(m.createdAt);
        if (when[0].toLowerCase() === 'tomorrow') d.setDate(d.getDate() + 1);
        date = ' · ' + d.toLocaleDateString();
      }
      add(
        'events',
        (confirmed.test(f.text) && !f.text.includes('?')
          ? 'Confirmed'
          : f.kind === 'Suggestion' || f.kind === 'Proposed event' || f.text.includes('?')
            ? 'Proposed'
            : 'Event') +
          date +
          ' · ' +
          f.text,
      );
    }
    if (m.stamped) add('stamped', f.text || 'Media');
    if (
      ['Decision', 'Confirmed change', 'Deadline', 'Action', 'Location', 'Resource'].includes(f.kind) ||
      m.priority === 'oye'
    )
      add('important', f.text);
  }
  return result.reverse();
}
export function completion(space, msgs) {
  if (space.kind !== 'finite' || space.dissolved || !space.owner) return;
  const keys = words(space.goal || space.name);
  return msgs
    .filter(eligible)
    .slice(-60)
    .reverse()
    .find((m) => {
      const f = fact(m);
      return (
        !/\?|\b(not|never|almost|if|maybe|once|nearly|isn't|wasn't|hasn't|unfinished)\b/i.test(f.text) &&
        (f.kind === 'Goal evidence' ||
          /\b(completed|finished|concluded|delivered|all done|wrapped up|goal achieved|back home)\b/i.test(
            f.text,
          )) &&
        (f.kind === 'Goal evidence' ||
          [...keys].some((k) => f.keys.has(k)) ||
          /goal achieved|all done/i.test(f.text))
      );
    });
}
