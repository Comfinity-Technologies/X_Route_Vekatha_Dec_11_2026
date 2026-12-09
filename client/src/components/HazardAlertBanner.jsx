import React, { useState } from 'react';
import { AlertTriangle, Route, X } from 'lucide-react';

function formatAhead(meters) {
  if (!(meters > 0)) return '';
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} km ahead` : `${Math.round(meters)} m ahead`;
}

/**
 * A road hazard another driver sent over V2V, on this car's route. Stays on screen
 * (on every tab) until the driver takes the alternate route or dismisses it.
 */
export default function HazardAlertBanner({ alerts, onAvoid, onDismiss }) {
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState(null);
  const open = (alerts || []).filter((a) => a.status === 'new');
  if (!open.length) return null;

  async function avoid(alert) {
    setBusyId(alert.hazardId);
    setError(null);
    try {
      const res = await onAvoid(alert.hazardId);
      if (res?.ok === false) setError(res.message || 'Could not find an alternate route.');
    } catch {
      setError('Alternate routes need the live server connection.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      {open.map((alert) => (
        <div key={alert.hazardId} className="banner red hazard-alert" role="alert">
          <div className="hazard-alert-body">
            <AlertTriangle size={22} className="hazard-alert-icon" />
            <div>
              <div className="hazard-alert-title">
                V2V hazard: {alert.place}
                {alert.aheadM > 0 && <span className="pill red">{formatAhead(alert.aheadM)}</span>}
              </div>
              <div>“{alert.message}”</div>
              <div className="muted">
                From {alert.from} • {alert.receivedAt}
              </div>
              {error && busyId === null && <div className="hazard-alert-error">{error}</div>}
            </div>
          </div>
          <div className="row-wrap">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busyId !== null}
              onClick={() => avoid(alert)}
            >
              <Route size={14} />
              {busyId === alert.hazardId ? 'Finding route…' : 'Take alternate route'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busyId !== null}
              onClick={() => onDismiss(alert.hazardId)}
              title="Keep my route"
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
