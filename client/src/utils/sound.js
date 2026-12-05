let audioCtx = null;

function ensureAudio() {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) audioCtx = new Ctx();
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function playTone({ freq = 660, durationMs = 180, type = 'sine', gain = 0.08 } = {}) {
  const ctx = ensureAudio();
  if (!ctx) return;
  try {
    const osc = ctx.createOscillator();
    const vol = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    vol.gain.setValueAtTime(gain, ctx.currentTime);
    vol.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + durationMs / 1000);
    osc.connect(vol);
    vol.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + durationMs / 1000);
  } catch {
    // ignore autoplay restriction errors
  }
}

export function playWarningChime(muted = false) {
  if (muted) return;
  playTone({ freq: 740, durationMs: 140, type: 'triangle', gain: 0.08 });
  setTimeout(() => playTone({ freq: 520, durationMs: 180, type: 'triangle', gain: 0.08 }), 160);
}

export function playSirenBurst(muted = false) {
  if (muted) return;
  playTone({ freq: 880, durationMs: 220, type: 'sawtooth', gain: 0.07 });
  setTimeout(() => playTone({ freq: 620, durationMs: 240, type: 'sawtooth', gain: 0.07 }), 240);
  setTimeout(() => playTone({ freq: 880, durationMs: 220, type: 'sawtooth', gain: 0.07 }), 500);
}
