import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Crown,
  Ellipsis,
  Hospital,
  MapPin,
  MessageCircle,
  Navigation,
  Radio,
  Search,
  Siren,
  Split,
  TrafficCone,
  TriangleAlert,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import CompassNeedle from './CompassNeedle.jsx';
import HospitalList from './HospitalList.jsx';
import ManeuverIcon from './ManeuverIcon.jsx';
import { playSirenBurst } from '../utils/sound.js';
import { speedAdvisory } from '@shared/simulation.js';
import {
  arrivalClock,
  formatDuration,
  formatNavDistance,
  remainingTrip,
  speak,
  spokenDistance,
  stepIconKind,
  stepSentence,
} from '../utils/navigation.js';

// One-tap reports, like Google Maps' "Add a report"; they go out as V2V hazards at the car
const REPORTS = [
  { id: 'crash', label: 'Crash', message: 'Crash on the road — slow down and take care' },
  { id: 'jam', label: 'Traffic jam', message: 'Traffic jam ahead — expect delays' },
  { id: 'works', label: 'Road works', message: 'Road works ahead — lane closed' },
  { id: 'closed', label: 'Road closed', message: 'Road closed — take alternate route' },
  { id: 'police', label: 'Police check', message: 'Police check ahead' },
  { id: 'flood', label: 'Waterlogging', message: 'Waterlogged road ahead — drive slowly' },
];

// One-tap SOS reasons: a second tap after the SOS button, so a stray touch never sends one.
// These stop the car where it is. Medical is its own button (the car drives on, to a
// hospital), and More holds the rest: VIP movement for now, more options later.
const SOS_REASONS = [
  { id: 'accident', label: 'Accident', message: 'Accident — need help' },
  { id: 'breakdown', label: 'Breakdown', message: 'Vehicle breakdown — need help' },
];

const TRAFFIC_CLASS = { clear: 'green', moderate: 'amber', heavy: 'red' };
const ARRIVED_EXIT_MS = 5000; // the arrival card stays this long, then navigation ends
const COLOR_WORD = { green: 'Green', amber: 'Amber', red: 'Red' };

function lowerFirst(text) {
  return text ? text[0].toLowerCase() + text.slice(1) : text;
}

// Signal advice is written for the screen ("Cruise ~45 km/h — expected GREEN"); make it speakable
function speakable(text) {
  return String(text || '')
    .replace(/~/g, 'about ')
    .replace(/\s*[—–]\s*/g, '. ')
    .replace(/km\/h/g, 'kilometres per hour')
    .replace(/\b(GREEN|AMBER|RED)\b/g, (c) => c.toLowerCase());
}

/**
 * Turn-by-turn navigation drawn over the map, Google Maps style: the green instruction
 * banner, side buttons, speedometer and the ETA bar, plus the spoken prompts.
 */
