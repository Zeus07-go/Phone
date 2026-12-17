export function route(mode, space, rules, urgent = false) {
  const override = urgent && mode.allowLatch && (!rules.trustedOnly || rules.trusted?.includes(space.id));
  const selected = rules.selected?.includes(space.id);
  const exception = rules.allowed?.[mode.id]?.includes(space.id);
  const silent = space.muted || (mode.batchDigest && !exception);
  const read =
    mode.autoTts &&
    !rules.exclude?.includes(space.id) &&
    (!space.muted || rules.readMuted) &&
    (rules.scope === 'all' ||
      (rules.scope === 'direct' && space.kind === 'direct') ||
      (rules.scope === 'pinned' && space.pinned) ||
      (rules.scope === 'selected' && selected));
  return {
    sound: rules.sound !== false,
    vibrate: rules.vibrate !== false,
    notify: Boolean(override || !silent),
    digest: Boolean(!override && silent && mode.batchDigest),
    read: Boolean(read),
    override: Boolean(override),
  };
}
export function command(text, state) {
  const phrase = text.toLowerCase().trim().replace(/[,.!]/g, '').replace(/\s+/g, ' ');
  const allowed = {
    ready: [
      'stamp it',
      'repeat',
      'skip',
      'stop reading',
      'send a voice note',
      'record a voice note',
      'resume reading',
      'park it',
    ],
    recording: ['cancel', 'finish recording'],
    review: ['send it', 'cancel', 'park it'],
  };
  return allowed[state]?.find((x) => phrase === 'oye ' + x);
}
