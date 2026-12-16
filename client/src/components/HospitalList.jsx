import React, { useState } from 'react';
import { Hospital, Navigation, PhoneCall, RefreshCw } from 'lucide-react';

/**
 * Nearest hospitals while a medical emergency is on: Go plans the fastest way there and
 * starts navigation at once (signals turn green, other drivers see the car coming).
 */
export default function HospitalList({ medical, onGo, onRefresh, compact = false }) {
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState(null);
  const hospitals = medical?.hospitals || [];
  const headingTo = medical?.hospital?.name;

  async function go(h) {
    setBusyId(h.id);
    setError(null);
    try {
      const res = await onGo(h.id);
      if (res?.ok === false) setError(res.message || 'Could not plan a route there.');
    } catch {
      setError('Going to the hospital needs the live server connection.');
    } finally {
      setBusyId(null);
    }
  }

  async function refresh() {
    setBusyId('refresh');
    setError(null);
    try {
      await onRefresh?.();
    } catch {
      setError('Searching needs the live server connection.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className={`hospital-list${compact ? ' compact' : ''}`}>
      {medical?.hospitalsLoading || busyId === 'refresh' ? (
        <div className="muted">Finding hospitals near you…</div>
      ) : hospitals.length === 0 ? (
        <div className="muted">
          No hospitals found nearby. Call 108 for an ambulance, or use the Hospitals button on the map.
          {onRefresh && (
            <button type="button" className="btn btn-sm" style={{ marginTop: 8 }} onClick={refresh}>
              <RefreshCw size={14} />
              Search again
            </button>
          )}
        </div>
      ) : (
        hospitals.map((h, i) => {
          const current = headingTo === h.name;
          return (
            <div key={h.id} className={`hospital-row${current ? ' current' : ''}`}>
              <span className="hospital-row-icon" aria-hidden="true">
                <Hospital size={16} />
              </span>
              <div className="hospital-row-text">
                <div className="hospital-row-name">
                  {h.name}
                  {i === 0 && !headingTo && <span className="pill green">Nearest</span>}
                </div>
                <div className="muted">
                  {h.distanceKm} km away{h.area ? ` • ${h.area}` : ''}
                </div>
              </div>
              {h.phone && !compact && (
                <a className="btn btn-sm" href={`tel:${h.phone.replace(/[^\d+]/g, '')}`} aria-label={`Call ${h.name}`}>
                  <PhoneCall size={14} />
                </a>
              )}
              {current ? (
                <span className="pill red">Going</span>
              ) : (
                <button type="button" className="btn btn-danger btn-sm" disabled={busyId !== null} onClick={() => go(h)}>
                  <Navigation size={14} />
                  {busyId === h.id ? 'Planning…' : 'Go'}
                </button>
              )}
            </div>
          );
        })
      )}
      {error && <div className="hazard-alert-error">{error}</div>}
    </div>
  );
}
