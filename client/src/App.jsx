import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CircleHelp,
  CreditCard,
  Gauge,
  LogOut,
  Map,
  MessageCircle,
  ShieldCheck,
  Siren,
  WifiOff,
} from 'lucide-react';
import { INITIAL_DEMO_USER } from '@shared/lockedData.js';
import AuthOnboarding from './components/AuthOnboarding.jsx';
import ChatPanel from './components/ChatPanel.jsx';
import Avatar from './components/Avatar.jsx';
import EmergencyAlertBanner from './components/EmergencyAlertBanner.jsx';
import FacilitiesAndCommercePanel from './components/FacilitiesAndCommercePanel.jsx';
import HazardAlertBanner from './components/HazardAlertBanner.jsx';
import HelpPanel from './components/HelpPanel.jsx';
import HomeAndMapPanel from './components/HomeAndMapPanel.jsx';
import MedicalAlertBanner from './components/MedicalAlertBanner.jsx';
import SafetyPanel from './components/SafetyPanel.jsx';
import SosPanel from './components/SosPanel.jsx';
import TripHome from './components/TripHome.jsx';
import {
  getActiveConnection,
  iboxApi,
} from './services/iboxApi.js';
import { getPositionOnce, loadGpsMode, saveGpsMode } from './utils/gps.js';
import { speak } from './utils/navigation.js';

const TABS = [
  { id: 'home', label: 'Map', longLabel: 'Home & Map', icon: Map },
  { id: 'chat', label: 'Chat', longLabel: 'Nearby Chat', icon: MessageCircle },
  { id: 'safety', label: 'Safety', longLabel: 'My Vehicle', icon: Gauge, desktopOnly: true }, // phones: 5 tabs is enough
  { id: 'sos', label: 'SOS', longLabel: 'SOS', icon: Siren, isSos: true },
  { id: 'commerce', label: 'Pay', longLabel: 'Parking & Pay', icon: CreditCard },
  { id: 'help', label: 'Help', longLabel: 'Help', icon: CircleHelp },
  { id: 'auth', label: 'Profile', longLabel: 'My Profile', icon: ShieldCheck, desktopOnly: true },
];

// The phone's real position for an SOS, when the driver uses real GPS. A few seconds at
// most: without a fix the server uses where the car is on its route.
// Phones and tablets open on the full-screen map (like Google Maps); "Search here" opens the planner
const TOUCH_LAYOUT_QUERY = '(max-width: 1024px)';

