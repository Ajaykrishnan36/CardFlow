// Voice search (D-193). In a browser and in the app shell's web view this uses the speech
// recognition the platform provides; where there is none, voiceSupported() is false and the
// mic isn't shown. English (India) and Tamil.

function Recognition() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

export function voiceSupported() {
  return Boolean(Recognition());
}

/**
 * Listen once. Calls onText(partialOrFinal, isFinal) as words arrive, onEnd() when listening
 * stops, onError(message) on a failure. Returns a function that stops listening.
 */
export function listen({ lang = 'en-IN', onText, onEnd, onError }) {
  const R = Recognition();
  if (!R) {
    onError?.('Voice search isn’t available on this device.');
    return () => {};
  }
  const rec = new R();
  rec.lang = lang;
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  rec.continuous = false;
  rec.onresult = (e) => {
    let text = '';
    let final = false;
    for (let i = e.resultIndex; i < e.results.length; i += 1) {
      text += e.results[i][0].transcript;
      if (e.results[i].isFinal) final = true;
    }
    onText?.(text.trim(), final);
  };
  rec.onerror = (e) => {
    const why = e?.error === 'not-allowed' || e?.error === 'service-not-allowed'
      ? 'Allow the microphone to search by voice.'
      : e?.error === 'no-speech' ? 'Didn’t hear anything. Try again.' : 'Voice search stopped. Try again.';
    onError?.(why);
  };
  rec.onend = () => onEnd?.();
  try {
    rec.start();
  } catch (err) {
    onError?.('Voice search couldn’t start.');
  }
  return () => {
    try {
      rec.stop();
    } catch (err) {
      // already stopped
    }
  };
}
