import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@crm/lib/utils';

// The sign-in code check (D-203). While the server checks the code, its six digits lift
// off into a turning 3D ring and a magnifying glass sweeps over them. Right code: each
// digit flips green, a tick pops with a "ding", and the scene dives into the CRM. Wrong
// code: the digits shake red and the form comes back.
export type VerifyPhase = 'idle' | 'checking' | 'ok' | 'fail';

/** How long each phase is shown before moving on (ms). */
export const VERIFY_TIMING = { minChecking: 1300, ok: 1500, fail: 650 } as const;

function ding() {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const now = ctx.currentTime;
    [1318.5, 1975.5].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const t = now + i * 0.09;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.18 / (i + 1), t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.95);
    });
    window.setTimeout(() => void ctx.close(), 1300);
  } catch {
    /* no sound — the tick still shows */
  }
}

/** Waits at least `ms` since `since` (so a fast server doesn't skip the show). */
export function holdUntil(since: number, ms: number): Promise<void> {
  const left = ms - (Date.now() - since);
  return left > 0 ? new Promise((r) => window.setTimeout(r, left)) : Promise.resolve();
}

export function wait(ms: number): Promise<void> {
  return new Promise((r) => window.setTimeout(r, ms));
}

export function VerifyShow({ phase, digits, label = 'Checking your code' }: { phase: VerifyPhase; digits: string; label?: string }) {
  useEffect(() => {
    if (phase !== 'ok') return;
    ding();
    navigator.vibrate?.(30);
  }, [phase]);
  if (phase === 'idle') return null;
  const chars = digits.padEnd(6, '•').slice(0, 6).split('');
  return createPortal(
    <div className={cn('cz-otp', `cz-otp--${phase}`)} role="status" aria-live="assertive">
      <div className="cz-otp-stage">
        <div className="cz-otp-ring">
          {chars.map((c, i) => (
            <span key={i} className="cz-otp-tile" style={{ ['--i' as string]: i }}>
              <b className="cz-otp-face">{c}</b>
              <b className="cz-otp-back" aria-hidden>
                {c}
              </b>
            </span>
          ))}
        </div>
        <svg className="cz-otp-lens" viewBox="0 0 64 64" aria-hidden>
          <defs>
            <radialGradient id="cz-glass" cx="40%" cy="35%" r="65%">
              <stop offset="0" stopColor="#ffffff" stopOpacity=".75" />
              <stop offset=".6" stopColor="#ccfbf1" stopOpacity=".25" />
              <stop offset="1" stopColor="#14b8a6" stopOpacity=".15" />
            </radialGradient>
          </defs>
          <circle cx="26" cy="26" r="17" fill="url(#cz-glass)" stroke="#0f766e" strokeWidth="4.5" />
          <path d="M18 19a11 11 0 0 1 9-5" fill="none" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" opacity=".9" />
          <path d="M39 39l15 15" stroke="#0f766e" strokeWidth="7" strokeLinecap="round" />
          <path d="M39 39l15 15" stroke="#134e4a" strokeWidth="3" strokeLinecap="round" opacity=".5" />
        </svg>
        <span className="cz-otp-check" aria-hidden>
          <svg viewBox="0 0 24 24">
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </svg>
        </span>
      </div>
      <p className="cz-otp-text">{phase === 'ok' ? 'Verified — opening your CRM' : phase === 'fail' ? 'That code didn’t match' : `${label}…`}</p>
    </div>,
    document.body
  );
}
