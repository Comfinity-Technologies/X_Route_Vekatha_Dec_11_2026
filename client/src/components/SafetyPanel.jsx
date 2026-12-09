import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, Gauge, Lock, ShieldAlert, Unlock } from 'lucide-react';
import { VEHICLE_TYPES } from '@shared/lockedData.js';
import { playWarningChime } from '../utils/sound.js';

/** One reading from the vehicle, red or amber when it needs the driver's attention. */
function Reading({ label, value, warn }) {
  return (
    <div className={`stat-tile${warn ? ` reading-${warn}` : ''}`}>
      <div className="muted">{label}</div>
      <div className="stat-value">{value}</div>
    </div>
  );
}

export default function SafetyPanel({ vehicle, muted, onRequestLock }) {
  const [lockFeedback, setLockFeedback] = useState(null);

  if (!vehicle) return null;

  const safety = vehicle.safety || { overallLevel: 'green', alerts: [], vehicleLimitKmh: 60 };
  const typeMeta = VEHICLE_TYPES[vehicle.vehicleType] || VEHICLE_TYPES.car;
  // Bikes and scooters: helmet instead of seat belt, no doors
  const twoWheeler = Boolean(typeMeta.twoWheeler);
  const heavy = vehicle.vehicleType === 'truck' || vehicle.vehicleType === 'bus';
  const statusText = { green: 'All good', amber: 'Check soon', red: 'Needs attention' }[safety.overallLevel];

  async function handleLockClick() {
    const res = await onRequestLock(!vehicle.locked);
    setLockFeedback(res);
    if (res?.blocked) {
      playWarningChime(muted);
    }
  }

  return (
    <div className="grid-2">
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <Gauge size={18} />
            My {twoWheeler ? 'bike' : 'vehicle'}
          </h2>
          <span className={`pill ${safety.overallLevel}`}>{statusText}</span>
        </div>

        <p className="muted" style={{ marginTop: 0 }}>
          Live readings from your {typeMeta.label.toLowerCase()}. You'll get an alert here and on the map if
          anything needs attention.
        </p>

        <div className="reading-grid">
          <Reading
            label={`Speed (limit ${safety.vehicleLimitKmh} km/h)`}
            value={`${vehicle.speedKmh} km/h`}
            warn={vehicle.speedKmh > safety.vehicleLimitKmh ? 'red' : null}
          />
          <Reading
            label={twoWheeler ? 'Helmet' : 'Seat belt'}
            value={vehicle.seatBelt ? (twoWheeler ? 'On' : 'Fastened') : twoWheeler ? 'Off' : 'Not fastened'}
            warn={vehicle.seatBelt ? null : 'red'}
          />
          {!twoWheeler && (
            <Reading label="Doors" value={vehicle.doorOpen ? 'Open' : 'Closed'} warn={vehicle.doorOpen ? 'red' : null} />
          )}
          <Reading label="Tyre pressure" value={`${vehicle.tyrePsi} PSI`} warn={vehicle.tyrePsi < 26 ? 'amber' : null} />
          <Reading label="Fuel" value={`${vehicle.fuelPct}%`} warn={vehicle.fuelPct < 15 ? 'amber' : null} />
          {heavy && <Reading label="Load" value={`${vehicle.loadPct}%`} warn={vehicle.loadPct > 100 ? 'red' : null} />}
        </div>
      </div>

      <div className="list-stack" style={{ gap: 16 }}>
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              <ShieldAlert size={18} />
              Alerts
            </h2>
            <span className={`pill ${safety.overallLevel}`}>{safety.alerts.length} active</span>
          </div>

          {safety.alerts.length === 0 ? (
            <div className="banner green" style={{ marginBottom: 0 }}>
              <div className="row-wrap">
                <CheckCircle2 size={18} />
                <span>Everything looks fine. Drive safe!</span>
              </div>
            </div>
          ) : (
            <div className="list-stack">
              {safety.alerts.map((a) => (
                <div key={a.id} className={`banner ${a.level}`} style={{ marginBottom: 0 }}>
                  <div>
                    <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <AlertTriangle size={15} />
                      {a.title}
                    </div>
                    <div className="muted" style={{ color: 'var(--text)', marginTop: 2 }}>
                      {a.detail}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              {vehicle.locked ? <Lock size={18} color="#22c55e" /> : <Unlock size={18} />}
              Vehicle lock
            </h2>
            <span className={`pill ${vehicle.locked ? 'green' : vehicle.speedKmh > 0 ? 'red' : 'amber'}`}>
              {vehicle.locked ? 'Locked' : vehicle.speedKmh > 0 ? 'Moving' : 'Unlocked'}
            </span>
          </div>

          <p className="muted" style={{ marginTop: 0 }}>
            For your safety the {twoWheeler ? 'bike' : 'vehicle'} can only be locked when it has fully stopped.
          </p>

          <button
            type="button"
            className={`btn ${vehicle.locked ? 'btn-success' : 'btn-primary'}`}
            onClick={handleLockClick}
          >
            {vehicle.locked ? <Unlock size={15} /> : <Lock size={15} />}
            {vehicle.locked ? 'Unlock' : 'Lock'}
          </button>

          {lockFeedback && (
            <div className={`banner ${lockFeedback.blocked ? 'red' : 'green'}`} style={{ marginTop: 12, marginBottom: 0 }}>
              <span>{lockFeedback.reason}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
