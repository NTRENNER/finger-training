// Countdown beeps through one shared Web Audio context.
//
// iPhone browsers (all WebKit, Bluefy included) keep an audio context
// silent until it is started inside a tap, and the rest beeps fire from a
// timer. Each beep used to build a new context from that timer, so on an
// iPhone none of them could sound. Now one context is unlocked on the
// user's taps and reused for every beep.

let ctx = null;
let installed = false;

function audioContext() {
  if (typeof window === 'undefined') return null;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return null;
  if (!ctx || ctx.state === 'closed') ctx = new AudioContextClass();
  return ctx;
}

// A refused resume rejects its promise; it must never surface as an error.
function resume(context) {
  try { context.resume?.()?.catch?.(() => {}); } catch { /* refused */ }
}

// Runs inside a tap or key press, the only time WebKit lets audio start:
// resume the context and play one silent sample. A context the system
// suspended later (the browser went to the background) unlocks again on
// the next tap.
export function unlockAudio() {
  try {
    const context = audioContext();
    if (!context || context.state === 'running') return;
    resume(context);
    const silent = context.createBufferSource();
    silent.buffer = context.createBuffer(1, 1, 22050);
    silent.connect(context.destination);
    silent.start(0);
  } catch { /* audio not available */ }
}

const UNLOCK_EVENTS = ['touchend', 'click', 'keydown'];

// Returns a function that removes the listeners again.
export function installAudioUnlock(target = typeof window === 'undefined' ? null : window) {
  if (installed || !target?.addEventListener) return () => {};
  installed = true;
  for (const type of UNLOCK_EVENTS) target.addEventListener(type, unlockAudio, { capture: true, passive: true });
  return () => {
    for (const type of UNLOCK_EVENTS) target.removeEventListener(type, unlockAudio, { capture: true });
    installed = false;
  };
}

// A beep on a locked context is skipped rather than queued: a queued tone
// would sound late, on the next tap. Asking to resume lets the next beep
// play wherever the browser allows it.
export function playBeep(freq = 880, duration = 0.12, volume = 0.4) {
  try {
    const context = audioContext();
    if (!context) return;
    if (context.state !== 'running') { resume(context); return; }
    const t = context.currentTime;
    const osc = context.createOscillator();
    const gain = context.createGain();
    osc.connect(gain); gain.connect(context.destination);
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(volume, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    osc.start(t);
    osc.stop(t + duration);
  } catch { /* audio not available */ }
}
