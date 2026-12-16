import React, { useEffect, useRef, useState } from 'react';
import { Crown, Hospital, PhoneCall, X } from 'lucide-react';
import { playSirenBurst, playWarningChime } from '../utils/sound.js';
import { speak } from '../utils/navigation.js';
import { formatAway } from './EmergencyAlertBanner.jsx';

/**
 * Cars within 30 km that other drivers should make way for: one rushing a patient to
 * hospital (red, siren) or a VIP movement (purple, chime). Each is announced once; the card
 * stays while it is in range, or until dismissed. Its symbol keeps moving on the map either way.
 */
export default function MedicalAlertBanner({ medicalCars = [], vipCars = [], muted }) {
  const [dismissed, setDismissed] = useState(() => new Set());
  const heardRef = useRef(new Set());
  const all = [...medicalCars.map((m) => ({ ...m, kind: 'medical' })), ...vipCars.map((m) => ({ ...m, kind: 'vip' }))];

  useEffect(() => {
    const fresh = all.filter((m) => !heardRef.current.has(m.id));
    if (!fresh.length) return;
    fresh.forEach((m) => heardRef.current.add(m.id));
    const m = fresh[0];
    if (m.kind === 'medical') playSirenBurst(muted);
    else playWarningChime(muted);
    if (!muted) {
      const away = m.distanceKm != null ? `, ${m.distanceKm < 1 ? 'very close' : `${Math.round(m.distanceKm)} kilometres away`}` : '';
      speak(
        m.kind === 'medical'
          ? `Medical emergency vehicle${away}. Please give way.`
          : `VIP movement${away}. Expect the road to be cleared.`,
        { interrupt: true }
      );
    }
  }, [medicalCars, vipCars, muted]);

  const open = all.filter((m) => !dismissed.has(m.id));
  if (!open.length) return null;

  return (
    <>
      {open.map((m) => {
        const vip = m.kind === 'vip';
        return (
          <div key={m.id} className={`banner red hazard-alert medical-alert${vip ? ' vip-alert' : ''}`} role="alert">
            <div className="hazard-alert-body">
              <span className="medical-alert-icon" aria-hidden="true">
                {vip ? <Crown size={18} /> : <Hospital size={20} />}
              </span>
              <div>
                <div className="hazard-alert-title">
                  {vip ? 'VIP movement on this way' : 'Medical emergency vehicle — please give way'}
                  {m.distanceKm != null && <span className={`pill ${vip ? 'vip' : 'red'}`}>{formatAway(m.distanceKm)}</span>}
                  {m.approaching && <span className="pill amber">Coming closer</span>}
                </div>
                <div>
                  {vip ? (
                    <>An important person is travelling with {m.from}. Expect the road to be cleared.</>
                  ) : (
                    <>
                      {m.from} is taking a patient to {m.hospital ? <strong>{m.hospital}</strong> : 'hospital'}.
                    </>
                  )}
                </div>
                <div className="muted">
                  {vip ? 'Shown as a purple dot on your map' : 'Its hospital symbol moves on your map'} • since {m.startedAt}
                </div>
              </div>
            </div>
            <div className="row-wrap">
              {m.phone && !vip && (
                <a className="btn btn-sm" href={`tel:${m.phone.replace(/[^\d+]/g, '')}`}>
                  <PhoneCall size={14} />
                  Call
                </a>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setDismissed((d) => new Set(d).add(m.id))}
                title="Hide this alert (the vehicle stays on the map)"
              >
                <X size={14} />
                Dismiss
              </button>
            </div>
          </div>
        );
      })}
    </>
  );
}
