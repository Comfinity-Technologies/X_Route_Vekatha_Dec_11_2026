import React, { useState } from 'react';
import { Ambulance, BellRing, Car, Flame, MapPin, PhoneCall, ShieldAlert, Siren } from 'lucide-react';
import { playSirenBurst } from '../utils/sound.js';

export default function SosPanel({
  sosData,
  muted,
  onTriggerSOS,
  onResolveSOS,
}) {
  const [reason, setReason] = useState('Medical / roadside emergency');
  const [ambulancePriority, setAmbulancePriority] = useState(true);

  const sosState = sosData?.sosState || { active: false };
  const contact = sosData?.emergencyContact || {};
  const services = sosData?.emergencyServices || [];
  const responders = sosState.responders || [];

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
            Emergency SOS
          </h2>
          <span className={`pill ${sosState.active ? 'red' : 'green'}`}>
            {sosState.active ? 'SOS on' : 'Ready'}
          </span>
        </div>

        <p className="muted" style={{ marginTop: 0 }}>
          Press SOS if you are in danger or your vehicle has broken down. We sound an alarm, tell your
          emergency contact, stop the vehicle and show your location to other Vegatha drivers nearby so
          they can come to help. Ambulance priority turns the traffic signals green for the ambulance.
        </p>

        <div className="list-stack" style={{ marginBottom: 14 }}>
          <div>
            <label className="field-label">What happened?</label>
            <input
              className="input"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>

          <div className="row-between">
            <span className="muted">Ambulance priority (green signals)</span>
            <button
              type="button"
              className={`toggle-btn ${ambulancePriority ? 'on' : 'off'}`}
              onClick={() => setAmbulancePriority((v) => !v)}
            >
              {ambulancePriority ? 'On' : 'Off'}
            </button>
          </div>
        </div>

        {!sosState.active ? (
          <button type="button" className="sos-big-btn" onClick={handleTrigger}>
            🚨 SEND SOS
          </button>
        ) : (
          <div className="list-stack">
            <button type="button" className="sos-big-btn active" onClick={handleTrigger}>
              🚨 SOS IS ON — SEND AGAIN
            </button>
            <button type="button" className="btn btn-success" onClick={onResolveSOS}>
              I'm safe now — turn off SOS
            </button>
          </div>
        )}

        {sosState.active && (
          <div className="banner red" style={{ marginTop: 14, marginBottom: 0 }}>
            <div>
              <div style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6 }}>
                <BellRing size={16} />
                Help is on the way (since {sosState.triggeredAt})
              </div>
              <div className="muted" style={{ color: 'var(--text)', marginTop: 3 }}>
                Your location was sent to <strong>{contact.name}</strong> ({contact.phone}).
                {sosState.ambulancePriorityActive ? ' Signals ahead are being turned green for the ambulance.' : ''}
              </div>
            </div>
          </div>
        )}

        {sosState.active && (
          <div className="banner amber" style={{ marginTop: 14, marginBottom: 0 }}>
            <div>
              <div style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6 }}>
                <MapPin size={16} />
                {sosState.latLng ? 'Shown on other drivers’ maps' : 'Sharing needs the live server connection'}
              </div>
              {responders.length > 0 ? (
                <div className="list-stack" style={{ marginTop: 6, gap: 4 }}>
                  {responders.map((r) => (
                    <div key={`${r.name}-${r.at}`} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Car size={14} />
                      <strong>{r.name}</strong>
                      <span className="muted">is on the way (since {r.at})</span>
                    </div>
                  ))}
                </div>
              ) : (
                sosState.latLng && (
                  <div className="muted" style={{ color: 'var(--text)', marginTop: 3 }}>
                    Waiting for a nearby driver to respond…
                  </div>
                )
              )}
            </div>
          </div>
        )}
      </div>

      {/* Right: Nearest Police / Fire / Ambulance */}
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <PhoneCall size={18} />
            Nearest emergency services
          </h2>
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
              <div style={{ fontWeight: 700 }}>Your emergency contact</div>
              <div className="muted" style={{ color: 'var(--text)' }}>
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
