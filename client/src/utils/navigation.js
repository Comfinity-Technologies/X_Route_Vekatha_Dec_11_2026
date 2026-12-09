// Turn-by-turn wording, distances and arrival times for the navigation screen,
// plus the spoken voice (Web Speech API) and voice search.

const TURN_WORDS = {
  left: 'Turn left',
  right: 'Turn right',
  'slight left': 'Keep left',
  'slight right': 'Keep right',
  'sharp left': 'Turn sharp left',
  'sharp right': 'Turn sharp right',
  uturn: 'Make a U-turn',
  straight: 'Continue straight',
};

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];

/** What to do at a step: { action: 'Turn left', road: 'MG Road' }. */
export function describeStep(step, destination) {
  if (!step) return { action: 'Continue', road: '' };
  const { type, modifier, name, exit } = step;
  const turn = TURN_WORDS[modifier] || 'Continue';
  const side = modifier?.includes('left') ? 'left' : modifier?.includes('right') ? 'right' : '';
  let action;
  switch (type) {
    case 'depart':
      action = step.heading != null ? `Head ${COMPASS[Math.round(step.heading / 45) % 8]}` : 'Head out';
      break;
    case 'arrive':
      return { action: 'Arrive at destination', road: destination || '' };
    case 'roundabout':
    case 'rotary':
    case 'roundabout turn':
      action = exit ? `At the roundabout, take the ${ordinal(exit)} exit` : 'Go through the roundabout';
      break;
    case 'exit roundabout':
    case 'exit rotary':
      action = 'Exit the roundabout';
      break;
    case 'merge':
      action = side ? `Merge ${side}` : 'Merge';
      break;
    case 'on ramp':
      action = side ? `Take the ramp on the ${side}` : 'Take the ramp';
      break;
    case 'off ramp':
      action = side ? `Take the exit on the ${side}` : 'Take the exit';
      break;
    case 'fork':
      action = side ? `Keep ${side} at the fork` : 'Continue at the fork';
      break;
    case 'end of road':
      action = side ? `At the end of the road, turn ${side}` : 'At the end of the road, continue';
      break;
    default:
      action = turn;
  }
  return { action, road: name || '' };
}

/** One line for the banner and the voice: "Turn left onto MG Road". */
export function stepSentence(step, destination) {
  const { action, road } = describeStep(step, destination);
  if (!road) return action;
  if (step?.type === 'arrive') return `${action}, ${road}`;
  return `${action} onto ${road}`;
}

function ordinal(n) {
  const words = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'];
  return words[n - 1] || `${n}th`;
}

/** Which arrow to draw for a step (see ManeuverIcon). */
export function stepIconKind(step) {
  if (!step) return 'straight';
  if (step.type === 'arrive') return 'arrive';
  if (step.type === 'depart') return 'straight';
  if (['roundabout', 'rotary', 'roundabout turn', 'exit roundabout', 'exit rotary'].includes(step.type)) return 'roundabout';
  if (step.type === 'fork') return step.modifier?.includes('left') ? 'fork-left' : 'fork-right';
  if (step.type === 'merge') return 'merge';
  const m = step.modifier || 'straight';
  if (m === 'uturn') return 'uturn';
  if (m === 'straight') return 'straight';
  if (m.startsWith('slight')) return m.endsWith('left') ? 'slight-left' : 'slight-right';
  if (m.startsWith('sharp')) return m.endsWith('left') ? 'sharp-left' : 'sharp-right';
  return m.endsWith('left') ? 'left' : 'right';
}

/** Google-style distance on screen: 20 m, 350 m, 1.2 km, 15 km. */
export function formatNavDistance(meters) {
  const m = Math.max(0, Math.round(meters || 0));
  if (m < 100) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  if (m < 1000) return `${Math.round(m / 50) * 50 || 50} m`;
  if (m < 10000) return `${(m / 1000).toFixed(1)} km`;
  return `${Math.round(m / 1000)} km`;
}

/** The same distance, worded for the voice: "500 metres", "1.5 kilometres". */
export function spokenDistance(meters) {
  const m = Math.max(0, meters || 0);
  if (m < 1000) return `${Math.max(50, Math.round(m / 50) * 50)} metres`;
  const km = m < 10000 ? Math.round(m / 100) / 10 : Math.round(m / 1000);
  return km === 1 ? '1 kilometre' : `${km} kilometres`;
}

/** "34 min", "1 hr 5 min". */
export function formatDuration(sec) {
  const total = Math.max(1, Math.round((sec || 0) / 60));
  if (total < 60) return `${total} min`;
  const h = Math.floor(total / 60);
  const min = total % 60;
  return min ? `${h} hr ${min} min` : `${h} hr`;
}

