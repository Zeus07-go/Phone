const OTP_REGEX = /\b(?:otp|code|pin|verification)\b[^\d]{0,16}\d{4,8}|\b\d{6}\b/i;
const URL_REGEX = /https?:\/\/[^\s]+/gi;

class SpeechService {
  constructor() {
    this.queue = [];
    this.speakingId = null;
    this.recognition = null;
    this.onSpeakingChange = null;
  }

  isTtsSupported() {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  isSttSupported() {
    return (
      typeof window !== 'undefined' && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition)
    );
  }

  applySmartFilter(text) {
    if (!text) return '';
    if (OTP_REGEX.test(text)) {
      return 'Contains a verification code, hidden for privacy.';
    }
    return text.replace(URL_REGEX, 'a shared link').trim();
  }

  speak(text, { id = null, prefixName = null, smartFilter = false, rate = 1.0, onEnd = null } = {}) {
    if (!this.isTtsSupported()) {
      onEnd && onEnd();
      return false;
    }
    let clean = smartFilter ? this.applySmartFilter(text) : text || '';
    if (!clean) {
      onEnd && onEnd();
      return false;
    }
    const utteranceText = prefixName ? `${prefixName} says: ${clean}` : clean;
    this.stopSpeaking(false);
    if (id) this.lastId = id;

    const utter = new SpeechSynthesisUtterance(utteranceText);
    this.current = utter;
    utter.rate = rate;
    utter.pitch = 1.0;

    this.speakingId = id;
    if (this.onSpeakingChange) this.onSpeakingChange(id);

    utter.onend = () => {
      if (this.current !== utter) return;
      this.current = null;
      this.speakingId = null;
      if (this.onSpeakingChange) this.onSpeakingChange(null);
      if (onEnd) onEnd();
      this._drainQueue();
    };
    utter.onerror = utter.onend;
    window.speechSynthesis.speak(utter);
    return true;
  }

  enqueue(item) {
    if (this.paused || this.speakingId || window.speechSynthesis?.speaking) {
      this.queue.push(item);
    } else {
      this.speak(item.text, item);
    }
  }

  _drainQueue() {
    if (!this.paused && this.queue.length > 0) {
      const next = this.queue.shift();
      this.speak(next.text, next);
    }
  }

  stopSpeaking(clear = true) {
    this.current = null;
    if (clear) this.queue = [];
    if (this.isTtsSupported()) {
      window.speechSynthesis.cancel();
    }
    this.speakingId = null;
    if (this.onSpeakingChange) this.onSpeakingChange(null);
  }

  startDictation({ onInterim, onResult, onError, onEnd } = {}) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      onError && onError('Speech recognition is not supported in this browser.');
      return null;
    }
    this.stopDictation();
    const rec = new SR();
    rec.lang = 'en-IN';
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.continuous = false;

    let finalText = '',
      confidence = 1;
    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const transcript = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
          confidence = Math.min(confidence, event.results[i][0].confidence || 0);
          finalText += transcript + ' ';
        } else {
          interim += transcript;
        }
      }
      if (onInterim) onInterim((finalText + interim).trim());
    };
    rec.onerror = (e) => {
      if (onError) onError(e.error || 'Voice capture interrupted.');
    };
    rec.onend = () => {
      if (this.recognition !== rec) return;
      this.recognition = null;
      if (finalText.trim() && onResult) onResult(finalText.trim(), confidence);
      if (onEnd) onEnd();
    };
    this.recognition = rec;
    try {
      rec.start();
    } catch {
      this.recognition = null;
      onError?.('Recognition unavailable');
      onEnd?.();
    }
    return rec;
  }

  stopDictation() {
    if (this.recognition) {
      try {
        this.recognition.abort();
      } catch {}
      this.recognition = null;
    }
  }
}
export const speechService = new SpeechService();
