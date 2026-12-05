import React, { useCallback, useEffect, useState } from 'react';
import {
  CreditCard,
  Gauge,
  LayoutDashboard,
  LogOut,
  Map,
  Milestone,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Siren,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { INITIAL_DEMO_USER } from '@shared/lockedData.js';
import AdminDashboardPanel from './components/AdminDashboardPanel.jsx';
import AuthOnboarding from './components/AuthOnboarding.jsx';
import FacilitiesAndCommercePanel from './components/FacilitiesAndCommercePanel.jsx';
import HomeAndMapPanel from './components/HomeAndMapPanel.jsx';
import RoadmapModal from './components/RoadmapModal.jsx';
import SafetyPanel from './components/SafetyPanel.jsx';
import SosPanel from './components/SosPanel.jsx';
import {
  getActiveConnection,
  getTransportMode,
  iboxApi,
  setTransportMode,
} from './services/iboxApi.js';

const TABS = [
  { id: 'home', label: 'Home & Map', icon: Map },
  { id: 'safety', label: 'Safety & Lock', icon: Gauge },
  { id: 'sos', label: 'SOS', icon: Siren, isSos: true },
  { id: 'commerce', label: 'Parking & Pay', icon: CreditCard },
  { id: 'admin', label: 'Admin', icon: LayoutDashboard },
  { id: 'auth', label: 'Driver Profile', icon: ShieldCheck },
];

export default function App() {
  const [activeTab, setActiveTab] = useState('auth');
  const [mode, setMode] = useState(getTransportMode());
  const [connection, setConnection] = useState(getActiveConnection());
  const [muted, setMuted] = useState(false);
  const [roadmapOpen, setRoadmapOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);

  const [user, setUser] = useState(INITIAL_DEMO_USER);
  const [corridorData, setCorridorData] = useState(null);
  const [simPace, setSimPace] = useState('auto');
  const [vehicles, setVehicles] = useState([]);
  const [signals, setSignals] = useState([]);
  const [v2vMessages, setV2vMessages] = useState([]);
  const [sosData, setSosData] = useState(null);
  const [facilities, setFacilities] = useState([]);
  const [paymentsData, setPaymentsData] = useState(null);
  const [adminData, setAdminData] = useState(null);

  const syncAll = useCallback(async () => {
    try {
      const [
        healthRes,
        sessionRes,
        corridorRes,
        vehiclesRes,
        signalsRes,
        v2vRes,
        sosRes,
        facRes,
        payRes,
        adminRes,
      ] = await Promise.all([
        iboxApi.checkHealth(),
        iboxApi.getSession(),
        iboxApi.getCorridor(),
        iboxApi.getVehicles(),
        iboxApi.getSignals(),
        iboxApi.getV2V(),
        iboxApi.getSOS(),
        iboxApi.getFacilities(),
        iboxApi.getPayments(),
        iboxApi.getAdminState(),
      ]);

      setConnection(healthRes?.connection || getActiveConnection());
      if (sessionRes?.user) setUser(sessionRes.user);
      setCorridorData(corridorRes);
      if (vehiclesRes?.simPace) setSimPace(vehiclesRes.simPace);
      setVehicles(vehiclesRes?.vehicles || []);
      setSignals(signalsRes?.signals || []);
      setV2vMessages(v2vRes?.messages || []);
      setSosData(sosRes);
      setFacilities(facRes?.facilities || []);
      setPaymentsData(payRes);
      setAdminData(adminRes);
    } catch {
      setConnection('offline');
    }
  }, []);

  useEffect(() => {
    syncAll();
    const timer = setInterval(syncAll, 500);
    return () => clearInterval(timer);
  }, [syncAll]);

  function handleChangeMode(nextMode) {
    setTransportMode(nextMode);
    setMode(nextMode);
    syncAll();
  }

  async function handleLogin(payload) {
    const res = await iboxApi.login(payload);
    if (res?.user) setUser(res.user);
    await syncAll();
    return res;
  }

  async function handleRegister(payload) {
    const res = await iboxApi.register(payload);
    if (res?.user) setUser(res.user);
    await syncAll();
    return res;
  }

  async function handleVerify(method, code) {
    const res = await iboxApi.verify(method, code);
    if (res?.user) setUser(res.user);
    await syncAll();
    return res;
  }

  async function handleTelemetryChange(patch) {
    await iboxApi.updateTelemetry(patch);
    await syncAll();
  }

  async function handleRequestLock(wantLocked) {
    const res = await iboxApi.requestLock(wantLocked);
    await syncAll();
    return res;
  }

  async function handlePingV2V(message, level) {
    const res = await iboxApi.pingV2V(message, level);
    await syncAll();
    return res;
  }

  async function handlePlanRoute(payload) {
    const res = await iboxApi.planRoute(payload);
    await syncAll();
    return res;
  }

  async function handleTriggerSOS(reason, ambulancePriority) {
    await iboxApi.triggerSOS(reason, ambulancePriority);
    await syncAll();
  }

  async function handleResolveSOS() {
    await iboxApi.resolveSOS();
    await syncAll();
  }

  async function handlePayBill(billId) {
    await iboxApi.payBill(billId);
    await syncAll();
  }

  async function handleDeductToll() {
    await iboxApi.deductToll();
    await syncAll();
  }

  async function handleGenerateLoadBill(payload) {
    const res = await iboxApi.generateLoadBill(payload);
    await syncAll();
    return res;
  }

  async function handleToggleControl(key, value) {
    await iboxApi.toggleAdminFunction(key, value);
    await syncAll();
  }

  async function handleResetDemo() {
    await iboxApi.resetDemo();
    setUser(INITIAL_DEMO_USER);
    setActiveTab('auth');
    setToolsOpen(false);
    await syncAll();
  }

  async function handleLogout() {
    const res = await iboxApi.logout();
    if (res?.user) setUser(res.user);
    setActiveTab('auth');
    await syncAll();
  }

  const canAccessApp = Boolean(user?.authenticated && user?.verified);
  const effectiveTab = canAccessApp ? activeTab : 'auth';

  // On phones the tab row scrolls sideways; keep the selected tab in view
  useEffect(() => {
    document
      .querySelector('.nav-tab.active')
      ?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  }, [effectiveTab, canAccessApp]);
  const primaryVehicle = vehicles.find((v) => v.isPrimary) || vehicles[0];
  const overallSafety = primaryVehicle?.safety?.overallLevel || 'green';
  const sosActive = Boolean(sosData?.sosState?.active);

  return (
    <div>
      {/* Clean Top Bar */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-logo">
            <img src="/logo-dark.png" alt="Exroute Vegatha" />
          </div>
          <div>
            <div className="brand-title">iBox</div>
            <div className="brand-sub">Smart Mobility &amp; Signal Cockpit</div>
          </div>
        </div>

        <div className="topbar-actions">
          <div className="topbar-status">
            <span className="pill sim">Simulated Demo</span>

            <span className={`pill ${connection === 'api' ? 'green' : 'amber'}`}>
              {connection === 'api' ? <Wifi size={13} /> : <WifiOff size={13} />}
              {connection === 'api' ? 'API Live' : 'Offline Mode'}
            </span>

            {canAccessApp && (
              <span className={`pill ${sosActive ? 'red' : overallSafety}`}>
                <span className="dot" />
                {sosActive ? 'SOS Active' : `Safety ${overallSafety.toUpperCase()}`}
              </span>
            )}

            {canAccessApp && (
              <span className="pill pill-user">
                🪪 {user.name} • {user.licenceNo}
              </span>
            )}
          </div>

          <div className="topbar-buttons">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setToolsOpen((o) => !o)}
              title="Demo Controls & Mode"
            >
              <Settings2 size={14} />
              <span className="btn-label">Options</span>
            </button>

            {canAccessApp && (
              <button type="button" className="btn btn-sm" onClick={handleLogout} title="Logout">
                <LogOut size={14} />
                <span className="btn-label">Logout</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Collapsible Demo Options Drawer */}
      {toolsOpen && (
        <div
          className="container fade-in"
          style={{ paddingTop: 12, paddingBottom: 0 }}
        >
          <div className="card" style={{ padding: '14px 18px' }}>
            <div className="row-between" style={{ flexWrap: 'wrap' }}>
              <div className="row-wrap">
                <span className="muted" style={{ fontWeight: 600 }}>
                  Connection Mode:
                </span>
                <div className="segmented">
                  {[
                    { id: 'auto', label: 'Auto (API + Offline)' },
                    { id: 'offline', label: 'Offline Only' },
                    { id: 'api', label: 'API Only' },
                  ].map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className={`seg-btn ${mode === m.id ? 'active' : ''}`}
                      onClick={() => handleChangeMode(m.id)}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="row-wrap">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setMuted((m) => !m)}
                >
                  {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                  {muted ? 'Audio Muted' : 'Audio On'}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setRoadmapOpen(true);
                    setToolsOpen(false);
                  }}
                >
                  <Milestone size={14} />
                  Roadmap
                </button>
                <button type="button" className="btn btn-sm" onClick={handleResetDemo}>
                  <RotateCcw size={14} />
                  Reset Demo
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Centered Pill Navigation (Unlocked after Login & Verification) */}
      {canAccessApp && (
        <div className="nav-bar-wrap">
          <nav className="nav-tabs" aria-label="iBox Modules">
            {TABS.map((t) => {
              const Icon = t.icon;
              const isActive = effectiveTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  className={`nav-tab ${isActive ? 'active' : ''} ${t.isSos ? 'sos-tab' : ''}`}
                  onClick={() => setActiveTab(t.id)}
                >
                  <Icon size={15} />
                  {t.label}
                </button>
              );
            })}
          </nav>
        </div>
      )}

      {/* Main Content */}
      <main className="container fade-in" key={effectiveTab}>
        {effectiveTab === 'auth' && (
          <AuthOnboarding
            user={user}
            onLogin={handleLogin}
            onRegister={handleRegister}
            onVerify={handleVerify}
            onEnterDemo={() => {
              if (canAccessApp) setActiveTab('home');
            }}
          />
        )}

        {effectiveTab === 'home' && (
          <HomeAndMapPanel
            corridorData={corridorData}
            simPace={simPace}
            vehicles={vehicles}
            signals={signals}
            v2vMessages={v2vMessages}
            adminControls={adminData?.controls}
            onTelemetryChange={handleTelemetryChange}
            onPingV2V={handlePingV2V}
            onPlanRoute={handlePlanRoute}
          />
        )}

        {effectiveTab === 'safety' && (
          <SafetyPanel
            vehicle={primaryVehicle}
            muted={muted || adminData?.controls?.speedAlertSound === false}
            onTelemetryChange={handleTelemetryChange}
            onRequestLock={handleRequestLock}
          />
        )}

        {effectiveTab === 'sos' && (
          <SosPanel
            sosData={sosData}
            muted={muted || adminData?.controls?.speedAlertSound === false}
            onTriggerSOS={handleTriggerSOS}
            onResolveSOS={handleResolveSOS}
          />
        )}

        {effectiveTab === 'commerce' && (
          <FacilitiesAndCommercePanel
            facilities={facilities}
            paymentsData={paymentsData}
            primaryVehicle={primaryVehicle}
            onPayBill={handlePayBill}
            onDeductToll={handleDeductToll}
            onGenerateLoadBill={handleGenerateLoadBill}
          />
        )}

        {effectiveTab === 'admin' && (
          <AdminDashboardPanel
            adminData={adminData}
            onToggleControl={handleToggleControl}
          />
        )}
      </main>

      <RoadmapModal open={roadmapOpen} onClose={() => setRoadmapOpen(false)} />
    </div>
  );
}
