import React from 'react';
import { Cpu, Layers, Milestone, ShieldOff, X } from 'lucide-react';

export default function RoadmapModal({ open, onClose }) {
  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="card-header">
          <h2 className="card-title">
            <Milestone size={19} color="#e3262b" />
            Not in the Demo — Exroute Vegatha Roadmap
          </h2>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            <X size={15} />
            Close
          </button>
        </div>

        <div className="banner amber">
          <span>
            <strong>Demo Scope Notice:</strong> All speeds, signals, locations, QR payments,
            biometrics, and SOS dispatches in this build are <strong>simulated</strong> for the
            18 December 2026 concept demonstration.
          </span>
        </div>

        <div className="grid-equal" style={{ gap: 14 }}>
          <div className="card" style={{ background: 'var(--surface-soft)' }}>
            <h3 className="card-title" style={{ marginBottom: 10 }}>
              <ShieldOff size={16} color="#f59e0b" />
              Intentionally Excluded from Demo
            </h3>
            <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7, fontSize: 13 }}>
              <li>Physical iBox hardware enclosure (this app / phone acts as the box)</li>
              <li>Real government VAHAN/Sarathi, FASTag toll, bank, and live traffic signal feeds</li>
              <li>Real biometric fingerprint/face and driving licence verification</li>
              <li>Remote vehicle immobilization, one-way enforcement, and highway control</li>
              <li>Rail (trains), maritime (boats and ships) modules</li>
            </ul>
          </div>

          <div className="card" style={{ background: 'var(--surface-soft)' }}>
            <h3 className="card-title" style={{ marginBottom: 10 }}>
              <Layers size={16} color="#22c55e" />
              Post-Demo Rollout Phases
            </h3>
            <div className="list-stack">
              <div className="signal-card">
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>Phase 2 — Pilot Foundation</div>
                  <div className="muted">
                    Persistent server, real map &amp; routing, payment gateway, SMS/OTP, first
                    hardware iBox prototype.
                  </div>
                </div>
              </div>
              <div className="signal-card">
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>Phase 3 — Corridor Live Feeds</div>
                  <div className="muted">
                    Government &amp; toll integrations, live traffic signal feed for one pilot
                    corridor, V2X pilots.
                  </div>
                </div>
              </div>
              <div className="signal-card">
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>Later — Full Priority Control</div>
                  <div className="muted">
                    Vehicle control and emergency priority systems after partnerships &amp; safety
                    certification.
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div
          className="signal-card"
          style={{ marginTop: 14, background: 'rgba(227,38,43,0.08)', borderColor: 'rgba(227,38,43,0.35)' }}
        >
          <div className="row-wrap">
            <Cpu size={18} color="#e3262b" />
            <div style={{ fontSize: 13 }}>
              <strong>Architecture Ready:</strong> Every UI module calls wrapped functions in{' '}
              <code>iboxApi.js</code> (e.g., <code>getSignalState</code>, <code>getVehicles</code>),
              backed by your Express Simulation API with automatic offline fallback.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
