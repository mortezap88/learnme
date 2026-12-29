let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctx();
  }
  return sharedAudioCtx;
}

/**
 * Warms up the Web Audio context during a user gesture (e.g. clicking Send)
 * so the completion chime plays reliably when the async AI response finishes.
 */
export function primeNotificationSound(): void {
  try {
    const ctx = getAudioContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        // Ignore autoplay restrictions in restricted frames.
      });
    }
  } catch {
    // Ignore audio initialization failures.
  }
}

/**
 * Plays a soft, calm two-note harmonic chime (E5 -> A5) when a background
 * response finishes and the user is not currently viewing that reply.
 */
export function playReplyReadySound(): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const trigger = () => {
      const now = ctx.currentTime;
      const notes: Array<{ freq: number; start: number; duration: number; peak: number }> = [
        { freq: 659.25, start: 0, duration: 0.16, peak: 0.085 }, // E5
        { freq: 880.0, start: 0.09, duration: 0.28, peak: 0.095 }, // A5
      ];

      for (const note of notes) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(note.freq, now + note.start);

        gain.gain.setValueAtTime(0.0001, now + note.start);
        gain.gain.linearRampToValueAtTime(note.peak, now + note.start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.duration);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + note.start);
        osc.stop(now + note.start + note.duration + 0.02);
      }
    };

    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(trigger)
        .catch(() => {
          // Ignore blocked autoplay.
        });
    } else {
      trigger();
    }
  } catch {
    // Ignore audio errors in restricted iframes.
  }
}
