const TIME_RE =
  /\b(?:\d{1,2}(?::\d{2})?\s?(?:am|pm)|tomorrow|tonight|today|friday|saturday|sunday|monday|tuesday|wednesday|thursday)\b/gi;
const MONEY_RE = /(?:₹|\$|€|rs\.?\s?)\s?\d[\d,]*/gi;
const URL_RE = /https?:\/\/[^\s]+/gi;
const DECISION_RE =
  /\b(confirmed|booked|locked|final|decided|agreed|meet|venue|address|deadline|seats|split|bringing|done|plan)\b/i;

function scoreSentence(msg) {
  let score = 0;
  const text = (msg.text || '').trim();
  if (!text) return 0;
  if (msg.stamped) score += 10;
  if (DECISION_RE.test(text)) score += 4;
  if (text.match(TIME_RE)) score += 3;
  if (text.match(MONEY_RE)) score += 3;
  if (text.match(URL_RE)) score += 3;
  if (text.length > 45) score += 2;
  if (text.length < 12) score -= 2;
  return score;
}

export function buildAdaptiveSummaryLocal(messages) {
  const valid = messages.filter((m) => (m.text || m.transcript || '').trim().length > 0);
  const participants = [...new Set(valid.map((m) => m.senderName))];
  const times = [...new Set(valid.flatMap((m) => (m.text || '').match(TIME_RE) || []))].slice(0, 5);
  const amounts = [...new Set(valid.flatMap((m) => (m.text || '').match(MONEY_RE) || []))].slice(0, 4);
  const links = [...new Set(valid.flatMap((m) => (m.text || '').match(URL_RE) || []))].slice(0, 4);

  // Rank candidate highlights without capping to 2 lines — scales organically with conversation depth
  const targetPoints = Math.min(8, Math.max(2, Math.ceil(valid.length / 4)));
  const ranked = [...valid]
    .map((m) => ({ msg: m, score: scoreSentence(m) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, targetPoints)
    .sort((a, b) => a.msg.createdAt - b.msg.createdAt);

  const points = ranked.map(({ msg }) => {
    const content = (msg.text || msg.transcript || '').trim();
    const cleaned = content.length > 165 ? content.slice(0, 162) + '…' : content;
    const label = content.includes('?')
      ? 'Question'
      : /^(confirmed|decided):\s+\S/i.test(content)
        ? 'Explicit statement'
        : /\b(maybe|could|suggest|perhaps)\b/i.test(content)
          ? 'Suggestion'
          : 'Excerpt';
    return `${label} · ${msg.senderName}: ${cleaned}`;
  });

  const sources = ranked.map(({ msg }) => [msg.id]);
  const locate = (values) =>
    valid
      .filter((m) => values.some((v) => m.text?.includes(v)))
      .slice(0, 8)
      .map((m) => m.id);
  if (times.length) sources.push(locate(times));
  if (amounts.length) sources.push(locate(amounts));
  if (links.length) sources.push(locate(links));
  if (times.length > 0) {
    points.push(`Key times mentioned: ${times.join(', ')}`);
  }
  if (amounts.length > 0) {
    points.push(`Costs / amounts noted: ${amounts.join(', ')}`);
  }
  if (links.length > 0) {
    points.push(`Links archived on Shelf: ${links.join(' · ')}`);
  }

  for (const m of messages)
    for (const file of m.attachments || []) {
      if (points.length >= 24) break;
      points.push('File · ' + file.name);
      sources.push([m.id]);
    }
  const overview = `${messages.length} messages · ${participants.length} contributors · Selected excerpts`;
  return {
    overview,
    points,
    sources,
    participants,
    provider: 'on-device',
  };
}

export async function generateAdaptiveSummary(messages, title, consent = false) {
  if (consent && !messages.some((m) => m.priority === 'oye' || m.inked)) {
    try {
      const { analyze } = await import('./intelligence.js');
      const result = await analyze(messages);
      if (result?.points?.length) return result;
    } catch {}
  }
  return buildAdaptiveSummaryLocal(messages);
}
export function detectAutoFoldCandidate(messages, threshold = 14) {
  const list = messages.filter(
    (m) =>
      !m.legacy && !m.locked && !m.stamped && !m.pending && !m.ribbonId && !m.inked && m.priority !== 'oye',
  );
  for (let i = 5; i < list.length; i++) {
    if (
      list[i].createdAt - list[i - 1].createdAt > 900000 ||
      /^(confirmed|decided|done|new topic)\b/i.test(list[i - 1].text)
    )
      return list.slice(0, Math.min(i, 500));
  }
  const tail = list.slice(-8);
  const burst =
    tail.length === 8 &&
    (tail[7].createdAt - tail[0].createdAt < 60000 || tail.every((m) => m.text && m.text.length < 12));
  if (list.length < Math.max(4, threshold) && !burst) return null;
  return list.slice(0, Math.min(500, list.length - 2));
}