function useTouchLayout() {
  const [touch, setTouch] = useState(() => window.matchMedia(TOUCH_LAYOUT_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(TOUCH_LAYOUT_QUERY);
    const update = () => setTouch(mq.matches);
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return touch;
}

async function gpsFixIfOn() {
  if (!loadGpsMode()) return null;
  return getPositionOnce(4000).catch(() => null);
}

export default function App() {
  const [activeTab, setActiveTab] = useState('auth');
  const [connection, setConnection] = useState(getActiveConnection());
  const [muted, setMuted] = useState(false);
  const [homeStage, setHomeStage] = useState('explore'); // map screen: explore | preview | nav

  const [user, setUser] = useState(INITIAL_DEMO_USER);
  const [corridorData, setCorridorData] = useState(null);
  const [simPace, setSimPace] = useState('1x');
  const [vehicles, setVehicles] = useState([]);
  const [signals, setSignals] = useState([]);
  const [v2vMessages, setV2vMessages] = useState([]);
  const [hazardAlerts, setHazardAlerts] = useState([]);
  const [emergencies, setEmergencies] = useState([]); // other drivers' live SOS
  const [medicalCars, setMedicalCars] = useState([]); // cars within 30 km rushing a patient to hospital
  const [vipCars, setVipCars] = useState([]); // VIP movements within 30 km
  const [carsOnline, setCarsOnline] = useState(1);
  const [sosData, setSosData] = useState(null);
  const [facilities, setFacilities] = useState([]);
  const [paymentsData, setPaymentsData] = useState(null);
  const [controls, setControls] = useState(null); // system switches the admin sets
  const [chat, setChat] = useState(null); // nearby chat: { messages, radiusKm, offline }
  const [chatOpen, setChatOpen] = useState(false); // the chat sheet over the navigation screen
  const [passenger, setPassenger] = useState(false); // "I'm a passenger": may type in chat while moving
  const [readChatIds, setReadChatIds] = useState(() => new Set());
  // One-shot requests to the map screen, cleared once it has acted on them
  const [mapRequest, setMapRequest] = useState(null); // 'preview' (show the new route) | 'navigate'
  const touchLayout = useTouchLayout();
  // Who moves the car: the demo drive along the route, or the phone's real GPS
  const [gpsMode, setGpsModeState] = useState(loadGpsMode);
  const setGpsMode = useCallback((on) => {
    setGpsModeState(on);
    saveGpsMode(on);
  }, []);
  const [tripPlanned, setTripPlanned] = useState(false); // a route was asked for this session

  const syncingRef = useRef(false);
  const firstSyncRef = useRef(true);
  const syncAll = useCallback(async () => {
    // A slow phone must not stack up refreshes; skip this tick if the last one is running
    if (syncingRef.current) return;
    syncingRef.current = true;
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
      ]);

      setConnection(healthRes?.connection || getActiveConnection());
      if (sessionRes?.user) setUser(sessionRes.user);
      // Opening or reloading the app while still signed in goes straight to the map,
      // not the login screen; only logout (or a demo reset) brings that back
      if (firstSyncRef.current) {
        firstSyncRef.current = false;
        if (sessionRes?.user?.authenticated && sessionRes.user.verified) {
          setActiveTab((tab) => (tab === 'auth' ? 'home' : tab));
        }
      }
      setCorridorData(corridorRes);
      if (vehiclesRes?.simPace) setSimPace(vehiclesRes.simPace);
      setVehicles(vehiclesRes?.vehicles || []);
      if (vehiclesRes?.controls) setControls(vehiclesRes.controls);
      setSignals(signalsRes?.signals || []);
      setV2vMessages(v2vRes?.messages || []);
      setHazardAlerts(v2vRes?.hazardAlerts || []);
      setEmergencies(v2vRes?.emergencies || []);
      setMedicalCars(v2vRes?.medicalCars || []);
      setVipCars(v2vRes?.vipCars || []);
      setCarsOnline(v2vRes?.carsOnline || 1);
      setSosData(sosRes);
      setFacilities(facRes?.facilities || []);
      setPaymentsData(payRes);
    } catch {
      // A missed refresh keeps everything as it was (still signed in); the next tick retries
      setConnection(getActiveConnection());
    } finally {
      syncingRef.current = false;
    }
  }, []);

  useEffect(() => {
    syncAll();
    const timer = setInterval(syncAll, 500);
    return () => clearInterval(timer);
  }, [syncAll]);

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

  async function handleUpdatePhoto(photo) {
    const res = await iboxApi.updatePhoto(photo);
    if (res?.user) setUser(res.user);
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

  async function handlePingV2V(message, level, hazard) {
    const res = await iboxApi.pingV2V(message, level, hazard);
    await syncAll();
    return res;
  }

  async function handleAvoidHazard(hazardId) {
    const res = await iboxApi.avoidHazard(hazardId);
    if (res?.ok !== false) setActiveTab('home'); // show the new route on the map
    await syncAll();
    return res;
  }

  async function handleDismissHazard(hazardId) {
    await iboxApi.dismissHazard(hazardId);
    await syncAll();
  }

  async function handlePlanRoute(payload) {
    const res = await iboxApi.planRoute(payload);
    await syncAll();
    return res;
  }

  async function handleTriggerSOS(reason, ambulancePriority) {
    const res = await iboxApi.triggerSOS(reason, ambulancePriority, await gpsFixIfOn());
    await syncAll();
    return res;
  }

  async function handleRespondSOS(emergencyId) {
    const res = await iboxApi.respondToSOS(emergencyId, await gpsFixIfOn());
    if (res?.ok !== false) {
      setActiveTab('home'); // show the way there on the map
      setMapRequest('navigate');
    }
    await syncAll();
    return res;
  }

  async function handleResolveSOS() {
    await iboxApi.resolveSOS();
    await syncAll();
  }

  // ---- Medical emergency: rush the patient to hospital in this car ----
  async function handleStartMedical() {
    const res = await iboxApi.startMedical(await gpsFixIfOn());
    await syncAll();
    return res;
  }

  async function handleRefreshHospitals() {
    const res = await iboxApi.refreshHospitals(await gpsFixIfOn());
    await syncAll();
    return res;
  }

  async function handleGoToHospital(hospitalId) {
    const res = await iboxApi.goToHospital(hospitalId, await gpsFixIfOn());
    if (res?.ok !== false) {
      setActiveTab('home'); // straight into navigation to the hospital
      setTripPlanned(true);
      setMapRequest('navigate');
    }
    await syncAll();
    return res;
  }

  async function handleEndMedical() {
    await iboxApi.endMedical();
    await syncAll();
  }

  // ---- VIP movement (SOS menu → More) ----
  async function handleStartVip() {
    const res = await iboxApi.startVip(await gpsFixIfOn());
    await syncAll();
    return res;
  }

  async function handleEndVip() {
    await iboxApi.endVip();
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

  // ---- Nearby chat ----
  const refreshChat = useCallback(async () => setChat(await iboxApi.getChat()), []);

  async function handleSendChat(payload) {
    const res = await iboxApi.sendChat({ ...payload, passenger, latLng: await gpsFixIfOn() });
    await refreshChat();
    return res;
  }

  async function handleReportChat(id) {
    const res = await iboxApi.reportChat(id);
    await refreshChat();
    return res;
  }

  async function handleDeleteChat(id) {
    const res = await iboxApi.deleteChat(id);
    await refreshChat();
    return res;
  }

  async function handleChatDirections(msg) {
    const label = msg.kind === 'seen' ? `Seen by ${msg.from}` : `${msg.from}'s spot`;
    const res = await iboxApi.routeTo(msg.latLng, label, await gpsFixIfOn());
    if (res?.ok !== false) {
      setChatOpen(false);
      setActiveTab('home');
      setTripPlanned(true);
      setMapRequest('preview');
    }
    await syncAll();
    return res;
  }

  async function handleLogout() {
    // Signing out ends any trip, so the next sign-in opens on the plain map
    await iboxApi.updateTelemetry({ endTrip: true }).catch(() => {});
    setTripPlanned(false);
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
  const medical = sosData?.medical?.active ? sosData.medical : null; // this car's own medical emergency
  const vip = sosData?.vip?.active ? sosData.vip : null; // this car's own VIP movement
  const alertsMuted = muted || controls?.speedAlertSound === false;
  const safetyLabel = { green: 'All good', amber: 'Check vehicle', red: 'Vehicle alert' }[overallSafety];

  const onHome = canAccessApp && effectiveTab === 'home';
  const navigating = onHome && homeStage === 'nav';
  const moving = (primaryVehicle?.speedKmh || 0) > 0;
  const chatVisible = effectiveTab === 'chat' || chatOpen;
  const chatMessages = chat?.messages || [];
  const chatUnread = chatMessages.filter((m) => !m.mine && !readChatIds.has(m.id)).length;

  // Chat refreshes every few seconds once signed in
  useEffect(() => {
    if (!canAccessApp) return undefined;
    refreshChat();
    const timer = setInterval(refreshChat, 2500);
    return () => clearInterval(timer);
  }, [canAccessApp, refreshChat]);

  // Everything on screen counts as read
  useEffect(() => {
    if (!chatVisible || !chatMessages.some((m) => !readChatIds.has(m.id))) return;
    setReadChatIds((ids) => new Set([...ids, ...chatMessages.map((m) => m.id)]));
  }, [chatVisible, chat]);

  // While driving, new nearby messages are read out (no reading the screen at speed)
  const heardChatRef = useRef(null);
  useEffect(() => {
    if (!chat || chat.offline) return;
    const heard = heardChatRef.current;
    heardChatRef.current = new Set(chatMessages.map((m) => m.id));
    if (!heard || !navigating || alertsMuted) return; // the first load is history, not news
    for (const m of chatMessages) {
      if (heard.has(m.id) || m.mine) continue;
      const who = String(m.from || 'A driver').replace(/\s*\(.*\)\s*$/, '');
      const away = m.distanceKm != null ? `, ${m.distanceKm < 1 ? 'nearby' : `${Math.round(m.distanceKm)} kilometres away`}` : '';
      const what =
        m.kind === 'seen'
          ? m.replyTo?.mine
            ? 'has seen what you are looking for'
            : 'has seen it'
          : m.kind === 'lookingfor'
            ? `is looking for: ${m.text || 'something in a photo'}`
            : `says: ${m.text || 'shared a photo'}`;
      speak(`Chat. ${who}${away}, ${what}.`);
    }
  }, [chat]);

  // Web: "Where to?" and the route's signals sit in the side panel beside the map. Phones and
  // tablets use the map's own search bar instead. Start hands over to the map's navigation.
  const shownRoute = corridorData?.activeRoute;
  const routeShown = Boolean(
    shownRoute && !shownRoute.ended && (tripPlanned || shownRoute.id !== 'CORRIDOR-01')
  );
  const tripPlanner = (
    <TripHome
      user={user}
      activeRoute={corridorData?.activeRoute}
      plan={corridorData?.preTravelPlan}
      vehicle={primaryVehicle}
      showRoute={routeShown}
      variant="side"
      gpsMode={gpsMode}
      onGpsMode={setGpsMode}
      onPlanRoute={async (payload) => {
        const res = await handlePlanRoute(payload);
        if (res?.ok !== false) setTripPlanned(true);
        return res;
      }}
      onStart={() => setMapRequest('navigate')}
    />
  );

  return (
    <div className={`app${onHome ? ' on-home' : ''}${navigating ? ' navigating' : ''}${canAccessApp ? ' signed-in' : ''}`}>
      {/* Top bar (on phones the map screen hides it, like Google Maps) */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-logo">
            <img src="/logo.png" alt="Exroute Vegatha" />
          </div>
          <div>
            <div className="brand-title">iBox</div>
            <div className="brand-sub">Smart driving companion</div>
          </div>
        </div>

        <div className="topbar-actions">
          <div className="topbar-status">
            {canAccessApp && (
              <span className={`pill ${sosActive || medical ? 'red' : overallSafety}`}>
                <span className="dot" />
                {sosActive ? 'SOS active' : medical ? 'Medical emergency' : vip ? 'VIP movement' : safetyLabel}
              </span>
            )}

            {canAccessApp && (
              <span className="pill pill-user">
                <Avatar name={user.name} photo={user.photo} size={22} />
                {user.name} • {user.licenceNo}
              </span>
            )}
          </div>

          <div className="topbar-buttons">
            {/* Only worth a word when something is wrong: live alerts need the server */}
            {connection === 'offline' && (
              <span className="pill amber" title="SOS alerts and road warnings from other drivers need internet">
                <WifiOff size={13} />
                No internet
              </span>
            )}

            {canAccessApp && (
              <button type="button" className="btn btn-sm" onClick={handleLogout} title="Logout">
                <LogOut size={14} />
                <span className="btn-label">Logout</span>
              </button>
            )}
            {canAccessApp && (
              <button
                type="button"
                className="topbar-avatar"
                onClick={() => setActiveTab('auth')}
                aria-label="Driver profile"
              >
                <Avatar name={user.name} photo={user.photo} size={32} />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Centered Pill Navigation (Unlocked after Login & Verification) */}
      {canAccessApp && (
        <div className="nav-bar-wrap">
          <nav className="nav-tabs" aria-label="App sections">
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
                  {t.longLabel}
                  {t.id === 'chat' && chatUnread > 0 && !isActive && <span className="tab-badge">{chatUnread}</span>}
                </button>
              );
            })}
          </nav>
        </div>
      )}

      {canAccessApp && (
        <div className="container hazard-alert-wrap">
          <MedicalAlertBanner medicalCars={medicalCars} vipCars={vipCars} muted={alertsMuted} />
          <EmergencyAlertBanner
            emergencies={emergencies}
            muted={muted}
            onRespond={handleRespondSOS}
          />
          <HazardAlertBanner
            alerts={hazardAlerts}
            onAvoid={handleAvoidHazard}
            onDismiss={handleDismissHazard}
          />
        </div>
      )}

      {/* Main Content (the map screen is full-bleed; other screens sit in a page column) */}
      <main className={onHome ? 'home-main' : 'container fade-in'} key={effectiveTab}>
        {effectiveTab === 'auth' && (
          <AuthOnboarding
            user={user}
            onLogin={handleLogin}
            onRegister={handleRegister}
            onVerify={handleVerify}
            onUpdatePhoto={handleUpdatePhoto}
            onEnterDemo={() => {
              if (canAccessApp) setActiveTab('home');
            }}
          />
        )}

        {onHome && (
          <HomeAndMapPanel
            planner={touchLayout ? null : tripPlanner}
            gpsMode={gpsMode}
            onGpsMode={setGpsMode}
            routeShown={routeShown}
            corridorData={corridorData}
            simPace={simPace}
            vehicles={controls?.demoTraffic ? vehicles : vehicles.filter((v) => v.isPrimary)}
            signals={signals}
            v2vMessages={v2vMessages}
            hazardAlerts={hazardAlerts}
            emergencies={emergencies}
            sosState={sosData?.sosState}
            onTriggerSOS={handleTriggerSOS}
            onResolveSOS={handleResolveSOS}
            medical={medical}
            medicalCars={medicalCars}
            vip={vip}
            vipCars={vipCars}
            onStartVip={handleStartVip}
            onEndVip={handleEndVip}
            onStartMedical={handleStartMedical}
            onGoToHospital={handleGoToHospital}
            onEndMedical={handleEndMedical}
            carsOnline={carsOnline}
            user={user}
            onOpenProfile={() => setActiveTab('auth')}
            adminControls={controls}
            onTelemetryChange={handleTelemetryChange}
            onPingV2V={handlePingV2V}
            onPlanRoute={handlePlanRoute}
            muted={muted}
            onToggleMute={() => setMuted((m) => !m)}
            onStageChange={(stage) => {
              setHomeStage(stage);
            }}
            mapRequest={mapRequest}
            onMapRequestDone={() => setMapRequest(null)}
            chatUnread={chatUnread}
            onOpenChat={() => setChatOpen(true)}
          />
        )}

        {effectiveTab === 'safety' && (
          <SafetyPanel
            vehicle={primaryVehicle}
            muted={alertsMuted}
            onRequestLock={handleRequestLock}
          />
        )}

        {effectiveTab === 'sos' && (
          <SosPanel
            sosData={sosData}
            muted={alertsMuted}
            onTriggerSOS={handleTriggerSOS}
            onResolveSOS={handleResolveSOS}
            medical={medical}
            onStartMedical={handleStartMedical}
            onGoToHospital={handleGoToHospital}
            onRefreshHospitals={handleRefreshHospitals}
            onEndMedical={handleEndMedical}
            vip={vip}
            onStartVip={handleStartVip}
            onEndVip={handleEndVip}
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

        {effectiveTab === 'chat' && (
          <ChatPanel
            chat={chat}
            moving={moving && !passenger}
            passenger={moving && passenger}
            onPassenger={setPassenger}
            onSend={handleSendChat}
            onReport={handleReportChat}
            onDelete={handleDeleteChat}
            onDirections={handleChatDirections}
          />
        )}

        {effectiveTab === 'help' && <HelpPanel onGoTo={setActiveTab} />}
      </main>

      {/* Bottom tab bar on phones */}
      {canAccessApp && (
        <nav className="tabbar" aria-label="App sections">
          {TABS.filter((t) => !t.desktopOnly).map((t) => {
            const Icon = t.icon;
            const isActive = effectiveTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                className={`tabbar-btn ${isActive ? 'active' : ''} ${t.isSos ? 'sos' : ''}`}
                onClick={() => setActiveTab(t.id)}
                aria-current={isActive ? 'page' : undefined}
              >
                <span className="tabbar-icon">
                  <Icon size={21} />
                  {t.id === 'chat' && chatUnread > 0 && !isActive && (
                    <span className="tab-badge tabbar-badge">{chatUnread > 9 ? '9+' : chatUnread}</span>
                  )}
                </span>
                {t.label}
              </button>
            );
          })}
        </nav>
      )}

      {canAccessApp && chatOpen && (
        <div className="chat-overlay" role="dialog" aria-label="Nearby chat">
          <ChatPanel
            chat={chat}
            moving={moving && !passenger}
            passenger={moving && passenger}
            onPassenger={setPassenger}
            onSend={handleSendChat}
            onReport={handleReportChat}
            onDelete={handleDeleteChat}
            onDirections={handleChatDirections}
            onContinue={() => setChatOpen(false)}
          />
        </div>
      )}
    </div>
  );
}
