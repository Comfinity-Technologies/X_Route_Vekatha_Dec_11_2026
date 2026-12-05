import React from 'react';
import { Activity, Bell, Sliders, Truck } from 'lucide-react';
import CorridorMap from './CorridorMap.jsx';

const CONTROL_LABELS = {
  signalAdvisory: {
    label: 'Traffic Signal Advisory & Speed Advice',
    desc: 'Show ~200m approach alerts and green-wave target speed',
  },
  v2vBroadcast: {
    label: 'V2V Mesh Alert Broadcast',
    desc: 'Allow vehicles to exchange hazard and braking packets',
  },
  autoTollDeduction: {
    label: 'Automatic Smart Toll Deduction',
    desc: 'Auto-debit corridor toll when crossing Smart Toll Plaza',
  },
  overloadEnforcement: {
    label: 'Heavy Vehicle Overload Enforcement',
    desc: 'Flag >100% cargo weight on trucks & buses',
  },
  ambulancePriorityMode: {
    label: 'Ambulance Priority Signal Override',
    desc: 'Hold J1–J4 signals GREEN for emergency corridor clearance',
  },
  speedAlertSound: {
    label: 'Cabin Audio Warning Chimes',
    desc: 'Play audible alert on lock interlock block or SOS',
  },
};

export default function AdminDashboardPanel({ adminData, onToggleControl }) {
  if (!adminData) return null;

  const { vehicles = [], signals = [], controls = {}, notifications = [], sosState = {} } =
    adminData;

  return (
    <div className="list-stack" style={{ gap: 16 }}>
      {sosState.active && (
        <div className="banner red" style={{ marginBottom: 0 }}>
          <span>
            <strong>ADMIN ALERT:</strong> Active SOS triggered at {sosState.triggeredAt} —{' '}
            {sosState.message}
          </span>
          <span className="pill red">PRIORITY DISPATCH</span>
        </div>
      )}

      <div className="grid-2">
        {/* All Vehicles on Corridor Map */}
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              <Truck size={18} />
              Fleet Map &amp; Live Units
            </h2>
            <span className="pill sim">{vehicles.length} Simulated Units</span>
          </div>

          <CorridorMap
            activeRoute={adminData.activeRoute}
            vehicles={vehicles}
            signals={signals}
            compact
          />

          <div className="list-stack" style={{ marginTop: 12 }}>
            {vehicles.map((v) => (
              <div key={v.id} className="signal-card">
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>
                    {v.id} • {v.callsign} ({v.plate})
                  </div>
                  <div className="muted">
                    Driver: {v.driverName} • {v.position?.roadName} • Load {v.loadPct}% • Fuel{' '}
                    {v.fuelPct}%
                  </div>
                </div>
                <div className="row-wrap">
                  <span className="pill">{v.speedKmh} km/h</span>
                  <span className={`pill ${v.safety?.overallLevel || 'green'}`}>
                    {(v.safety?.overallLevel || 'green').toUpperCase()}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Right: Function ON/OFF Toggles + Colour-Coded Notification Feed */}
        <div className="list-stack" style={{ gap: 16 }}>
          <div className="card">
            <div className="card-header">
              <h2 className="card-title">
                <Sliders size={18} />
                System Function ON / OFF Controls
              </h2>
              <span className="pill">Shared State</span>
            </div>

            <div className="list-stack">
              {Object.entries(CONTROL_LABELS).map(([key, meta]) => {
                const isOn = Boolean(controls[key]);
                return (
                  <div key={key} className="signal-card">
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 13 }}>{meta.label}</div>
                      <div className="muted">{meta.desc}</div>
                    </div>
                    <button
                      type="button"
                      className={`toggle-btn ${isOn ? 'on' : 'off'}`}
                      onClick={() => onToggleControl(key, !isOn)}
                    >
                      {isOn ? 'ON' : 'OFF'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <h2 className="card-title">
                <Bell size={18} />
                Colour-Coded Notifications
              </h2>
              <span className="pill">
                <Activity size={12} /> {notifications.length} Events
              </span>
            </div>

            <div className="list-stack" style={{ maxHeight: 280, overflowY: 'auto' }}>
              {notifications.map((n) => (
                <div
                  key={n.id}
                  className={`banner ${n.level || 'green'}`}
                  style={{ marginBottom: 0, padding: '9px 12px' }}
                >
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 12 }}>
                      [{n.module}] {n.text}
                    </div>
                  </div>
                  <span className="muted" style={{ flexShrink: 0 }}>
                    {n.timestamp}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
