import React from 'react';
import { VEHICLE_TYPES } from '@shared/lockedData.js';

const SLIDERS = [
  { key: 'speedKmh', label: 'Speed', unit: ' km/h', min: 0, max: 90 },
  { key: 'tyrePsi', label: 'Tyre pressure (warns below 26)', unit: ' PSI', min: 16, max: 38 },
  { key: 'fuelPct', label: 'Fuel (warns below 15%)', unit: '%', min: 2, max: 100 },
  { key: 'slopeDeg', label: 'Tilt / slope (warns above 15°)', unit: '°', min: 0, max: 30 },
  { key: 'loadPct', label: 'Load (warns above 100%, truck/bus)', unit: '%', min: 10, max: 140 },
];

/**
 * Admin only: stands in for a car's sensors, so each safety alert can be shown live on
 * the driver's phone. On a real iBox these values come from the vehicle itself.
 */
export default function SensorSimulator({ vehicle, onChange }) {
  if (!vehicle) return null;
  const twoWheeler = Boolean(VEHICLE_TYPES[vehicle.vehicleType]?.twoWheeler);

  return (
    <div className="list-stack">
      <div className="slider-row">
        <div className="slider-head">
          <span>Vehicle class</span>
          <span>Limit {vehicle.safety?.vehicleLimitKmh} km/h</span>
        </div>
        <select
          className="select"
          value={vehicle.vehicleType}
          onChange={(e) => onChange({ vehicleType: e.target.value })}
        >
          {Object.values(VEHICLE_TYPES).map((vt) => (
            <option key={vt.id} value={vt.id}>
              {vt.label} ({vt.speedLimitKmh} km/h)
            </option>
          ))}
        </select>
      </div>

      <div className="grid-equal" style={{ gap: 10 }}>
        {SLIDERS.map((s) => (
          <div key={s.key} className="slider-row">
            <div className="slider-head">
              <span>{s.label}</span>
              <span>
                {vehicle[s.key]}
                {s.unit}
              </span>
            </div>
            <input
              type="range"
              min={s.min}
              max={s.max}
              value={vehicle[s.key]}
              disabled={s.key === 'speedKmh' && vehicle.locked}
              onChange={(e) => onChange({ [s.key]: Number(e.target.value) })}
            />
          </div>
        ))}
      </div>

      <div className="row-wrap">
        <button
          type="button"
          className={`toggle-btn ${vehicle.seatBelt ? 'on' : 'off'}`}
          onClick={() => onChange({ seatBelt: !vehicle.seatBelt })}
        >
          {twoWheeler ? `Helmet: ${vehicle.seatBelt ? 'on' : 'off'}` : `Seat belt: ${vehicle.seatBelt ? 'fastened' : 'off'}`}
        </button>
        {!twoWheeler && (
          <button
            type="button"
            className={`toggle-btn ${vehicle.doorOpen ? 'off' : 'on'}`}
            onClick={() => onChange({ doorOpen: !vehicle.doorOpen })}
          >
            Doors: {vehicle.doorOpen ? 'open' : 'closed'}
          </button>
        )}
        <button
          type="button"
          className="btn btn-sm"
          onClick={() =>
            onChange({ speedKmh: 0, seatBelt: true, doorOpen: false, tyrePsi: 32, fuelPct: 75, slopeDeg: 3, loadPct: 50 })
          }
        >
          Back to all-safe
        </button>
      </div>
    </div>
  );
}
