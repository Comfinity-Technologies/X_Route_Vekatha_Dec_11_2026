import React, { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  Car,
  Gauge,
  Lock,
  LogOut,
  MessageCircle,
  Milestone,
  RotateCcw,
  ShieldCheck,
  Siren,
  Sliders,
  TriangleAlert,
  Users,
} from 'lucide-react';
import Avatar from './components/Avatar.jsx';
import RoadmapModal from './components/RoadmapModal.jsx';
import SensorSimulator from './components/SensorSimulator.jsx';
import FleetMap from './components/admin/FleetMap.jsx';
import { AdminAuthError, adminApi } from './services/adminApi.js';

// System switches the admin turns on or off for every driver at once
const CONTROL_LABELS = {
  signalAdvisory: { label: 'Signal countdown & speed advice', desc: 'Next-signal timer and green-wave speed on the driver map' },
  greenWave: {
    label: 'Green wave (no red lights)',
    desc: 'Advise the speed that reaches every signal on green; drivers see green or a short wait, never red',
  },
  v2vBroadcast: { label: 'Driver-to-driver warnings (V2V)', desc: 'Drivers can report hazards and message each other' },
  autoTollDeduction: { label: 'Automatic toll payment', desc: 'Charge the toll when a vehicle passes the toll plaza' },
  overloadEnforcement: { label: 'Overload checks', desc: 'Flag trucks and buses carrying more than 100% load' },
  ambulancePriorityMode: { label: 'Ambulance priority (all signals)', desc: 'Hold signals green for emergency vehicles' },
  speedAlertSound: { label: 'Alert sounds', desc: 'Warning chimes and sirens on drivers’ phones' },
  demoTraffic: {
    label: 'Demo traffic',
    desc: 'Show a pretend truck, shuttle and ambulance on every driver’s map, with their V2V messages. For demos only.',
  },
};

const PACES = [
  { id: '1x', label: 'Real speed' },
  { id: 'auto', label: 'Fast' },
  { id: '10x', label: '10×' },
  { id: '50x', label: '50×' },
];

function AdminLogin({ onSignedIn }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await adminApi.login(password);
      onSignedIn();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin-login">
      <form className="card" onSubmit={submit}>
        <div className="auth-logo">
          <img src="/logo.png" alt="Exroute Vegatha" />
        </div>
        <h1 className="admin-login-title">Vegatha Admin</h1>
        <p className="muted" style={{ marginTop: 0 }}>
          Control room for every driver on the app. Drivers use the app at the main address.
        </p>
        {error && (
          <div className="banner red">
            <span>{error}</span>
          </div>
        )}
        <label className="field-label" htmlFor="admin-password">
          Admin password
        </label>
        <input
          id="admin-password"
          className="input"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoFocus
        />
        <button type="submit" className="btn btn-primary" style={{ width: '100%', marginTop: 14 }} disabled={busy || !password}>
          <ShieldCheck size={16} />
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}

function ago(sec) {
  if (sec < 60) return 'just now';
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  return `${Math.floor(sec / 3600)} hr ago`;
}