export default function NavigationOverlay({
  vehicle,
  steps,
  routeLenM,
  plan,
  destination,
  nextSignal,
  upcomingSignals = [],
  signalAdvisory = true,
  sosState = null,
  onSos,
  onSafe,
  medical = null, // this car's medical emergency, when on
  onStartMedical,
  onGoToHospital,
  onEndMedical,
  vip = null, // this car's VIP movement, when on
  onStartVip,
  onEndVip,
  chatUnread = 0,
  onOpenV2V, // V2V panel over the drive: message other drivers without leaving navigation
  onPeekSignal, // (signal) show that signal and its surroundings on the map; the drive carries on
  v2vBadge = 0,
  onOpenChat,
  hazardAlerts = [],
  following,
  muted,
  onToggleMute,
  onRecentre,
  onOverview,
  bearing = 0,
  headingUp = true,
  onToggleHeading,
  onSearch,
  onExit,
  onFinish,
  onReport,
  gps = null, // real GPS mode: { fix, error, onRoute }
  hospitalTrip = false, // a medical emergency driving to this hospital
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [panel, setPanel] = useState(null); // 'report' | 'signals' | 'sos' | 'more'
  const reportOpen = panel === 'report';
  const togglePanel = (name) => setPanel((open) => (open === name ? null : name));
  const sosOn = Boolean(sosState?.active);
  const [reportNote, setReportNote] = useState(null);

  const forward = (vehicle?.direction ?? 1) >= 0;
  const progress = vehicle?.progress || 0;
  const currentM = (forward ? progress : 1 - progress) * routeLenM;
  const leftM = Math.max(0, routeLenM - currentM);
  const arrived = leftM < 15; // measured in the direction of travel, so it's the destination end

  // Steps only describe the road in its planned direction
  const usableSteps = forward && steps?.length ? steps : null;
  const nextIdx = usableSteps ? usableSteps.findIndex((s) => s.fraction * routeLenM > currentM + 3) : -1;
  const next = nextIdx >= 0 ? usableSteps[nextIdx] : null;
  const then = next ? usableSteps[nextIdx + 1] : null;
  const toNextM = next ? next.fraction * routeLenM - currentM : leftM;
  const thenGapM = then ? (then.fraction - next.fraction) * routeLenM : Infinity;

  const trip = remainingTrip(plan, currentM, routeLenM);
  const speed = vehicle?.speedKmh || 0;
  const limit = vehicle?.safety?.effectiveLimitKmh;
  const overLimit = limit && speed > limit;
  const showSignal = signalAdvisory && nextSignal && nextSignal.aheadM < 2500;

  // Hold-your-speed advisory: one speed that reaches the signals on green, kept from signal
  // to signal; more than 5 km/h off it (and missing the green) says slow down or speed up
  const holdKmhRef = useRef(null);
  const advisory =
    signalAdvisory && !arrived && !vehicle?.waitingAtSignal
      ? speedAdvisory(vehicle?.signalAdvice?.greenBands, speed, holdKmhRef.current)
      : null;
  if (advisory) holdKmhRef.current = advisory.targetKmh;
  const advisoryWarn = Boolean(showSignal && advisory && advisory.action !== 'keep');
  const advisoryText = !advisory
    ? null
    : advisory.action === 'keep'
      ? `Keep ${advisory.targetKmh} km/h — green on arrival`
      : `${advisory.action === 'slow' ? 'Reduce' : 'Increase'} speed to ${advisory.targetKmh} km/h to reach the green signal`;
  const signalAdviceText = advisoryText || vehicle?.signalAdvice?.speedAdvice;

  // ---------------- Voice prompts ----------------
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const say = (text, opts) => {
    if (!mutedRef.current) speak(text, opts);
  };
  const spokenStepsRef = useRef(new Map()); // step key → 1 (early prompt) | 2 (at the turn)
  const spokenSignalsRef = useRef(new Set());
  const spokenHazardsRef = useRef(new Set());
  const lastSpeedWarnRef = useRef(0);
  const startedRef = useRef(false);
  const arrivedRef = useRef(false);

  useEffect(() => {
    if (!muted) return;
    window.speechSynthesis?.cancel();
  }, [muted]);

  // Leaving the navigation screen (exit, another tab, logout) silences the voice
  useEffect(() => () => window.speechSynthesis?.cancel(), []);

  // Opening line once the route is known
  useEffect(() => {
    if (startedRef.current || !vehicle) return;
    startedRef.current = true;
    const mentionNext = next && toNextM < 3000;
    if (mentionNext) spokenStepsRef.current.set(`${nextIdx}:${next.fraction}`, 1);
    const first = mentionNext ? ` In ${spokenDistance(toNextM)}, ${lowerFirst(stepSentence(next, destination))}.` : '';
    say(`Starting route to ${destination || 'your destination'}.${first}`, { interrupt: true });
  });

  // Turn prompts: an early one, then one at the turn — like Google Maps
  useEffect(() => {
    if (!next || arrived) return;
    const key = `${nextIdx}:${next.fraction}`;
    const done = spokenStepsRef.current.get(key) || 0;
    const farM = speed >= 70 ? 2000 : speed >= 45 ? 1000 : 500;
    const nearM = speed >= 70 ? 400 : speed >= 45 ? 250 : 120;
    const sentence = stepSentence(next, destination);

    if (toNextM <= nearM && done < 2) {
      spokenStepsRef.current.set(key, 2);
      if (next.type === 'arrive') {
        say(`Your destination${destination ? `, ${destination},` : ''} is ahead.`, { interrupt: true });
        return;
      }
      const lead = toNextM > 60 ? `In ${spokenDistance(toNextM)}, ${lowerFirst(sentence)}` : sentence;
      const tail = then && thenGapM < 300 ? `, then ${lowerFirst(stepSentence(then, destination))}` : '';
      say(`${lead}${tail}.`, { interrupt: true });
    } else if (toNextM <= farM && toNextM > nearM && done < 1) {
      spokenStepsRef.current.set(key, 1);
      say(`In ${spokenDistance(toNextM)}, ${lowerFirst(sentence)}.`);
    }
  }, [nextIdx, Math.round(toNextM / 10), arrived]);

  // Arrival
  useEffect(() => {
    if (!arrived || arrivedRef.current || !startedRef.current) return;
    arrivedRef.current = true;
    say(
      hospitalTrip
        ? `You have reached ${destination || 'the hospital'}. Medical emergency turned off.`
        : `Destination reached${destination ? `: ${destination}` : ''}.`,
      { interrupt: true }
    );
  }, [arrived]);

  // Like Google Maps, navigation ends by itself a few seconds after arriving
  useEffect(() => {
    if (!arrived || !startedRef.current) return undefined;
    const timer = setTimeout(() => onFinish?.(), ARRIVED_EXIT_MS);
    return () => clearTimeout(timer);
  }, [arrived]);

  // The iBox extra: what the next traffic light will be doing when you get there
  useEffect(() => {
    if (!signalAdvisory || !nextSignal || arrived) return;
    const callM = speed >= 60 ? 600 : 300;
    if (nextSignal.aheadM > callM || spokenSignalsRef.current.has(nextSignal.junctionId)) return;
    spokenSignalsRef.current.add(nextSignal.junctionId);
    const colour = nextSignal.curColor;
    const advice = signalAdviceText;
    // Green wave: no colour countdown, just the speed that makes it green
    const status = nextSignal.waveText ? '' : ` is ${colour}, ${nextSignal.curRem} seconds`;
    say(`Traffic signal in ${spokenDistance(nextSignal.aheadM)}${status}.${advice ? ` ${speakable(advice)}.` : ''}`);
  }, [nextSignal?.junctionId, Math.round((nextSignal?.aheadM || 0) / 25)]);

  // Green wave: say once per signal when easing off will turn it green on arrival
  const spokenEaseRef = useRef(new Set());
  const wave = vehicle?.signalAdvice?.greenWave;
  useEffect(() => {
    if (!signalAdvisory || !wave?.easing || arrived || advisoryWarn) return;
    const key = vehicle.signalAdvice.junctionId;
    if (spokenEaseRef.current.has(key)) return;
    spokenEaseRef.current.add(key);
    say(`Green wave. Ease to ${advisory?.targetKmh ?? wave.kmh} kilometres per hour and the next signal will be green.`);
  }, [wave?.easing, vehicle?.signalAdvice?.junctionId]);

  // Off the advised speed: say it and buzz when it starts or the advice changes (at most every 5 s)
  const advisoryWarnRef = useRef({ key: '', at: 0 });
  useEffect(() => {
    if (!advisoryWarn) {
      advisoryWarnRef.current.key = '';
      return;
    }
    const key = `${advisory.action}:${advisory.targetKmh}`;
    const last = advisoryWarnRef.current;
    if (last.key === key || Date.now() - last.at < 5000) return;
    advisoryWarnRef.current = { key, at: Date.now() };
    navigator.vibrate?.([200, 100, 200]);
    say(`${speakable(advisoryText)}.`, { interrupt: true });
  }, [advisoryWarn, advisory?.action, advisory?.targetKmh]);

  // Speeding warning, at most every 30 s
  useEffect(() => {
    if (!overLimit || Date.now() - lastSpeedWarnRef.current < 30000) return;
    lastSpeedWarnRef.current = Date.now();
    say(`Slow down. The speed limit is ${limit} kilometres per hour.`);
  }, [overLimit]);

  // Hazards other drivers report on this road
  useEffect(() => {
    for (const h of hazardAlerts) {
      if (h.status !== 'new' || spokenHazardsRef.current.has(h.hazardId)) continue;
      spokenHazardsRef.current.add(h.hazardId);
      say(`Warning. ${h.message}. Reported near ${h.place}.`, { interrupt: true });
    }
  }, [hazardAlerts]);

  async function sendSos(r) {
    setPanel(null);
    playSirenBurst(muted);
    setReportNote({ level: 'red', text: 'Sending SOS…' });
    try {
      const res = await onSos(r.message);
      const n = res?.reached ?? 0;
      setReportNote({
        level: 'red',
        text: res?.ok === false ? res.message || 'SOS not sent.' : `SOS sent — pinned here${n ? ` for ${n} driver${n === 1 ? '' : 's'} nearby` : ''}.`,
      });
    } catch {
      setReportNote({ level: 'red', text: 'Could not send the SOS. Call 112.' });
    }
    setTimeout(() => setReportNote(null), 5000);
  }

  // Stays on the SOS sheet, which then lists the nearest hospitals to pick from
  async function startMedical() {
    playSirenBurst(muted);
    setReportNote({ level: 'red', text: 'Turning on medical emergency…' });
    try {
      const res = await onStartMedical();
      const n = res?.reached ?? 0;
      setReportNote({
        level: 'red',
        text:
          res?.ok === false
            ? res.message || 'Medical emergency not turned on.'
            : `Medical emergency on${n ? ` — ${n} driver${n === 1 ? '' : 's'} within 30 km alerted` : ''}. Pick a hospital.`,
      });
    } catch {
      setReportNote({ level: 'red', text: 'Medical emergency needs internet. Call 108.' });
    }
    setTimeout(() => setReportNote(null), 5000);
  }

  async function startVip() {
    setPanel(null);
    setReportNote({ level: 'amber', text: 'Turning on VIP movement…' });
    try {
      const res = await onStartVip();
      const n = res?.reached ?? 0;
      setReportNote({
        level: 'amber',
        text:
          res?.ok === false
            ? res.message || 'VIP movement not turned on.'
            : `VIP movement on${n ? ` — ${n} driver${n === 1 ? '' : 's'} within 30 km see you` : ''}.`,
      });
    } catch {
      setReportNote({ level: 'red', text: 'VIP movement needs the internet.' });
    }
    setTimeout(() => setReportNote(null), 5000);
  }

  async function goToHospital(hospitalId) {
    const res = await onGoToHospital(hospitalId);
    if (res?.ok !== false) setPanel(null);
    return res;
  }

  async function sendReport(r) {
    setPanel(null);
    setReportNote({ level: 'amber', text: `Reporting ${r.label.toLowerCase()}…` });
    try {
      const res = await onReport(r.message);
      if (res?.ok === false) {
        setReportNote({ level: 'red', text: res.message || 'Report not sent.' });
      } else {
        const n = res?.delivered ?? 0;
        setReportNote({
          level: 'green',
          text: `Thanks — ${r.label.toLowerCase()} reported${n ? ` to ${n} car${n === 1 ? '' : 's'} behind you` : ''}.`,
        });
      }
    } catch {
      setReportNote({ level: 'red', text: 'Reports need the live server connection.' });
    }
    setTimeout(() => setReportNote(null), 4000);
  }

  // ---------------- Banner content ----------------
  let banner;
  if (arrived) {
    banner = { icon: 'arrive', distance: '', text: 'Destination reached' };
  } else if (next) {
    banner = { icon: stepIconKind(next), distance: formatNavDistance(toNextM), text: stepSentence(next, destination) };
  } else if (vehicle?.signalAdvice?.hasUpcoming && signalAdvisory) {
    // No turn list (offline map or routing down): steer by the signals instead
    const a = vehicle.signalAdvice;
    banner = { icon: 'straight', distance: formatNavDistance(a.distanceAheadM), text: `Signal: ${a.junctionName}` };
  } else {
    banner = { icon: 'straight', distance: formatNavDistance(leftM), text: `Continue to ${destination || 'destination'}` };
  }

  const upcoming = usableSteps && nextIdx >= 0 ? usableSteps.slice(nextIdx, nextIdx + 12) : [];

  return (
    <div className="nav-ui">
      <div className="nav-top">
        <div className="nav-banner">
          <span className="nav-banner-icon">
            <ManeuverIcon kind={banner.icon} size={44} />
          </span>
          <div className="nav-banner-text">
            {banner.distance && <div className="nav-banner-dist">{banner.distance}</div>}
            <div className="nav-banner-step">{banner.text}</div>
          </div>
        </div>
        <div className="nav-under">
          {then && thenGapM < 1000 && !arrived && (
            <div className="nav-then">
              Then <ManeuverIcon kind={stepIconKind(then)} size={24} />
            </div>
          )}
          {showSignal && !arrived && (
            <div className={`nav-signal ${nextSignal.curColor}`}>
              <span className={`signal-lamp ${nextSignal.curColor}`} />
              <div style={{ minWidth: 0 }}>
                <div className="nav-signal-title">
                  Signal in {formatNavDistance(nextSignal.aheadM)} • {nextSignal.waveText || `${nextSignal.curRem}s`}
                </div>
                {signalAdviceText && !advisoryWarn && (
                  <div className="nav-signal-advice">{vehicle.waitingAtSignal && !nextSignal.waveText ? 'Stopped at red light' : signalAdviceText}</div>
                )}
              </div>
            </div>
          )}
        </div>
        {advisoryWarn && (
          <div className={`nav-glosa ${advisory.action}`} role="alert">
            <span className="nav-glosa-kmh">
              <strong>{advisory.targetKmh}</strong>
              <small>km/h</small>
            </span>
            <div className="nav-glosa-text">
              <strong>{advisory.action === 'slow' ? 'Reduce speed' : 'Increase speed'} to {advisory.targetKmh} km/h</strong>
              <span>to reach the green signal • you&apos;re at {speed} km/h</span>
            </div>
          </div>
        )}
        {gps && (
          <div className={`nav-gps ${gps.error ? 'warn' : gps.fix && !gps.onRoute ? 'warn' : 'ok'}`}>
            {gps.error
              ? gps.error
              : !gps.fix
                ? 'Finding your location…'
                : gps.onRoute
                  ? `GPS • ±${gps.fix.accuracyM} m`
                  : 'Off the route — rerouting…'}
          </div>
        )}
      </div>

      {!arrived && (
      <div className="nav-fabs">
        <button
          type="button"
          className="nav-fab"
          onClick={onToggleHeading}
          aria-label={headingUp ? 'Switch to north up' : 'Switch to direction of travel'}
          title={headingUp ? 'Direction of travel (tap for north up)' : 'North up (tap to follow direction)'}
        >
          <CompassNeedle bearing={bearing} size={30} />
        </button>
        <button type="button" className="nav-fab" onClick={onSearch} aria-label="Search" title="Search / change destination">
          <Search size={22} />
        </button>
        <button
          type="button"
          className="nav-fab"
          onClick={onToggleMute}
          aria-label={muted ? 'Unmute voice' : 'Mute voice'}
          title={muted ? 'Voice off' : 'Voice on'}
        >
          {muted ? <VolumeX size={22} /> : <Volume2 size={22} />}
        </button>
        <button type="button" className="nav-fab" onClick={onOverview} aria-label="Route overview" title="Route overview">
          <Split size={22} />
        </button>
        <button
          type="button"
          className={`nav-fab signal${panel === 'signals' ? ' active' : ''}`}
          onClick={() => togglePanel('signals')}
          aria-label="Upcoming signals"
          title="Upcoming signals"
        >
          <TrafficCone size={22} />
          {nextSignal && <span className={`nav-fab-dot ${nextSignal.curColor}`} />}
        </button>
        <button
          type="button"
          className="nav-fab report"
          onClick={() => togglePanel('report')}
          aria-label="Report a hazard"
          title="Report a hazard"
        >
          <TriangleAlert size={22} />
        </button>
        <button
          type="button"
          className={`nav-fab sos${sosOn || medical ? ' on' : ''}`}
          onClick={() => togglePanel('sos')}
          aria-label={sosOn ? 'SOS is on' : medical ? 'Medical emergency is on' : 'Send SOS'}
          title={sosOn ? 'SOS is on' : medical ? 'Medical emergency is on' : 'Send SOS from here'}
        >
          <Siren size={20} />
          <span className="nav-fab-label">SOS</span>
        </button>
      </div>

      )}

      {reportOpen && !arrived && (
        <div className="nav-report">
          <div className="nav-report-title">Report on this road</div>
          <div className="nav-report-grid">
            {REPORTS.map((r) => (
              <button key={r.id} type="button" className="nav-report-btn" onClick={() => sendReport(r)}>
                <TriangleAlert size={18} />
                {r.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {panel === 'signals' && !arrived && (
        <div className="nav-report nav-signals">
          <div className="nav-report-title">
            Upcoming signals{upcomingSignals.length > 0 && ` (${upcomingSignals.length})`}
          </div>
          {!signalAdvisory ? (
            <div className="muted">Signal timing is turned off right now.</div>
          ) : upcomingSignals.length === 0 ? (
            <div className="muted">No more signals on this route.</div>
          ) : (
            <div className="nav-signal-list">
              {upcomingSignals.map((s, i) => (
                <button
                  type="button"
                  key={s.junctionId}
                  className={`nav-signal-row${i === 0 ? ' next' : ''}`}
                  onClick={() => {
                    setPanel(null); // out of the way, so the signal's surroundings show
                    onPeekSignal?.(s);
                  }}
                  title="Show this signal on the map"
                >
                  <span className={`signal-lamp ${s.curColor}`} />
                  <div style={{ minWidth: 0 }}>
                    <div className="nav-signal-name">{s.name}</div>
                    <div className="muted">
                      {formatNavDistance(s.aheadM)} ahead •{' '}
                      {s.waveKmh ? `hold ${s.waveKmh} km/h for green` : s.waveText || `${COLOR_WORD[s.curColor] || s.curColor} ${s.curRem}s`}
                    </div>
                    {i === 0 && signalAdviceText && (
                      <div className="nav-signal-advice">
                        {vehicle.waitingAtSignal && !nextSignal.waveText ? 'Stopped at red light' : signalAdviceText}
                      </div>
                    )}
                  </div>
                  <MapPin size={16} className="nav-signal-go" />
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {panel === 'sos' && !arrived && (
        <div className="nav-report nav-sos">
          {medical ? (
            <>
              <div className="nav-report-title">
                {medical.hospital ? `Medical emergency — to ${medical.hospital.name}` : 'Medical emergency — pick a hospital'}
              </div>
              <div className="muted" style={{ marginBottom: 10 }}>
                Drivers within 30 km see your car and make way. Signals turn green.
              </div>
              <HospitalList medical={medical} onGo={goToHospital} compact />
              <button
                type="button"
                className="btn btn-success"
                style={{ width: '100%', marginTop: 10 }}
                onClick={() => {
                  setPanel(null);
                  onEndMedical();
                }}
              >
                Turn off medical emergency
              </button>
            </>
          ) : sosOn ? (
            <>
              <div className="nav-report-title">Your SOS is on</div>
              <div className="muted" style={{ marginBottom: 10 }}>
                Pinned on the map for drivers nearby.
                {sosState.responders?.length
                  ? ` On the way: ${sosState.responders.map((r) => r.name).join(', ')}.`
                  : ' Waiting for someone to respond…'}
              </div>
              <button
                type="button"
                className="btn btn-success"
                style={{ width: '100%' }}
                onClick={() => {
                  setPanel(null);
                  onSafe();
                }}
              >
                I&apos;m safe — turn off SOS
              </button>
            </>
          ) : (
            <>
              <div className="nav-report-title">Send SOS from here?</div>
              <div className="muted" style={{ marginBottom: 10 }}>
                Accident or breakdown: the car stops here and drivers nearby are alerted. Medical: drive the
                patient to the nearest hospital while others make way.
              </div>
              <div className="nav-report-grid">
                {SOS_REASONS.map((r) => (
                  <button key={r.id} type="button" className="nav-report-btn sos" onClick={() => sendSos(r)}>
                    <Siren size={18} />
                    {r.label}
                  </button>
                ))}
                {onStartMedical && (
                  <button type="button" className="nav-report-btn sos medical" onClick={startMedical}>
                    <Hospital size={18} />
                    Medical
                  </button>
                )}
                <button type="button" className="nav-report-btn more" onClick={() => setPanel('more')}>
                  <Ellipsis size={18} />
                  More
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {panel === 'more' && !arrived && (
        <div className="nav-report nav-sos">
          <div className="nav-report-title">More</div>
          {vip ? (
            <>
              <div className="muted" style={{ marginBottom: 10 }}>
                VIP movement is on since {vip.startedAt}: drivers within 30 km see your car as a purple dot.
              </div>
              <button
                type="button"
                className="btn btn-success"
                style={{ width: '100%' }}
                onClick={() => {
                  setPanel(null);
                  onEndVip?.();
                }}
              >
                Turn off VIP movement
              </button>
            </>
          ) : (
            <div className="nav-report-grid">
              <button type="button" className="nav-report-btn vip" onClick={startVip}>
                <Crown size={18} />
                VIP
              </button>
            </div>
          )}
          <div className="muted" style={{ marginTop: 10, fontSize: 12.5 }}>
            More options are coming soon.
          </div>
          <button type="button" className="btn btn-sm" style={{ marginTop: 8 }} onClick={() => setPanel('sos')}>
            Back to SOS
          </button>
        </div>
      )}
      {reportNote && <div className={`nav-toast ${reportNote.level}`}>{reportNote.text}</div>}

      <div className={`nav-speedo${overLimit ? ' over' : ''}`}>
        {onOpenV2V && !arrived && (
          <button type="button" className="nav-fab nav-chat nav-v2v" onClick={onOpenV2V} aria-label="V2V: message other drivers" title="V2V">
            <Radio size={20} />
            <span className="nav-v2v-label">V2V</span>
            {v2vBadge > 0 && <span className="tab-badge nav-chat-badge">{v2vBadge > 9 ? '9+' : v2vBadge}</span>}
          </button>
        )}
        {onOpenChat && !arrived && (
          <button type="button" className="nav-fab nav-chat" onClick={onOpenChat} aria-label="Nearby chat" title="Nearby chat">
            <MessageCircle size={21} />
            {chatUnread > 0 && <span className="tab-badge nav-chat-badge">{chatUnread > 9 ? '9+' : chatUnread}</span>}
          </button>
        )}
        {limit ? <span className="nav-limit">{limit}</span> : null}
        <div className="nav-speedo-dial">
          <strong>{speed}</strong>
          <small>km/h</small>
        </div>
      </div>

      {!following && !arrived && (
        <button type="button" className="nav-recentre" onClick={onRecentre}>
          <Navigation size={17} />
          Re-centre
        </button>
      )}

      {arrived ? (
        <div className={`nav-bottom nav-arrived${hospitalTrip ? ' hospital' : ''}`}>
          <div className="nav-arrived-flag">
            {hospitalTrip ? <Hospital size={30} /> : <ManeuverIcon kind="arrive" size={34} />}
          </div>
          <div className="nav-arrived-text">
            <div className="nav-arrived-title">{hospitalTrip ? 'Reached the hospital' : 'Destination reached'}</div>
            {destination && <div className="nav-arrived-place">{destination}</div>}
            {hospitalTrip && <div className="nav-arrived-note">Medical emergency turned off • drivers nearby told</div>}
          </div>
          <button type="button" className="btn-teal" onClick={onFinish}>
            Done
          </button>
        </div>
      ) : (
      <div className={`nav-bottom${detailsOpen ? ' open' : ''}`}>
        {detailsOpen && (
          <div className="nav-details">
            {upcoming.length ? (
              upcoming.map((s, i) => {
                const atM = s.fraction * routeLenM - currentM;
                return (
                  <div key={`${s.fraction}-${i}`} className="nav-step-row">
                    <span className="nav-step-icon">
                      <ManeuverIcon kind={stepIconKind(s)} size={22} />
                    </span>
                    <span className="nav-step-text">{stepSentence(s, destination)}</span>
                    <span className="nav-step-dist">{formatNavDistance(atM)}</span>
                  </div>
                );
              })
            ) : (
              <div className="muted">Turn list loads with the street map.</div>
            )}
          </div>
        )}
        <div className="nav-bar">
          <button type="button" className="nav-round" onClick={onExit} aria-label="Exit navigation">
            <X size={24} />
          </button>
          <button type="button" className="nav-eta" onClick={() => setDetailsOpen((o) => !o)}>
            <span className={`nav-eta-time ${TRAFFIC_CLASS[trip.traffic]}`}>
              {arrived ? 'Arrived' : formatDuration(trip.sec)}
            </span>
            <span className="nav-eta-sub">
              {formatNavDistance(leftM)} • {arrivalClock(trip.sec)}
            </span>
          </button>
          <button
            type="button"
            className="nav-round"
            onClick={() => setDetailsOpen((o) => !o)}
            aria-label={detailsOpen ? 'Hide steps' : 'Show steps'}
          >
            {detailsOpen ? <ChevronDown size={24} /> : <ChevronUp size={24} />}
          </button>
        </div>
      </div>
      )}
    </div>
  );
}
