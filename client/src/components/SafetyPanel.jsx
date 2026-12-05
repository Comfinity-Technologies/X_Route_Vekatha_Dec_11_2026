import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Gauge,
  Lock,
  ShieldAlert,
  Unlock,
} from 'lucide-react';
import { VEHICLE_TYPES } from '@shared/lockedData.js';
import { playWarningChime } from '../utils/sound.js';

export default function SafetyPanel({ vehicle, muted, onTelemetryChange, onRequestLock }) {
  const [lockFeedback, setLockFeedback] = useState(null);

  if (!vehicle) return null;

  const safety = vehicle.safety || { overallLevel: 'green', alerts: [], vehicleLimitKmh: 60 };

  async function handleLockClick() {
    const res = await onRequestLock(!vehicle.locked);
    setLockFeedback(res);
    if (res?.blocked) {
      playWarningChime(muted);
    }
  }

  return (
    <div className="grid-2">
      {/* Module 4: Safety Dashboard (Sliders & Toggles) */}
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <Gauge size={18} />
            Vehicle Telemetry &amp; Safety Sensors
          </h2>
          <span className={`pill ${safety.overallLevel}`}>
            Status: {safety.overallLevel.toUpperCase()}
          </span>
        </div>

        <p className="muted" style={{ marginTop: 0 }}>
          Adjust simulated sensors below to test overspeed ({VEHICLE_TYPES[vehicle.vehicleType]?.label}{' '}
          limit {safety.vehicleLimitKmh} km/h), seat belt/door moving alerts, tyre &lt; 26 PSI, fuel
          &lt; 15%, slope &gt; 15°, and truck/bus load &gt; 100%.
        </p>

        <div className="grid-equal" style={{ gap: 10 }}>
          {/* Vehicle Type */}
          <div className="slider-row">
            <div className="slider-head">
              <span>Vehicle Class</span>
              <span>Limit {safety.vehicleLimitKmh} km/h</span>
            </div>
            <select
              className="select"
              value={vehicle.vehicleType}
              onChange={(e) => onTelemetryChange({ vehicleType: e.target.value })}
            >
              {Object.values(VEHICLE_TYPES).map((vt) => (
                <option key={vt.id} value={vt.id}>
                  {vt.label} ({vt.speedLimitKmh} km/h)
                </option>
              ))}
            </select>
          </div>

          {/* Speed Slider */}
          <div className="slider-row">
            <div className="slider-head">
              <span>Speed</span>
              <span>{vehicle.speedKmh} km/h</span>
            </div>
            <input
              type="range"
              min="0"
              max="90"
              value={vehicle.speedKmh}
              disabled={vehicle.locked}
              onChange={(e) => onTelemetryChange({ speedKmh: Number(e.target.value) })}
            />
          </div>

          {/* Tyre Pressure */}
          <div className="slider-row">
            <div className="slider-head">
              <span>Tyre Pressure (Warn &lt; 26 PSI)</span>
              <span>{vehicle.tyrePsi} PSI</span>
            </div>
            <input
              type="range"
              min="16"
              max="38"
              value={vehicle.tyrePsi}
              onChange={(e) => onTelemetryChange({ tyrePsi: Number(e.target.value) })}
            />
          </div>

          {/* Fuel */}
          <div className="slider-row">
            <div className="slider-head">
              <span>Fuel Level (Warn &lt; 15%)</span>
              <span>{vehicle.fuelPct}%</span>
            </div>
            <input
              type="range"
              min="2"
              max="100"
              value={vehicle.fuelPct}
              onChange={(e) => onTelemetryChange({ fuelPct: Number(e.target.value) })}
            />
          </div>

          {/* Slope / Tilt */}
          <div className="slider-row">
            <div className="slider-head">
              <span>Tilt / Slope (Warn &gt; 15°)</span>
              <span>{vehicle.slopeDeg}°</span>
            </div>
            <input
              type="range"
              min="0"
              max="30"
              value={vehicle.slopeDeg}
              onChange={(e) => onTelemetryChange({ slopeDeg: Number(e.target.value) })}
            />
          </div>

          {/* Load */}
          <div className="slider-row">
            <div className="slider-head">
              <span>Payload (Warn &gt; 100% Truck/Bus)</span>
              <span>{vehicle.loadPct}%</span>
            </div>
            <input
              type="range"
              min="10"
              max="140"
              value={vehicle.loadPct}
              onChange={(e) => onTelemetryChange({ loadPct: Number(e.target.value) })}
            />
          </div>
        </div>

        {/* Toggles */}
        <div className="row-wrap" style={{ marginTop: 12 }}>
          <button
            type="button"
            className={`toggle-btn ${vehicle.seatBelt ? 'on' : 'off'}`}
            onClick={() => onTelemetryChange({ seatBelt: !vehicle.seatBelt })}
          >
            Seat Belt: {vehicle.seatBelt ? 'FASTENED' : 'OFF'}
          </button>

          <button
            type="button"
            className={`toggle-btn ${vehicle.doorOpen ? 'off' : 'on'}`}
            style={vehicle.doorOpen ? { background: 'var(--red-bg)', color: '#fca5a5', borderColor: 'var(--red)' } : undefined}
            onClick={() => onTelemetryChange({ doorOpen: !vehicle.doorOpen })}
          >
            Doors: {vehicle.doorOpen ? 'OPEN' : 'CLOSED'}
          </button>

          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              onTelemetryChange({
                speedKmh: 0,
                seatBelt: true,
                doorOpen: false,
                tyrePsi: 32,
                fuelPct: 75,
                slopeDeg: 3,
                loadPct: 50,
              })
            }
          >
            Reset Safe Baseline (0 km/h)
          </button>
        </div>
      </div>

      {/* Right: Colour-Coded Alerts + Module 5 Lock Interlock */}
      <div className="list-stack" style={{ gap: 16 }}>
        {/* Module 5: Lock Interlock */}
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              {vehicle.locked ? <Lock size={18} color="#22c55e" /> : <Unlock size={18} />}
              Safety Lock Interlock
            </h2>
            <span className={`pill ${vehicle.locked ? 'green' : vehicle.speedKmh > 0 ? 'red' : 'amber'}`}>
              {vehicle.locked
                ? 'LOCKED'
                : vehicle.speedKmh > 0
                  ? `MOVING (${vehicle.speedKmh} km/h)`
                  : 'STOPPED (0 km/h)'}
            </span>
          </div>

          <p className="muted" style={{ marginTop: 0 }}>
            Rule from founder&apos;s note: <strong>Lock is only allowed when speed is 0 km/h</strong>
            ; refused immediately while the vehicle is moving.
          </p>

          <div className="row-wrap">
            <button
              type="button"
              className={`btn ${vehicle.locked ? 'btn-success' : 'btn-primary'}`}
              onClick={handleLockClick}
            >
              {vehicle.locked ? <Unlock size={15} /> : <Lock size={15} />}
              {vehicle.locked ? 'Unlock Vehicle' : 'Engage Safety Lock'}
            </button>

            {vehicle.speedKmh > 0 && !vehicle.locked && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onTelemetryChange({ speedKmh: 0 })}
              >
                Bring Speed to 0 km/h
              </button>
            )}
          </div>

          {lockFeedback && (
            <div
              className={`banner ${lockFeedback.blocked ? 'red' : 'green'}`}
              style={{ marginTop: 12, marginBottom: 0 }}
            >
              <span>{lockFeedback.reason}</span>
            </div>
          )}
        </div>

        {/* Active Colour-Coded Safety Alerts */}
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              <ShieldAlert size={18} />
              Active Colour-Coded Alerts
            </h2>
            <span className={`pill ${safety.overallLevel}`}>
              {safety.alerts.length} Active
            </span>
          </div>

          {safety.alerts.length === 0 ? (
            <div className="banner green" style={{ marginBottom: 0 }}>
              <div className="row-wrap">
                <CheckCircle2 size={18} />
                <span>All vehicle telemetry parameters are within safe green thresholds.</span>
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
                    <div className="muted" style={{ color: '#e2e8f0', marginTop: 2 }}>
                      {a.detail}
                    </div>
                  </div>
                  <span className={`pill ${a.level}`}>{a.level.toUpperCase()}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
