import React, { useEffect, useRef, useState } from 'react';
import { Navigation, PhoneCall, Siren, X } from 'lucide-react';
import { playSirenBurst } from '../utils/sound.js';

export function formatAway(km) {
  if (!Number.isFinite(km)) return '';
  return km < 1 ? `${Math.round(km * 1000)} m away` : `${km.toFixed(1)} km away`;
}

/**
 * Another driver pressed SOS. Every car on the app gets this, nearest first, so anyone
 * close by can head over: "Go help" routes there and tells that driver help is coming.
 * Dismiss only hides the card here; the pin stays on the map until the SOS is cleared.
 */
export default function EmergencyAlertBanner({ emergencies, muted, onRespond }) {
  const [dismissed, setDismissed] = useState(() => new Set());
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState(null);
  const heardRef = useRef(new Set());

  const open = (emergencies || []).filter((e) => !dismissed.has(e.id));

  // A siren once for each new SOS
  useEffect(() => {
    const fresh = (emergencies || []).filter((e) => !heardRef.current.has(e.id));
    fresh.forEach((e) => heardRef.current.add(e.id));
    if (fresh.length) playSirenBurst(muted);
  }, [emergencies, muted]);

  if (!open.length) return null;

  async function respond(emergency) {
    setBusyId(emergency.id);
    setError(null);
    try {
      const res = await onRespond(emergency.id);
      if (res?.ok === false) setError({ id: emergency.id, text: res.message || 'Could not plan a route there.' });
    } catch {
      setError({ id: emergency.id, text: 'Going to help needs the live server connection.' });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      {open.map((e) => (
        <div key={e.id} className="banner red hazard-alert sos-alert" role="alert">
          <div className="hazard-alert-body">
            <Siren size={22} className="hazard-alert-icon" />
            <div>
              <div className="hazard-alert-title">
                SOS: {e.from} needs help
                {e.distanceKm != null && <span className="pill red">{formatAway(e.distanceKm)}</span>}
              </div>
              <div>“{e.reason}”</div>
              <div className="muted">
                {e.place} • since {e.triggeredAt}
                {e.responders > 0 && ` • ${e.responders} driver${e.responders === 1 ? '' : 's'} on the way`}
              </div>
              {error?.id === e.id && <div className="hazard-alert-error">{error.text}</div>}
            </div>
          </div>
          <div className="row-wrap">
            {e.responding ? (
              <span className="pill green">You're on the way</span>
            ) : (
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={busyId !== null}
                onClick={() => respond(e)}
              >
                <Navigation size={14} />
                {busyId === e.id ? 'Planning route…' : 'Go help'}
              </button>
            )}
            {e.phone && (
              <a className="btn btn-sm" href={`tel:${e.phone.replace(/[^\d+]/g, '')}`}>
                <PhoneCall size={14} />
                Call
              </a>
            )}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setDismissed((d) => new Set(d).add(e.id))}
              title="Hide this alert (the SOS stays on the map)"
            >
              <X size={14} />
              Dismiss
            </button>
          </div>
        </div>
      ))}
    </>
  );
}