/** Clock time `sec` from now: "5:37 pm". */
export function arrivalClock(sec) {
  return new Date(Date.now() + (sec || 0) * 1000)
    .toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })
    .toLowerCase();
}

/**
 * Seconds to drive from `fromM` to the end of the route, using the trip plan's
 * per-segment speeds (they already include traffic). Also says how bad the
 * traffic is on what's left: 'clear' | 'moderate' | 'heavy'.
 */
export function remainingTrip(plan, fromM, totalM) {
  const segments = plan?.segments || [];
  if (!segments.length) {
    const kmh = plan?.plannedCruiseKmh || 50;
    return { sec: Math.max(0, totalM - fromM) / (kmh / 3.6), traffic: 'clear' };
  }
  let sec = 0;
  let worst = 'clear';
  for (const seg of segments) {
    const overlapM = seg.endM - Math.max(seg.startM, fromM);
    if (overlapM <= 0) continue;
    sec += overlapM / (seg.effectiveSpeedKmh / 3.6);
    if (seg.traffic === 'heavy' || (seg.traffic === 'moderate' && worst === 'clear')) worst = seg.traffic;
  }
  return { sec, traffic: worst };
}

// ---------------- Voice ----------------

let chosenVoice;

function pickVoice() {
  if (chosenVoice !== undefined) return chosenVoice;
  const voices = window.speechSynthesis?.getVoices?.() || [];
  if (!voices.length) return null; // not loaded yet; try again next time
  chosenVoice =
    voices.find((v) => v.lang === 'en-IN') ||
    voices.find((v) => v.lang?.startsWith('en-GB')) ||
    voices.find((v) => v.lang?.startsWith('en')) ||
    null;
  return chosenVoice;
}

export const canSpeak = typeof window !== 'undefined' && 'speechSynthesis' in window;

/** Says `text` aloud. `interrupt` cuts off whatever is being said (for urgent prompts). */
export function speak(text, { interrupt = false } = {}) {
  if (!canSpeak || !text) return;
  const synth = window.speechSynthesis;
  if (interrupt) synth.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  const voice = pickVoice();
  if (voice) utterance.voice = voice;
  utterance.lang = voice?.lang || 'en-IN';
  utterance.rate = 1;
  synth.speak(utterance);
}

export function stopSpeaking() {
  if (canSpeak) window.speechSynthesis.cancel();
}

/**
 * Mobile browsers only let a page talk after a tap. Call this inside a tap handler
 * (e.g. Start) so later prompts, which come from timers, are allowed to play.
 */
export function unlockSpeech() {
  if (!canSpeak) return;
  const u = new SpeechSynthesisUtterance(' ');
  u.volume = 0;
  window.speechSynthesis.speak(u);
}

// ---------------- Voice search ----------------

const Recognition =
  typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;

// Speech recognition only runs on secure pages (https or localhost)
export const canListen = Boolean(Recognition) && typeof window !== 'undefined' && window.isSecureContext;

/**
 * Listens once. Calls onText(final transcript) or onError(message); returns a stop function.
 */
export function listenOnce({ onText, onPartial, onError, onEnd }) {
  if (!canListen) {
    onError?.('Voice search needs Chrome on https or localhost.');
    onEnd?.();
    return () => {};
  }
  const rec = new Recognition();
  rec.lang = 'en-IN';
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  let finalText = '';
  rec.onresult = (e) => {
    const text = Array.from(e.results)
      .map((r) => r[0].transcript)
      .join(' ')
      .trim();
    if (e.results[e.results.length - 1].isFinal) finalText = text;
    else onPartial?.(text);
  };
  rec.onerror = (e) => {
    if (e.error === 'no-speech' || e.error === 'aborted') return;
    onError?.(e.error === 'not-allowed' ? 'Microphone permission was denied.' : 'Could not hear that — try again.');
  };
  rec.onend = () => {
    if (finalText) onText?.(finalText);
    onEnd?.();
  };
  rec.start();
  return () => rec.abort();
}

/**
 * Reads a spoken request: "navigate to Coimbatore" → { place: 'Coimbatore', go: true },
 * "Palakkad railway station" → { place: 'Palakkad railway station', go: false }.
 */
export function parseVoiceRequest(text) {
  const t = String(text || '').trim().replace(/[.?!]+$/, '');
  const match = t.match(/^(?:please\s+)?(?:navigate|drive|take me|directions|go|route|get me)(?:\s+me)?\s+(?:to|for)\s+(.+)$/i);
  if (match) return { place: match[1].trim(), go: true };
  return { place: t, go: false };
}