/** Every chat message on the app, newest first: reported ones on top, delete or block. */
function ChatModeration({ onError }) {
  const [data, setData] = useState(null);
  const [onlyReported, setOnlyReported] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await adminApi.chat());
    } catch (err) {
      onError(err);
    }
  }, [onError]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [load]);

  async function act(fn) {
    try {
      await fn();
    } catch (err) {
      onError(err);
    }
    load();
  }

  const messages = (data?.messages || [])
    .filter((m) => !onlyReported || m.reports > 0)
    .sort((a, b) => Number(b.reports > 0) - Number(a.reports > 0));

  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">
          <MessageCircle size={18} />
          Driver chat
        </h2>
        <button
          type="button"
          className={`btn btn-sm ${onlyReported ? 'btn-primary' : ''}`}
          onClick={() => setOnlyReported((v) => !v)}
        >
          {onlyReported ? 'Showing reported' : 'Show reported only'}
        </button>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        Three reports hide a message from drivers until you restore or delete it. Blocking stops a driver posting
        and removes their messages.
      </p>
      <div className="list-stack" style={{ maxHeight: 420, overflowY: 'auto' }}>
        {messages.length === 0 && <div className="muted">No messages.</div>}
        {messages.map((m) => (
          <div key={m.id} className={`signal-card admin-chat${m.reports ? ' reported' : ''}`}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700 }}>
                {m.from}{' '}
                <span className="muted">
                  • {m.kind === 'lookingfor' ? 'Looking for' : m.kind === 'seen' ? 'Seen it' : 'Road update'} • {ago(m.ageSec)}
                </span>
              </div>
              {m.text && <div style={{ overflowWrap: 'anywhere' }}>{m.text}</div>}
              {m.hasImage && <img className="admin-chat-img" src={adminApi.chatImageUrl(m.id)} alt="Shared" />}
              <div className="row-wrap" style={{ marginTop: 4 }}>
                {m.reports > 0 && <span className="pill red">{m.reports} report{m.reports === 1 ? '' : 's'}</span>}
                {m.hidden && <span className="pill amber">Hidden from drivers</span>}
              </div>
            </div>
            <div className="list-stack" style={{ gap: 6, flexShrink: 0 }}>
              {m.hidden && (
                <button type="button" className="btn btn-sm" onClick={() => act(() => adminApi.restoreChat(m.id))}>
                  Restore
                </button>
              )}
              <button type="button" className="btn btn-sm" onClick={() => act(() => adminApi.deleteChat(m.id))}>
                Delete
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  if (window.confirm(`Block ${m.from} from the chat? Their messages are removed.`)) {
                    act(() => adminApi.blockChat(m.licenceKey, true));
                  }
                }}
              >
                Block driver
              </button>
            </div>
          </div>
        ))}
      </div>
      {data?.blocked?.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <div className="muted" style={{ fontWeight: 600, marginBottom: 6 }}>
            Blocked licences
          </div>
          <div className="row-wrap">
            {data.blocked.map((key) => (
              <button key={key} type="button" className="btn btn-sm" onClick={() => act(() => adminApi.blockChat(key, false))}>
                {key} • Unblock
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function StatTile({ Icon, label, value, tone }) {
  return (
    <div className={`stat-tile${tone ? ` reading-${tone}` : ''}`}>
      <div className="muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <Icon size={14} />
        {label}
      </div>
      <div className="stat-value">{value}</div>
    </div>
  );
}

function CarPanel({ car, onTelemetry, onResolveSos, onReset }) {
  const v = car.vehicle;
  const safety = v?.safety || { overallLevel: 'green', alerts: [] };

  return (
    <div className="list-stack" style={{ gap: 16 }}>
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <Avatar name={car.driver.name} photo={car.driver.photo} size={30} />
            {car.driver.name || 'Driver'}
          </h2>
          <span className={`pill ${car.online ? 'green' : ''}`}>{car.online ? 'Online' : `Seen ${car.lastSeenSec}s ago`}</span>
        </div>
        <div className="muted" style={{ color: 'var(--text)' }}>
          Licence {car.driver.licenceNo || '—'}
          {car.driver.phone && <> • {car.driver.phone}</>}
          {v && (
            <>
              {' '}
              • {v.plate} • {car.route.travelMode === 'bike' ? 'Bike' : 'Car'}
            </>
          )}
        </div>
        <div className="muted" style={{ marginTop: 4 }}>
          Trip: {car.route.from} → {car.route.to}
          {v && <> • {v.speedKmh} km/h • {Math.round((v.progress || 0) * 100)}% done</>}
          {v?.locked && (
            <>
              {' '}
              • <Lock size={12} /> locked
            </>
          )}
        </div>

        {car.sosState?.active && (
          <div className="banner red" style={{ marginTop: 12, marginBottom: 0 }}>
            <span>
              <strong>SOS since {car.sosState.triggeredAt}:</strong> {car.sosState.message}
            </span>
            <button type="button" className="btn btn-sm" onClick={onResolveSos}>
              Close SOS
            </button>
          </div>
        )}

        <div className="list-stack" style={{ marginTop: 12 }}>
          {safety.alerts.length === 0 ? (
            <span className="pill green">No safety alerts</span>
          ) : (
            safety.alerts.map((a) => (
              <div key={a.id} className={`banner ${a.level}`} style={{ marginBottom: 0, padding: '8px 12px' }}>
                <span>
                  <strong>{a.title}</strong> — {a.detail}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <Gauge size={18} />
            Sensor simulator
          </h2>
          <span className="pill sim">Demo</span>
        </div>
        <p className="muted" style={{ marginTop: 0 }}>
          Stands in for the vehicle&apos;s sensors: changes show up live on this driver&apos;s phone.
        </p>
        <SensorSimulator vehicle={v} onChange={onTelemetry} />
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <Car size={18} />
            Drive simulation
          </h2>
        </div>
        <div className="list-stack">
          <div className="segmented" style={{ flexWrap: 'wrap' }}>
            {PACES.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`seg-btn ${car.simPace === p.id ? 'active' : ''}`}
                onClick={() => onTelemetry({ simPace: p.id })}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="row-wrap">
            <button
              type="button"
              className={`btn btn-sm ${v?.liveLocation ? 'btn-primary' : ''}`}
              onClick={() => onTelemetry({ liveLocation: !v?.liveLocation })}
            >
              Simulated drive {v?.liveLocation ? 'on' : 'off'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                onTelemetry({ jumpBeforeNextSignalM: 1500, liveLocation: true, speedKmh: v?.speedKmh > 0 ? v.speedKmh : 50 })
              }
            >
              Jump to 1.5 km before next signal
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                if (window.confirm(`Reset ${car.driver.name || 'this driver'}'s app? They will be signed out.`)) onReset();
              }}
            >
              <RotateCcw size={14} />
              Reset this driver
            </button>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <Bell size={18} />
            Recent events
          </h2>
        </div>
        <div className="list-stack" style={{ maxHeight: 260, overflowY: 'auto' }}>
          {car.notifications.map((n) => (
            <div key={n.id} className={`banner ${n.level || 'green'}`} style={{ marginBottom: 0, padding: '8px 12px' }}>
              <span style={{ fontSize: 13 }}>
                <strong>{n.module}:</strong> {n.text}
              </span>
              <span className="muted" style={{ flexShrink: 0 }}>
                {n.timestamp}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function AdminApp() {
  const [signedIn, setSignedIn] = useState(adminApi.isSignedIn());
  const [fleet, setFleet] = useState(null);
  const [error, setError] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [roadmapOpen, setRoadmapOpen] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setFleet(await adminApi.fleet());
      setError(null);
    } catch (err) {
      if (err instanceof AdminAuthError) setSignedIn(false);
      else setError('Can’t reach the server — retrying…');
    }
  }, []);

  useEffect(() => {
    if (!signedIn) return undefined;
    refresh();
    const timer = setInterval(refresh, 1000);
    return () => clearInterval(timer);
  }, [signedIn, refresh]);

  useEffect(() => {
    document.title = 'Vegatha Admin';
  }, []);

  const handleError = useCallback((err) => {
    if (err instanceof AdminAuthError) setSignedIn(false);
    else setError(err.message);
  }, []);

  if (!signedIn) return <AdminLogin onSignedIn={() => setSignedIn(true)} />;

  const cars = fleet?.cars || [];
  const emergencies = fleet?.emergencies || [];
  const selected = cars.find((c) => c.carId === selectedId) || null;
  const online = cars.filter((c) => c.online);
  const withAlerts = cars.filter((c) => c.vehicle?.safety?.overallLevel === 'red');

  async function act(fn) {
    try {
      await fn();
    } catch (err) {
      handleError(err);
    }
    refresh();
  }

  return (
    <div className="app admin-app">
      <header className="topbar">
        <div className="brand">
          <div className="brand-logo">
            <img src="/logo.png" alt="Exroute Vegatha" />
          </div>
          <div>
            <div className="brand-title">Admin</div>
            <div className="brand-sub">Vegatha control room</div>
          </div>
        </div>
        <div className="topbar-buttons">
          <button type="button" className="btn btn-sm" onClick={() => setRoadmapOpen(true)}>
            <Milestone size={14} />
            <span className="btn-label">Roadmap</span>
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={async () => {
              await adminApi.logout();
              setSignedIn(false);
            }}
          >
            <LogOut size={14} />
            <span className="btn-label">Sign out</span>
          </button>
        </div>
      </header>

      <main className="container fade-in" style={{ paddingTop: 16 }}>
        {error && (
          <div className="banner amber">
            <span>{error}</span>
          </div>
        )}

        {emergencies.map((e) => (
          <div key={e.carId} className="banner red" role="alert">
            <span>
              <Siren size={15} /> <strong>SOS: {e.from}</strong> — {e.reason} (since {e.triggeredAt})
              {e.responders.length > 0 && <> • on the way: {e.responders.join(', ')}</>}
            </span>
            <button type="button" className="btn btn-sm" onClick={() => setSelectedId(e.carId)}>
              View driver
            </button>
          </div>
        ))}

        <div className="reading-grid admin-stats">
          <StatTile Icon={Users} label="Drivers online" value={online.length} />
          <StatTile Icon={Siren} label="Active SOS" value={emergencies.length} tone={emergencies.length ? 'red' : null} />
          <StatTile Icon={TriangleAlert} label="Road warnings" value={fleet?.hazards?.length ?? 0} />
          <StatTile Icon={Gauge} label="Vehicles with alerts" value={withAlerts.length} tone={withAlerts.length ? 'amber' : null} />
        </div>

        <div className="grid-2">
          <div className="list-stack" style={{ gap: 16 }}>
            <div className="card">
              <div className="card-header">
                <h2 className="card-title">
                  <Users size={18} />
                  Drivers
                </h2>
                <span className="pill">{cars.length} total</span>
              </div>
              <FleetMap cars={cars} emergencies={emergencies} selectedId={selectedId} onSelect={setSelectedId} />
              <div className="list-stack" style={{ marginTop: 12 }}>
                {cars.length === 0 && <div className="muted">No drivers yet. They appear here as soon as they open the app.</div>}
                {cars.map((c) => {
                  const level = c.sosState?.active ? 'red' : c.vehicle?.safety?.overallLevel || 'green';
                  return (
                    <button
                      key={c.carId}
                      type="button"
                      className={`signal-card admin-driver${c.carId === selectedId ? ' selected' : ''}`}
                      onClick={() => setSelectedId(c.carId)}
                    >
                      <div className="row-wrap" style={{ flexWrap: 'nowrap', minWidth: 0 }}>
                        <Avatar name={c.driver.name} photo={c.driver.photo} size={30} />
                        <div style={{ minWidth: 0, textAlign: 'left' }}>
                          <div style={{ fontWeight: 700 }}>
                            {c.driver.name || 'Driver'}
                            {!c.driver.signedIn && <span className="muted"> (not signed in)</span>}
                          </div>
                          <div className="muted">
                            {c.route.from} → {c.route.to} • {c.vehicle?.speedKmh ?? 0} km/h
                          </div>
                        </div>
                      </div>
                      <div className="row-wrap" style={{ flexWrap: 'nowrap' }}>
                        {!c.online && <span className="pill">away</span>}
                        <span className={`pill ${level}`}>{c.sosState?.active ? 'SOS' : level === 'green' ? 'OK' : 'Alert'}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="card">
              <div className="card-header">
                <h2 className="card-title">
                  <Sliders size={18} />
                  System switches
                </h2>
                <span className="pill">All drivers</span>
              </div>
              <div className="list-stack">
                {Object.entries(CONTROL_LABELS).map(([key, meta]) => {
                  const isOn = Boolean(fleet?.controls?.[key]);
                  return (
                    <div key={key} className="signal-card">
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 13 }}>{meta.label}</div>
                        <div className="muted">{meta.desc}</div>
                      </div>
                      <button
                        type="button"
                        className={`toggle-btn ${isOn ? 'on' : 'off'}`}
                        onClick={() => act(() => adminApi.setControl(key, !isOn))}
                      >
                        {isOn ? 'ON' : 'OFF'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {selected ? (
            <CarPanel
              car={selected}
              onTelemetry={(patch) => act(() => adminApi.setTelemetry(selected.carId, patch))}
              onResolveSos={() => act(() => adminApi.resolveSos(selected.carId))}
              onReset={() => act(() => adminApi.resetCar(selected.carId))}
            />
          ) : (
            <div className="card muted">Select a driver on the map or in the list to see their vehicle and controls.</div>
          )}
        </div>

        <div style={{ marginTop: 16 }}>
          <ChatModeration onError={handleError} />
        </div>
      </main>

      <RoadmapModal open={roadmapOpen} onClose={() => setRoadmapOpen(false)} />
    </div>
  );
}
