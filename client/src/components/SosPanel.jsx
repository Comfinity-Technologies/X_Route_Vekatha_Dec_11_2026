import React, { useState } from 'react';
import { Ambulance, BellRing, Car, Crown, Flame, Hospital, MapPin, PhoneCall, ShieldAlert, Siren } from 'lucide-react';
import { playSirenBurst } from '../utils/sound.js';
import HospitalList from './HospitalList.jsx';

export default function SosPanel({
  sosData,
  muted,
  onTriggerSOS,
  onResolveSOS,
  medical = null, // this car's medical emergency, when on
  onStartMedical,
  onGoToHospital,
  onRefreshHospitals,
  onEndMedical,
  vip = null, // this car's VIP movement, when on
  onStartVip,
  onEndVip,
}) {
  const [reason, setReason] = useState('Accident / breakdown');
  const [ambulancePriority, setAmbulancePriority] = useState(true);
  const [medicalBusy, setMedicalBusy] = useState(false);
  const [medicalNote, setMedicalNote] = useState(null);
  const [vipBusy, setVipBusy] = useState(false);
  const [vipNote, setVipNote] = useState(null);

  const sosState = sosData?.sosState || { active: false };
  const contact = sosData?.emergencyContact || {};
  const services = sosData?.emergencyServices || [];
  const responders = sosState.responders || [];

  async function handleTrigger() {
    playSirenBurst(muted);
    await onTriggerSOS(reason, ambulancePriority);
  }

  async function handleStartMedical() {
    playSirenBurst(muted);
    setMedicalBusy(true);
    setMedicalNote(null);
    try {
      const res = await onStartMedical();
      if (res?.ok === false) setMedicalNote(res.message || 'Could not turn on the medical emergency.');
    } catch {
      setMedicalNote('Medical emergency needs the live server connection. Call 108.');
    } finally {
      setMedicalBusy(false);
    }
  }

  async function handleStartVip() {
    setVipBusy(true);
    setVipNote(null);
    try {
      const res = await onStartVip();
      if (res?.ok === false) setVipNote(res.message || 'Could not turn on VIP movement.');
    } catch {
      setVipNote('VIP movement needs the live server connection.');
    } finally {
      setVipBusy(false);
    }
  }

  return (
    <div className="list-stack">
      <div className={`card medical-card${medical ? ' on' : ''}`}>
        <div className="card-header">
          <h2 className="card-title">
            <Hospital size={18} color="#d93025" />
            Medical emergency
          </h2>
          <span className={`pill ${medical ? 'red' : 'green'}`}>{medical ? 'On' : 'Ready'}</span>
        </div>

        {!medical ? (
          <>
            <p className="muted" style={{ marginTop: 0 }}>
              Someone in the car is seriously ill or hurt (heart attack, accident)? Don&apos;t wait for an ambulance —
              drive them yourself. Your car gets a hospital symbol that every Vegatha driver within 30 km sees moving
              on their map, so they make way. Signals turn green for you and the nearest hospitals are listed.
            </p>
            <button type="button" className="sos-big-btn medical-big-btn" disabled={medicalBusy} onClick={handleStartMedical}>
              {medicalBusy ? 'Turning on…' : '🏥 MEDICAL EMERGENCY'}
            </button>
            {medicalNote && <div className="hazard-alert-error">{medicalNote}</div>}
          </>
        ) : (
          <div className="list-stack">
            <div className="banner red" style={{ marginBottom: 0 }}>
              <div>
                <div style={{ fontWeight: 800 }}>
                  {medical.hospital ? `Heading to ${medical.hospital.name}` : 'Pick a hospital below'}
                </div>
                <div className="muted" style={{ color: 'var(--text)', marginTop: 3 }}>
                  On since {medical.startedAt}. Drivers within 30 km see your car with a hospital symbol and are told to
                  give way. Signals ahead turn green. It turns off by itself when you reach the hospital.
                </div>
              </div>
            </div>
            <div className="field-label" style={{ marginBottom: 0 }}>Nearest hospitals</div>
            <HospitalList medical={medical} onGo={onGoToHospital} onRefresh={onRefreshHospitals} />
            <button type="button" className="btn btn-success" onClick={onEndMedical}>
              Turn off medical emergency
            </button>
          </div>
        )}
      </div>

      {/* More: VIP movement (more options will join it later) */}
      <div className={`card vip-card${vip ? ' on' : ''}`}>
        <div className="card-header">
          <h2 className="card-title">
            <Crown size={18} color="#8e24aa" />
            More — VIP movement
          </h2>
          <span className={`pill ${vip ? 'vip' : 'green'}`}>{vip ? 'On' : 'Ready'}</span>
        </div>
        <p className="muted" style={{ marginTop: 0 }}>
          {vip
            ? `On since ${vip.startedAt}: drivers within 30 km see your car as a purple dot and are told an important person is coming this way.`
            : 'Carrying an important person? Your car shows as a purple dot to every Vegatha driver within 30 km, so they know to expect the road to be cleared. The car keeps driving.'}
        </p>
        {vip ? (
          <button type="button" className="btn btn-success" onClick={onEndVip}>
            Turn off VIP movement
          </button>
        ) : (
          <button type="button" className="btn vip-btn" disabled={vipBusy} onClick={handleStartVip}>
            <Crown size={16} />
            {vipBusy ? 'Turning on…' : 'VIP movement'}
          </button>
        )}
        {vipNote && <div className="hazard-alert-error">{vipNote}</div>}
        <div className="muted" style={{ marginTop: 8, fontSize: 12.5 }}>More options are coming soon.</div>
      </div>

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
            Press SOS after an accident or if your vehicle has broken down. We sound an alarm, tell your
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
    </div>
  );
}
