// Synthesized Web Audio API chimes so alarms work offline without external audio files

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function playAlarmChime() {
  const ctx = getAudioContext();
  if (!ctx) return;
  const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6
  const start = ctx.currentTime;
  notes.forEach((freq, idx) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, start + idx * 0.14);
    gain.gain.setValueAtTime(0.001, start + idx * 0.14);
    gain.gain.exponentialRampToValueAtTime(0.18, start + idx * 0.14 + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, start + idx * 0.14 + 0.4);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start + idx * 0.14);
    osc.stop(start + idx * 0.14 + 0.42);
  });
}

export function playSuccessTone() {
  const ctx = getAudioContext();
  if (!ctx) return;
  const notes = [587.33, 880]; // D5 A5
  const start = ctx.currentTime;
  notes.forEach((freq, idx) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, start + idx * 0.1);
    gain.gain.setValueAtTime(0.001, start + idx * 0.1);
    gain.gain.exponentialRampToValueAtTime(0.12, start + idx * 0.1 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, start + idx * 0.1 + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start + idx * 0.1);
    osc.stop(start + idx * 0.1 + 0.27);
  });
}

export async function sendBrowserNotification(title: string, body: string) {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission === 'granted') {
    new Notification(title, { body });
  }
}
