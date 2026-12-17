const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const INK_PRESETS = [
  { id: 'after_stamp', label: 'After ✓✓ Stamp', mode: 'after_stamp', durationMs: 12 * 1000 },
  { id: '15m', label: '15 minutes', mode: 'duration', durationMs: 15 * MIN },
  { id: '1h', label: '1 hour', mode: 'duration', durationMs: 1 * HOUR },
  { id: '24h', label: '24 hours', mode: 'duration', durationMs: 24 * HOUR },
  { id: '3d', label: '3 days (72h)', mode: 'duration', durationMs: 3 * DAY },
  { id: '7d', label: '7 days', mode: 'duration', durationMs: 7 * DAY },
  { id: 'room', label: 'When room closes', mode: 'room', durationMs: 1000 },
  { id: '30d', label: '30 days', mode: 'duration', durationMs: 30 * DAY },
];

export function buildInkMeta(presetId, customHours = null) {
  if (presetId === 'custom' && Number(customHours) > 0) {
    const hrs = Number(customHours);
    const ms = Math.round(hrs * HOUR);
    const label = hrs >= 24 && hrs % 24 === 0 ? `${hrs / 24}d` : `${hrs}h`;
    return {
      mode: 'duration',
      label,
      durationMs: ms,
      expiresAt: Date.now() + ms,
    };
  }
  const preset = INK_PRESETS.find((p) => p.id === presetId) || INK_PRESETS[3];
  if (preset.mode === 'room') return { ...preset, expiresAt: null };
  if (preset.mode === 'after_stamp') {
    return {
      mode: 'after_stamp',
      label: 'After ✓✓',
      durationMs: preset.durationMs,
      expiresAt: null, // Armed once stamped
    };
  }
  return {
    mode: 'duration',
    label: preset.label,
    durationMs: preset.durationMs,
    expiresAt: Date.now() + preset.durationMs,
  };
}

export function formatInkCountdown(inked) {
  if (!inked) return '';
  if (inked.mode === 'room') return 'Until room closes';
  if (inked.mode === 'duration' && !inked.expiresAt) return 'Retained by Stamp';
  if (inked.mode === 'after_stamp' && !inked.expiresAt) {
    return 'Inked · Vanishes after ✓✓';
  }
  const remaining = (inked.expiresAt || 0) - Date.now();
  if (remaining <= 0) return 'Dissolving…';
  if (remaining < MIN) return `Inked · ${Math.ceil(remaining / 1000)}s left`;
  if (remaining < HOUR) return `Inked · ${Math.ceil(remaining / MIN)}m left`;
  if (remaining < DAY) return `Inked · ${Math.ceil(remaining / HOUR)}h left`;
  return `Inked · ${Math.ceil(remaining / DAY)}d left`;
}
