import { createAnimatedLogo } from './AnimatedLogo.js';
import { BRAND_CONFIG } from '../config/brand.js';
import { store } from '../state/store.js';

let activeCleanup = null;

export function playSplashLoader({ durationMs = 1750 } = {}) {
  const root = document.getElementById('splash-root');
  if (!root) return;

  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }

  const scheme = store.state.prefs.scheme || 'dark';
  const overlay = document.createElement('div');
  overlay.className = 'oye-splash-overlay';
  overlay.setAttribute('role', 'status');
  overlay.setAttribute('aria-label', 'Opening OYE');

  const stage = document.createElement('div');
  stage.className = 'oye-splash-stage';

  const logoCtrl = createAnimatedLogo({ variant: 'splash', scheme });

  const caption = document.createElement('div');
  caption.className = 'oye-splash-caption';
  caption.textContent = BRAND_CONFIG.tagline;

  stage.appendChild(logoCtrl.el);
  stage.appendChild(caption);
  overlay.appendChild(stage);

  root.innerHTML = '';
  root.appendChild(overlay);
  logoCtrl.sync();

  let dismissed = false;
  let timer = null;

  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    clearTimeout(timer);
    overlay.classList.add('is-exiting');
    setTimeout(() => {
      logoCtrl.destroy();
      if (root.contains(overlay)) root.removeChild(overlay);
      if (activeCleanup === cleanup) activeCleanup = null;
    }, 380);
  };

  const onKey = (e) => {
    if (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter') {
      dismiss();
    }
  };

  const cleanup = () => {
    clearTimeout(timer);
    window.removeEventListener('keydown', onKey);
    logoCtrl.destroy();
    root.innerHTML = '';
  };

  activeCleanup = cleanup;
  overlay.addEventListener('click', dismiss, { once: true });
  window.addEventListener('keydown', onKey, { once: true });
  timer = setTimeout(dismiss, durationMs);
}

window.OyeSplash = { play: playSplashLoader };
