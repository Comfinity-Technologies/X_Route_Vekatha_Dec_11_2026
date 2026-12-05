import React, { useState } from 'react';
import { Ambulance, BellRing, Flame, PhoneCall, ShieldAlert, Siren } from 'lucide-react';
import { playSirenBurst } from '../utils/sound.js';

export default function SosPanel({
  sosData,
  muted,
  onTriggerSOS,
  onResolveSOS,
}) {
  const [reason, setReason] = useState('Medical / roadside emergency on Smart Corridor');
  const [ambulancePriority, setAmbulancePriority] = useState(true);

  const sosState = sosData?.sosState || { active: false };
  const contact = sosData?.emergencyContact || {};
  const services = sosData?.emergencyServices || [];

  async function handleTrigger() {
    playSirenBurst(muted);
    await onTriggerSOS(reason, ambulancePriority);
  }

  return (
    <div className="grid-2">
      {/* Left: SOS Trigger & Contact Notification */}
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <Siren size={18} color="#ef4444" />
            SOS &amp; Emergency Dispatch
          </h2>
          <span className={`pill ${sosState.active ? 'red' : 'green'}`}>
            {sosState.active ? 'EMERGENCY ACTIVE' : 'STANDBY'}
          </span>
        </div>

        <p className="muted" style={{ marginTop: 0 }}>
          Pressing SOS triggers an audible &amp; visual alarm, notifies your emergency contact,
          stops vehicle motion, and can activate <strong>Ambulance Priority Corridor</strong>{' '}
          (turning corridor signals green for emergency clearance).
        </p>

        <div className="list-stack" style={{ marginBottom: 14 }}>
          <div>
            <label className="field-label">Emergency Reason / Preset</label>
            <input
              className="input"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>

          <div className="row-between">
            <span className="muted">Activate Ambulance Priority Signal Corridor</span>
            <button
              type="button"
              className={`toggle-btn ${ambulancePriority ? 'on' : 'off'}`}
              onClick={() => setAmbulancePriority((v) => !v)}
            >
              {ambulancePriority ? 'YES — Clear Signals' : 'NO'}
            </button>
          </div>
        </div>

        {!sosState.active ? (
          <button type="button" className="sos-big-btn" onClick={handleTrigger}>
            🚨 TRIGGER SOS EMERGENCY ALARM
          </button>
        ) : (
          <div className="list-stack">
            <button type="button" className="sos-big-btn active" onClick={handleTrigger}>
              🚨 SOS ALARM ACTIVE — RE-PING DISPATCH
            </button>
            <button type="button" className="btn btn-success" onClick={onResolveSOS}>
              Clear SOS &amp; Restore Normal Signals
            </button>
          </div>
        )}

        {sosState.active && (
          <div className="banner red" style={{ marginTop: 14, marginBottom: 0 }}>
            <div>
              <div style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6 }}>
                <BellRing size={16} />
                Emergency Contact Notified ({sosState.triggeredAt})
              </div>
              <div className="muted" style={{ color: '#fee2e2', marginTop: 3 }}>
                SMS + Live Corridor Pin sent to <strong>{contact.name}</strong> ({contact.phone}).
                {sosState.ambulancePriorityActive
                  ? ' Ambulance priority green wave is active across J1–J4.'
                  : ''}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Right: Nearest Police / Fire / Ambulance */}
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <PhoneCall size={18} />
            Nearest Emergency Units (Simulated List)
          </h2>
          <span className="pill sim">Fake List</span>
        </div>

        <div className="list-stack">
          {services.map((svc) => {
            const Icon =
              svc.type === 'police' ? ShieldAlert : svc.type === 'fire' ? Flame : Ambulance;
            return (
              <div key={svc.id} className="signal-card">
                <div className="row-wrap">
                  <Icon size={20} color="#f87171" />
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 14 }}>{svc.name}</div>
                    <div className="muted">
                      {svc.phone} • {svc.distanceKm} km away
                    </div>
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <span className="pill red">ETA {svc.etaMin} min</span>
                </div>
              </div>
            );
          })}

          <div className="banner amber" style={{ marginTop: 6, marginBottom: 0 }}>
            <div>
              <div style={{ fontWeight: 700 }}>Primary Emergency Contact</div>
              <div className="muted" style={{ color: '#fef3c7' }}>
                {contact.name} • {contact.phone}
              </div>
            </div>
            <span className={`pill ${sosState.contactNotified ? 'red' : 'green'}`}>
              {sosState.contactNotified ? 'Alerted' : 'Ready'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
