import { command, route } from '../services/rules.js';
import { storageAdapter } from '../services/storageAdapter.js';
import { store, escapeHtml } from '../state/store.js';
import { speechService } from '../services/speechService.js';

let listeningState = false,
  heardPreview = '',
  phase = 'ready',
  target,
  recorder,
  note,
  timer,
  audio;
function announce(text) {
  return new Promise((resolve) => speechService.speak(text, { onEnd: resolve }));
}
function silence(stream) {
  if (!window.AudioContext) return;
  audio = new AudioContext();
  const analyser = audio.createAnalyser();
  audio.createMediaStreamSource(stream).connect(analyser);
  const buf = new Float32Array(analyser.fftSize);
  const started = Date.now();
  let last = 0;
  timer = setInterval(() => {
    if (!recorder || recorder.state !== 'recording') return;
    analyser.getFloatTimeDomainData(buf);
    if (Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length) > 0.025) last = Date.now();
    if (!last && Date.now() - started > 12000) {
      cancel();
      store.emit();
      speechService.speak('No voice detected. Recording cancelled.');
      return;
    }
    if ((last && Date.now() - last > 2500) || Date.now() - started > 120000) recorder.stop();
  }, 150);
}
function cancel() {
  clearInterval(timer);
  audio?.close().catch(() => {});
  audio = null;
  if (recorder) {
    recorder.onstop = null;
    recorder.stream.getTracks().forEach((t) => t.stop());
  }
  speechService.stopDictation();
  recorder = note = target = null;
  phase = 'ready';
  heardPreview = '';
  listeningState = false;
  speechService.paused = false;
}
window.addEventListener('oye-logout', cancel);
async function handle(text, m) {
  const cmd = command(text, phase);
  if (!cmd || !m || store.state.activeMode !== 'driving') return;
  const sid = m.spaceId;
  try {
    if (cmd === 'stamp it') await store.toggleStamp(sid, m.id);
    if (cmd === 'repeat')
      speechService.speak(m.text || 'Attachment', { id: m.id, prefixName: m.senderName, smartFilter: true });
    if (cmd === 'skip') {
      speechService.stopSpeaking(false);
      speechService._drainQueue();
    }
    if (cmd === 'resume reading') {
      store.ui.stopReading = false;
      speechService._drainQueue();
      store.emit();
    }
    if (cmd === 'stop reading') {
      store.ui.stopReading = true;
      speechService.stopSpeaking();
    }
    if (cmd === 'cancel') {
      cancel();
      store.emit();
      return;
    }
    if (cmd === 'park it' && phase === 'ready') {
      if (!store.state.focusDigest.some((x) => x.id === m.id))
        store.state.focusDigest.push({ ...m, spaceName: store.getSpace(sid).name });
      store.toast('Saved to focus digest');
      return;
    }
    if (cmd === 'send a voice note' || cmd === 'record a voice note') {
      target = m;
      phase = 'starting';
      speechService.paused = true;
      await announce('Recording for ' + store.getSpace(sid).name + '. Speak after this prompt.');
      if (target !== m) return;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (target !== m || store.state.activeMode !== 'driving') {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const parts = [];
      try {
        recorder = new MediaRecorder(stream);
      } catch (e) {
        stream.getTracks().forEach((t) => t.stop());
        throw e;
      }
      let size = 0;
      recorder.ondataavailable = (e) => {
        parts.push(e.data);
        size += e.data.size;
        if (size > 23 * 1048576 && recorder?.state === 'recording') recorder.stop();
      };
      recorder.onstop = () => {
        clearInterval(timer);
        audio?.close().catch(() => {});
        audio = null;
        stream.getTracks().forEach((t) => t.stop());
        note = new File(parts, 'note.webm', { type: recorder.mimeType });
        recorder = null;
        phase = 'review';
        store.emit();
        speechService.speak('Recording ready for ' + store.getSpace(sid).name + '. Confirm or cancel.');
      };
      recorder.start(1000);
      phase = 'recording';
      silence(stream);
      store.emit();
    } else if (cmd === 'finish recording') {
      clearInterval(timer);
      audio?.close().catch(() => {});
      audio = null;
      recorder.stop();
    } else if (phase === 'review' && ['send it', 'park it'].includes(cmd)) {
      phase = 'uploading';
      store.emit();
      const saved = await storageAdapter.uploadAttachment(
        note,
        'oye-voice',
        store.siteSettings.max_upload_mb,
      );
      if (target !== m || store.state.activeMode !== 'driving') return;
      if (cmd === 'send it') {
        const result = await store.sendMessage({
          spaceId: sid,
          type: 'voice',
          voiceItem: saved,
          voiceUrl: saved.url,
          voiceStoragePath: saved.storagePath,
        });
        speechService.speak(
          !result || result.failed
            ? 'Could not send'
            : result.pending
              ? 'Queued for delivery'
              : 'Accepted for delivery',
        );
      } else if (
        !(await store.parkMessage({
          spaceId: sid,
          attachments: [saved],
          text: 'Voice note',
          triggerType: 'moment',
          momentLabel: 'Manual release',
        }))
      ) {
        phase = 'review';
        store.emit();
        return;
      }
      if (cmd === 'park it') speechService.speak('Voice note parked for manual release');
      cancel();
      store.emit();
    }
  } catch {
    cancel();
    store.toast('Unable to record or upload audio');
  }
}
export function renderDrivingOverlay(container) {
  const { state, ui } = store;
  if (state.activeMode !== 'driving' && (target || listeningState)) cancel();
  if (state.activeMode !== 'driving' || ui.drivingMinimized) {
    container.innerHTML = '';
    return;
  }

  const latest =
    target ||
    Object.values(state.messages)
      .flat()
      .filter(
        (m) =>
          !m.locked &&
          m.senderId !== state.user.id &&
          route(store.getActiveModeObject(), store.getSpace(m.spaceId), state.drivingRules).read,
      )
      .sort((a, b) => b.createdAt - a.createdAt)
      .find(
        (m, i, all) =>
          m.id === speechService.lastId || (!all.some((x) => x.id === speechService.lastId) && i === 0),
      );
  const activeSpace = latest && store.getSpace(latest.spaceId);
  if (
    target &&
    (!activeSpace || !state.messages[target.spaceId]?.some((m) => m.id === target.id && !m.locked))
  ) {
    cancel();
    container.innerHTML = '';
    queueMicrotask(() => store.emit());
    return;
  }
  container.innerHTML = `
    <div class="driving-overlay" role="dialog" aria-label="OYE Driving Hands-Free Mode">
      <div class="driving-top">
        <div>
          <span class="badge-inline oye">DRIVING · ${escapeHtml(phase)} ${ui.stopReading ? '· Paused' : speechService.isTtsSupported() ? '' : '· TTS unavailable'}</span>
          <span style="margin-left:10px;font-family:var(--font-mono);font-size:11.5px;color:#A69D93;">
            Scope: ${escapeHtml(state.drivingRules.scope.toUpperCase())} · Smart Filter: ${state.drivingRules.smartFilter ? 'ON' : 'OFF'}
          </span>
        </div>
        <div style="display:flex;gap:10px;">
          <button class="btn-pill" data-action="driving-rules">Rules</button>
          <button class="btn-pill" data-action="minimize-driving">Minimize</button>
          <button class="btn-pill primary" data-action="exit-driving">Exit Driving</button>
        </div>
      </div>

      <div class="driving-center">
        <div style="font-family:var(--font-mono);font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:var(--accent);">
          ${escapeHtml(activeSpace ? activeSpace.name : 'OYE Hands-Free')}
        </div>
        <div class="driving-big-text">
          ${
            listeningState
              ? escapeHtml(heardPreview || 'Listening for OYE command…')
              : latest
                ? `${escapeHtml(latest.senderName)}: ${escapeHtml(latest.text || latest.transcript || 'Media attachment')}`
                : 'All quiet. Incoming messages will be read aloud automatically.'
          }
        </div>
        <div style="font-size:13px;color:#9A9188;">
          ${phase === 'review' ? 'OYE, send it · OYE, park it · OYE, cancel' : phase === 'recording' ? 'Recording · pause after speaking or tap Finish' : 'OYE, stamp it · repeat · skip · stop reading · resume reading · park it · record a voice note'}
          ${phase === 'review' ? `<button class="btn-pill" data-action="send">Send to ${escapeHtml(activeSpace?.name)}</button>` : phase === 'ready' && latest ? `<button class="btn-pill" data-action="record">Record</button>` : ''}
          ${target ? `<button class="btn-pill" data-action="cancel">Cancel</button>` : ''}
          ${phase === 'recording' ? `<button class="btn-pill" data-action="finish">Finish recording</button>` : ''}
        </div>
      </div>

      <div class="driving-controls">
        <button class="driving-btn" ${latest && phase === 'ready' && !listeningState ? '' : 'disabled'} data-action="read-latest">
          <span>🔊 Read Latest</span>
          <span style="font-size:12px;font-weight:400;opacity:0.75;">System speech</span>
        </button>
        <button class="driving-btn primary" ${latest && ['ready', 'review'].includes(phase) && speechService.isSttSupported() ? '' : 'disabled'} data-action="voice-reply">
          <span>${listeningState ? '● Stop Listening' : '🎙 Listen for command'}</span>
          <span style="font-size:12px;font-weight:400;opacity:0.85;">May use cloud recognition</span>
        </button>
        <button class="driving-btn" ${latest && phase === 'ready' ? '' : 'disabled'} data-action="stamp-latest">
          <span>✓✓ Stamp Latest</span>
          <span style="font-size:12px;font-weight:400;opacity:0.75;">Acknowledge</span>
        </button>
      </div>
    </div>
  `;

  container.onclick = (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'cancel') {
      cancel();
      store.emit();
      return;
    }
    if (action === 'send') return handle('oye send it', target);
    if (action === 'record') return handle('oye record a voice note', latest);
    if (action === 'finish') return handle('oye finish recording', target);
    if (action === 'exit-driving') {
      cancel();
      speechService.stopSpeaking();
      speechService.stopDictation();
      listeningState = false;
      store.setMode('open');
    } else if (action === 'minimize-driving') {
      store.ui.drivingMinimized = true;
      store.emit(false);
    } else if (action === 'driving-rules') {
      store.openModal('driving-rules');
    } else if (action === 'read-latest' && latest && phase === 'ready' && !listeningState) {
      ui.stopReading = false;
      speechService.speak(latest.text || latest.transcript || 'Attachment received', {
        id: latest.id,
        prefixName: latest.senderName,
        smartFilter: state.drivingRules.smartFilter,
      });
    } else if (action === 'stamp-latest' && latest && phase === 'ready') handle('oye stamp it', latest);
    else if (action === 'voice-reply' && latest && ['ready', 'review'].includes(phase)) {
      if (listeningState) {
        speechService.stopDictation();
        listeningState = false;
        speechService.paused = !!target;
        store.emit();
        return;
      }
      if (window.speechSynthesis?.speaking) return store.toast('Wait for the announcement to finish.');
      speechService.stopSpeaking(false);
      speechService.paused = true;
      listeningState = true;
      store.emit();
      speechService.startDictation({
        onResult: (text, confidence) =>
          confidence >= 0.8 ? handle(text, latest) : store.toast('Please repeat or use a button.'),
        onError: () => {
          listeningState = false;
          speechService.paused = !!target;
          store.toast('Recognition unavailable');
        },
        onEnd: () => {
          listeningState = false;
          speechService.paused = !!target;
          store.emit();
          if (!target) speechService._drainQueue();
        },
      });
    }
  };
}
