import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpDown,
  BedDouble,
  Bike,
  Car,
  Clock,
  CornerUpRight,
  Fuel,
  Hospital,
  ListOrdered,
  LocateFixed,
  MapPin,
  Mic,
  Navigation,
  Pause,
  Play,
  PlugZap,
  Search,
  Radio,
  Send,
  Share2,
  Siren,
  SquareParking,
  Utensils,
  X,
} from 'lucide-react';
import { modeCruiseKmh, modeTripSec, TRAVEL_MODES } from '@shared/simulation.js';
import { projectOntoRoad } from '@shared/roadRoute.js';
import Avatar from './Avatar.jsx';
import CorridorMap from './CorridorMap.jsx';
import ManeuverIcon from './ManeuverIcon.jsx';
import NavigationOverlay from './NavigationOverlay.jsx';
import PlaceInput from './PlaceInput.jsx';
import {
  canListen,
  formatDuration,
  formatNavDistance,
  listenOnce,
  parseVoiceRequest,
  remainingTrip,
  speak,
  stepIconKind,
  stepSentence,
  stopSpeaking,
  unlockSpeech,
} from '../utils/navigation.js';
import { getPositionOnce, MY_LOCATION, useRealGps } from '../utils/gps.js';

const OFF_ROUTE_M = 60; // further than this from the road (beyond GPS accuracy) = left the route
const REROUTE_GAP_MS = 30000;

const TRAFFIC_LABEL = {
  clear: { text: 'Clear', cls: 'green' },
  moderate: { text: 'Moderate', cls: 'amber' },
  heavy: { text: 'Heavy', cls: 'red' },
};

const PRESETS = [
  ['Trivandrum', 'Bengaluru'],
  ['Trivandrum', 'Chennai'],
  ['Trivandrum', 'Palakkad'],
];

// Category chips under the search bar, like Google Maps: all these places always show on
// the street map once zoomed in; a chip shows only its kind (ids match LiveMap's PLACE_KINDS).
const CATEGORIES = [
  { id: 'fuel', label: 'Petrol', Icon: Fuel },
  { id: 'ev', label: 'EV charging', Icon: PlugZap },
  { id: 'parking', label: 'Parking', Icon: SquareParking },
  { id: 'hospital', label: 'Hospitals', Icon: Hospital },
  { id: 'police', label: 'Police', Icon: Siren },
  { id: 'food', label: 'Restaurants', Icon: Utensils },
  { id: 'hotel', label: 'Hotels', Icon: BedDouble },
];

// The ways to travel a route: pick one and the drive (speed, safety checks, signal
// timing, ETA) follows it. Speeds and traffic rules live in TRAVEL_MODES (shared).
const MODE_TABS = [
  { id: 'car', Icon: Car, label: 'Car', verb: 'Drive' },
  { id: 'bike', Icon: Bike, label: 'Bike', verb: 'Ride' },
];

const TRAFFIC_NOTE = {
  clear: { cls: 'green', text: 'Fastest route, the usual traffic' },
  moderate: { cls: 'amber', text: 'Fastest route now, some slow traffic' },
  heavy: { cls: 'red', text: 'Fastest route now due to traffic conditions' },
};

const NO_HOSPITALS = []; // one empty list, so the map doesn't redraw pins for nothing
// A medical emergency shows only hospitals on the map: no hotels, restaurants or petrol
const HOSPITALS_ONLY = ['hospital'];

// Bottom sheet resting heights on phones, as fractions of the screen below the search bar
const SHEET_SNAPS = ['peek', 'half', 'full'];
const PEEK_PX = 176;

function waypointsEndM(route) {
  const wps = route?.waypoints || [];
  return wps[wps.length - 1]?.distanceM || 0;
}

function formatDistanceDisplay(meters) {
  if (!meters && meters !== 0) return '0 m';
  const m = Math.max(0, Math.round(meters));
  if (m >= 10000) return `${Math.round(m / 1000)} km`;
  if (m >= 1050) return `${(m / 1000).toFixed(1)} km`;
  if (m >= 980) return '1 km';
  const step10 = Math.max(0, Math.round(m / 10) * 10);
  return `${step10} m`;
}

/**
 * Bottom sheet with a drag handle (phones). Drag it, or tap the handle to step
 * peek → half → full. On wide screens CSS turns it into a fixed side panel.
 */
function BottomSheet({ snap, onSnap, children, className = '' }) {
  const sheetRef = useRef(null);
  const dragRef = useRef(null);
  const [dragHeight, setDragHeight] = useState(null);

  function heightFor(name) {
    const parent = sheetRef.current?.parentElement?.clientHeight || window.innerHeight;
    if (name === 'peek') return PEEK_PX;
    if (name === 'half') return parent * 0.5;
    return parent - 84; // full: keep the search bar visible above it
  }

  function onPointerDown(e) {
    dragRef.current = { startY: e.clientY, startH: sheetRef.current.offsetHeight, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e) {
    const drag = dragRef.current;
    if (!drag) return;
    const dy = drag.startY - e.clientY;
    if (Math.abs(dy) > 6) drag.moved = true;
    if (drag.moved) setDragHeight(Math.max(PEEK_PX - 40, Math.min(heightFor('full'), drag.startH + dy)));
  }

  function onPointerUp() {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    if (!drag.moved) {
      onSnap(SHEET_SNAPS[(SHEET_SNAPS.indexOf(snap) + 1) % SHEET_SNAPS.length]);
      return;
    }
    const h = sheetRef.current.offsetHeight;
    const nearest = SHEET_SNAPS.reduce((best, name) =>
      Math.abs(heightFor(name) - h) < Math.abs(heightFor(best) - h) ? name : best
    );
    setDragHeight(null);
    onSnap(nearest);
  }

  return (
    <section
      ref={sheetRef}
      className={`sheet sheet-${snap}${dragHeight !== null ? ' dragging' : ''} ${className}`}
      style={dragHeight !== null ? { height: dragHeight } : undefined}
    >
      <div
        className="sheet-handle"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        role="button"
        aria-label="Resize panel"
      >
        <span />
      </div>
      <div className="sheet-body">{children}</div>
    </section>
  );
}

export default function HomeAndMapPanel({
  corridorData,
  simPace = '1x',
  vehicles,
  signals,
  v2vMessages,
  hazardAlerts = [],
  emergencies = [],
  sosState = null, // this driver's own SOS
  onTriggerSOS,
  onResolveSOS,
  medical = null, // this car's medical emergency, when on
  medicalCars = [], // other cars within 30 km rushing a patient to hospital
  vip = null, // this car's VIP movement, when on
  vipCars = [], // VIP movements within 30 km
  onStartVip,
  onEndVip,
  onStartMedical,
  onGoToHospital,
  onEndMedical,
  carsOnline = 1,
  adminControls,
  user,
  onOpenProfile,
  onTelemetryChange,
  onPingV2V,
  onPlanRoute,
  muted = false,
  onToggleMute,
  onStageChange,
  // From outside the map: 'preview' shows a route planned elsewhere (chat directions),
  // 'navigate' drives the planned route (Start on the phone home screen, Go help)
  mapRequest = null,
  onMapRequestDone,
  // Web: the trip planner (TripHome) fills the side panel whenever not navigating,
  // and the map shows a route only once one is planned
  planner = null,
  routeShown = true,
  gpsMode = false, // the phone's GPS moves the car (else the demo drive does)
  onGpsMode,
  chatUnread = 0,
  onOpenChat,
}) {
  const [fromInput, setFromInput] = useState(''); // empty = start from the car (or the phone)
  const [toInput, setToInput] = useState('');
  const pickFieldRef = useRef('from'); // which box a tap on the map fills
  const [cruiseKmh, setCruiseKmh] = useState(55);
  const [planning, setPlanning] = useState(false);
  const [plannerOpen, setPlannerOpen] = useState(false);
  const [sheetSnap, setSheetSnap] = useState('half');
  const [navigateToken, setNavigateToken] = useState(0); // bumps to put the map into navigation
  const [sideTab, setSideTab] = useState('signals'); // 'signals' | 'traffic' | 'v2v'
  const [v2vOpen, setV2vOpen] = useState(false); // phones: the V2V sheet over the map
  const [placeFilter, setPlaceFilter] = useState([]); // category chips picked (several at once): only those places
  // Google Maps' three screens: browse the map, look at a route, drive it
  const [stage, setStage] = useState('explore'); // 'explore' | 'preview' | 'nav'
  const [travelMode, setTravelMode] = useState(() =>
    vehicles?.find((v) => v.isPrimary)?.vehicleType === 'bike' ? 'bike' : 'car'
  );
  const [roadGeom, setRoadGeom] = useState(null); // road shape + turn list, from the map
  const [following, setFollowing] = useState(false);
  const [recentreToken, setRecentreToken] = useState(0);
  const [overviewToken, setOverviewToken] = useState(0);
  const [focusSignal, setFocusSignal] = useState(null); // { id, token }: show that signal on the map
  const [listening, setListening] = useState(null); // null | { text, error }
  const [planError, setPlanError] = useState(null);
  const [showSteps, setShowSteps] = useState(false);
  const [headingUp, setHeadingUp] = useState(true); // navigation: map turns with the car
  const [mapBearing, setMapBearing] = useState(0);
  // Where the car is: the simulation drives it, or the phone's real GPS moves it
  const { fix: gpsFix, error: gpsError } = useRealGps(gpsMode);
  const gpsRef = useRef({ offCount: 0, lastSentMs: 0, lastRerouteMs: 0, rerouting: false });
  const stopListeningRef = useRef(null);
  const hospitalTripRef = useRef(null); // name of the hospital a medical emergency drives to
  const stageInitRef = useRef(false);

  const [v2vDraft, setV2vDraft] = useState('Highway blocked due to accident, take alternate route');
  const [v2vPlace, setV2vPlace] = useState(''); // where the hazard is; empty = plain broadcast
  const [v2vAtMe, setV2vAtMe] = useState(false);
  const [v2vSending, setV2vSending] = useState(false);
  const [v2vResult, setV2vResult] = useState(null);

  const primary = vehicles.find((v) => v.isPrimary) || vehicles[0];
  const advice = primary?.signalAdvice;
  const activeRoute = corridorData?.activeRoute;
  const preTravelPlan = corridorData?.preTravelPlan;

  // Short labels for the running route, matching how the inputs and presets name it
  const routeFrom = activeRoute?.id === 'CORRIDOR-01' ? 'LOC-1' : activeRoute?.from;
  const routeTo = activeRoute?.id === 'CORRIDOR-01' ? 'LOC-2' : activeRoute?.to;

  // Suggestions picked in the planner, label → [lat, lng], so the route goes to that exact spot
  const pickedPlaces = useRef(new Map());
  const rememberPick = (p) => p && pickedPlaces.current.set(p.label, p.latLng);
  const pickedLatLng = (label) => pickedPlaces.current.get(String(label || '').trim());

  // Keep the From/To boxes in step with the route actually running
  useEffect(() => {
    if (!routeFrom || !routeTo || activeRoute?.ended || activeRoute?.id === 'CORRIDOR-01') return;
    setFromInput(routeFrom);
    setToInput(routeTo);
  }, [activeRoute?.id, routeFrom, routeTo]);

  // ...and the Car / Bike choice with the way it was planned
  useEffect(() => {
    if (TRAVEL_MODES[activeRoute?.travelMode]) setTravelMode(activeRoute.travelMode);
  }, [activeRoute?.id, activeRoute?.travelMode]);

  const isActivePreset = (from, to) => routeFrom === from && routeTo === to;

  useEffect(() => {
    onStageChange?.(stage);
  }, [stage]);

  // Opening the app: the plain map, or straight back into navigation mid-drive.
  // A route only looked at earlier doesn't come back; search to plan one.
  useEffect(() => {
    if (stageInitRef.current || !primary) return;
    stageInitRef.current = true;
    if (activeRoute?.ended) return; // cancelled or finished: just the map
    if (primary.liveLocation && primary.progress > 0 && primary.progress < 1) {
      setStage('nav');
      setNavigateToken((t) => t + 1); // zoom onto the car and follow it
    }
  }, [primary]);

  useEffect(() => () => stopListeningRef.current?.(), []);

  function setRealGps(on) {
    onGpsMode?.(on);
  }

  // Tell the engine who moves the car (also on first load, from the saved choice)
  useEffect(() => {
    onTelemetryChange({ gpsMode });
  }, [gpsMode]);

  // Each GPS fix: put the car where the phone is along the route, at the phone's speed.
  // Leaving the route while navigating plans a new one from here, like Google's "Rerouting".
  const geomLenM = roadGeom?.lengthM || 0;
  const snapped = gpsMode && gpsFix && roadGeom ? projectOntoRoad(roadGeom, gpsFix.latLng) : null;
  const onRoute = Boolean(snapped && snapped.offM <= Math.max(OFF_ROUTE_M, gpsFix.accuracyM));
  useEffect(() => {
    if (!gpsMode || !gpsFix) return;
    const g = gpsRef.current;
    const now = Date.now();
    if (onRoute && snapped.alongM >= geomLenM - 30) {
      // Reached the destination: park there for good (the arrival card takes over)
      if (primary?.progress < 1) onTelemetryChange({ progress: 1, speedKmh: 0, liveLocation: false });
      return;
    }
    if (onRoute && now - g.lastSentMs > 900) {
      g.lastSentMs = now;
      g.offCount = 0;
      onTelemetryChange({ progress: Number((snapped.alongM / geomLenM).toFixed(6)), speedKmh: gpsFix.speedKmh });
      return;
    }
    if (onRoute || !snapped) return;
    // Off the road: the speedometer still shows the phone's speed
    if (now - g.lastSentMs > 900) {
      g.lastSentMs = now;
      onTelemetryChange({ speedKmh: gpsFix.speedKmh });
    }
    g.offCount += 1;
    const canReroute =
      stage === 'nav' && routeTo && !isDemoCorridor && !g.rerouting && now - g.lastRerouteMs > REROUTE_GAP_MS;
    if (g.offCount >= 3 && canReroute) {
      g.rerouting = true;
      g.lastRerouteMs = now;
      if (!muted) speak('Rerouting.', { interrupt: true });
      // Back to the same end point, not a fresh guess at the destination's name
      const toLatLng = activeRoute?.waypoints?.at(-1)?.latLng;
      onPlanRoute({ from: MY_LOCATION, fromLatLng: gpsFix.latLng, to: routeTo, toLatLng, cruiseSpeedKmh: cruiseKmh, startDrive: true, travelMode })
        .catch(() => {})
        .finally(() => {
          g.rerouting = false;
          g.offCount = 0;
        });
    }
  }, [gpsFix]);

  // No start typed: from the phone (real GPS) or from where the car is, like Google's "Your location"
  function startOrDefault(from) {
    if (String(from || '').trim()) return from;
    if (gpsMode) return MY_LOCATION;
    const carLatLng = primary?.position?.latLng;
    if (!carLatLng) return 'Coimbatore';
    rememberPick({ label: 'Your car', latLng: carLatLng });
    return 'Your car';
  }

  // Search bar / Directions button: empty boxes, ready for a new trip
  function openPlanner() {
    if (stage === 'explore') {
      setFromInput('');
      setToInput('');
    }
    pickFieldRef.current = 'from';
    setPlannerOpen(true);
  }

  // A tap on the map while choosing a route fills the start (or the box being typed in)
  function handleMapClick([lat, lng]) {
    if (!plannerOpen) return;
    const label = `Map point (${lat.toFixed(5)}, ${lng.toFixed(5)})`;
    rememberPick({ label, latLng: [lat, lng] });
    if (pickFieldRef.current === 'to') {
      setToInput(label);
      previewRoute(fromInput, label);
      return;
    }
    setFromInput(label);
    pickFieldRef.current = 'to';
  }

  // "My location" as a start needs real coordinates, and means driving on real GPS;
  // a picked suggestion already has them
  async function startPointFor(from) {
    if (from !== MY_LOCATION) return pickedLatLng(from);
    if (!gpsMode) setRealGps(true);
    return gpsFix?.latLng || getPositionOnce();
  }

  // Turn-by-turn voice needs the car at its real speed; fast-forwards stay a demo-controls choice
  function switchToRealSpeed() {
    if (simPace === 'auto') onTelemetryChange({ simPace: '1x' });
  }

  // The demo's main flow: plan the route, set off, and hand the map over to navigation
  async function startDrive(from = fromInput, to = toInput) {
    unlockSpeech(); // inside the tap, so the voice may speak later
    switchToRealSpeed();
    from = startOrDefault(from);
    setFromInput(from);
    setToInput(to);
    setPlanning(true);
    setPlanError(null);
    try {
      let fromLatLng;
      try {
        fromLatLng = await startPointFor(from);
      } catch (err) {
        setPlanError(err.message);
        return;
      }
      const res = await onPlanRoute({
        from,
        to,
        fromLatLng,
        toLatLng: pickedLatLng(to),
        cruiseSpeedKmh: cruiseKmh,
        startDrive: true,
        travelMode,
      });
      if (res?.ok === false) {
        setPlanError(res.message || 'Could not plan that route.');
        return;
      }
      setPlannerOpen(false);
      setV2vOpen(false);
      setSheetSnap('peek'); // like Google Maps navigation: the map takes the screen
      setStage('nav');
      setNavigateToken((t) => t + 1);
    } finally {
      setPlanning(false);
    }
  }

  async function previewRoute(from = fromInput, to = toInput, mode = travelMode) {
    from = startOrDefault(from);
    setFromInput(from);
    setToInput(to);
    setPlanning(true);
    setPlanError(null);
    try {
      let fromLatLng;
      try {
        fromLatLng = await startPointFor(from);
      } catch (err) {
        setPlanError(err.message);
        return;
      }
      const res = await onPlanRoute({
        from,
        to,
        fromLatLng,
        toLatLng: pickedLatLng(to),
        cruiseSpeedKmh: cruiseKmh,
        startDrive: false,
        travelMode: mode,
      });
      if (res?.ok === false) {
        setPlanError(res.message || 'Could not plan that route.');
        return;
      }
      setPlannerOpen(false);
      setV2vOpen(false);
      setStage('preview');
      setSheetSnap('half');
      setOverviewToken((t) => t + 1); // frame the whole route above the sheet
    } finally {
      setPlanning(false);
    }
  }

  useEffect(() => {
    if (!mapRequest) return;
    onMapRequestDone?.();
    setPlannerOpen(false);
    if (mapRequest === 'preview') {
      stopSpeaking();
      setStage('preview');
      setSheetSnap('half');
      setOverviewToken((t) => t + 1);
      return;
    }
    // The route is planned already, so just set off
    switchToRealSpeed();
    const mode = activeRoute?.travelMode || 'car';
    onTelemetryChange({
      liveLocation: true,
      speedKmh: primary?.speedKmh > 0 ? primary.speedKmh : modeCruiseKmh(mode, activeRoute?.cruiseSpeedKmh || cruiseKmh),
    });
    setStage('nav');
    setSheetSnap('peek');
    setNavigateToken((t) => t + 1);
  }, [mapRequest]);

  // Car or Bike on the Directions screen: re-plans the route for it, so the signals'
  // arrival colours and the times shown are the ones for that way of travelling
  function chooseMode(mode) {
    setTravelMode(mode);
    const midway = primary && primary.progress > 0 && primary.progress < 1;
    if (!midway && activeRoute && activeRoute.travelMode !== mode && routeFrom && routeTo) {
      previewRoute(routeFrom, routeTo, mode);
    }
  }

  // Start on the Directions screen: pick up mid-route, or set off from the start
  function beginNavigation() {
    // Mid-route in the other mode: start that trip afresh rather than resume this one
    if (midRoute) {
      unlockSpeech();
      switchToRealSpeed();
      onTelemetryChange({
        liveLocation: true,
        speedKmh: primary.speedKmh > 0 ? primary.speedKmh : modeCruiseKmh(travelMode, cruiseKmh),
      });
      setStage('nav');
      setSheetSnap('peek');
      setNavigateToken((t) => t + 1);
      return;
    }
    startDrive(routeFrom || fromInput, routeTo || toInput);
  }

  // ✕ while navigating, or arriving: the trip is over, like Google Maps. Back to the plain
  // map with the car where it is, and no Resume (the server remembers it ended).
  function endNavigation() {
    hospitalTripRef.current = null;
    stopSpeaking();
    onTelemetryChange({ endTrip: true, liveLocation: false, speedKmh: 0 });
    setStage('explore');
    setSheetSnap('peek');
    setShowSteps(false);
    setV2vOpen(false);
    setRecentreToken((t) => t + 1);
  }

  function closePreview() {
    setStage('explore');
    setSheetSnap('peek');
  }

  // Where "near me" is, for the category chips
  function currentArea() {
    if (!activeRoute || activeRoute.id === 'CORRIDOR-01') return 'Thampanoor, Thiruvananthapuram';
    return (primary?.progress || 0) > 0.5 ? activeRoute.to : activeRoute.from;
  }

  // Each chip switches its kind on or off; the others stay as they are
  function searchCategory(cat) {
    setPlaceFilter((f) => (f.includes(cat.id) ? f.filter((id) => id !== cat.id) : [...f, cat.id]));
  }

  // "Directions" on a place's map popup: from the phone (real GPS) or from the car
  function directionsToPlace(place) {
    rememberPick({ label: place.name, latLng: place.latLng });
    const carLatLng = primary?.position?.latLng;
    let from = fromInput;
    if (gpsMode) from = MY_LOCATION;
    else if (carLatLng) {
      from = 'Your car';
      rememberPick({ label: from, latLng: carLatLng });
    }
    previewRoute(from, place.name);
  }

  // Mic: "navigate to Palakkad" starts driving; just a place name shows the route
  function startVoiceSearch() {
    unlockSpeech();
    stopListeningRef.current?.();
    setListening({ text: '', error: null });
    stopListeningRef.current = listenOnce({
      onPartial: (text) => setListening({ text, error: null }),
      onText: (text) => {
        const { place, go } = parseVoiceRequest(text);
        if (!place) return;
        setListening(null);
        const from = gpsMode ? MY_LOCATION : activeRoute && activeRoute.id !== 'CORRIDOR-01' ? currentArea() : fromInput;
        if (go) startDrive(from, place);
        else previewRoute(from, place);
      },
      onError: (error) => setListening((l) => ({ text: l?.text || '', error })),
      onEnd: () => {
        stopListeningRef.current = null;
        setListening((l) => (l?.error ? l : null));
      },
    });
  }

  function cancelVoiceSearch() {
    stopListeningRef.current?.();
    stopListeningRef.current = null;
    setListening(null);
  }

  async function shareRoute() {
    const text = `My drive: ${routeFrom} → ${routeTo}${preTravelPlan ? ` (${preTravelPlan.totalDistanceLabel})` : ''} — via Exroute Vegatha`;
    try {
      if (navigator.share) await navigator.share({ title: 'Vegatha route', text });
      else await navigator.clipboard?.writeText(text);
    } catch {
      // share sheet dismissed
    }
  }

  // Like Google Maps: entering a destination shows the route first; Start is on the Drive sheet
  function handlePlanSubmit(e) {
    e.preventDefault();
    previewRoute();
  }

  function reportHazardHere(message) {
    return onPingV2V(message, 'red', { atMyPosition: true, place: '' });
  }

  async function handleSelectLoc(locCode) {
    await onTelemetryChange({ activeLoc: locCode, snapToLoc: true });
  }

  const v2vMuted = adminControls?.v2vBroadcast === false;

  async function handleSendV2V(e) {
    e.preventDefault();
    if (!v2vDraft.trim()) return;
    const place = v2vPlace.trim();
    const hazard = v2vAtMe ? { atMyPosition: true, place } : place ? { place } : null;
    setV2vSending(true);
    setV2vResult(null);
    try {
      const res = await onPingV2V(v2vDraft.trim(), hazard ? 'red' : 'amber', hazard);
      if (res?.ok === false) {
        setV2vResult({ level: 'red', text: res.message || 'Not sent.' }); // keep the draft
        return;
      }
      const n = res?.delivered ?? 0;
      setV2vResult({
        level: n > 0 ? 'green' : 'amber',
        text: hazard
          ? n > 0
            ? `Alert reached ${n} vehicle${n === 1 ? '' : 's'} heading that way.`
            : 'Alert is live for 1 hour — no connected vehicle is heading through there yet.'
          : `Message reached ${n} vehicle${n === 1 ? '' : 's'}.`,
      });
      setV2vDraft('');
      setV2vPlace('');
      setV2vAtMe(false);
    } finally {
      setV2vSending(false);
    }
  }

  const isDriving = Boolean(
    primary?.liveLocation && (primary?.speedKmh > 0 || primary?.waitingAtSignal)
  );

  // Order signals dynamically from the vehicle's current position: Next -> Next -> Next
  const currentDistM = primary?.position?.distanceM ?? 0;
  const travelDir = (primary?.direction ?? 1) >= 0 ? 1 : -1;
  const baseSignals =
    preTravelPlan?.preTravelSignals ||
    signals.map((s) => ({
      junctionId: s.junctionId,
      name: s.name,
      distanceM: s.distanceM,
      distanceLabel: formatDistanceDisplay(s.distanceM),
      currentColor: s.color,
      currentRemainingSec: s.remainingSec,
      etaLabel: '--',
      arrivalColor: s.color,
      preTravelAdvice: '',
    }));

  const orderedSignals = baseSignals.map((ps) => {
    const liveSig = signals.find((s) => s.junctionId === ps.junctionId);
    const curColor = liveSig?.color || ps.currentColor;
    const curRem = liveSig?.remainingSec ?? ps.currentRemainingSec;
    const rawAheadM = travelDir === 1 ? ps.distanceM - currentDistM : currentDistM - ps.distanceM;
    return {
      ...ps,
      curColor,
      curRem,
      aheadM: Math.round(rawAheadM),
      isAhead: rawAheadM > 0,
    };
  });

  // Green wave: a signal ahead shows what you'll meet at the advised speed — green, or a grey
  // short wait where no speed makes it. Never red or amber; the lights keep their real timing.
  const greenWaveOn = adminControls?.greenWave !== false;
  // Each signal ahead: how far, and the speed to hold on the way to it for a green
  const liveAdvice = primary?.signalAdvice;
  const waveAhead = new Map((liveAdvice?.greenWaveAhead || []).map((w) => [w.junctionId, w]));
  function greenWaveView(s, isNext) {
    const w = waveAhead.get(s.junctionId);
    let onGreen = true;
    let kmh = null;
    let waitSec = 0;
    if (w) {
      ({ onGreen, kmh, waitSec } = w);
    } else if (s.arrivalColor) {
      // The trip plan's green wave (from the start of the route)
      onGreen = s.arrivalColor === 'green';
      kmh = s.recommendedSpeedKmh;
      waitSec = s.waitSec;
    } else if (isNext) {
      onGreen = s.curColor === 'green';
    }
    const waveText = !onGreen ? `Wait ${waitSec}s` : kmh ? `${kmh} km/h` : 'Green';
    return { ...s, realColor: s.curColor, curColor: onGreen ? 'green' : 'wait', waveText, waveKmh: onGreen ? kmh : null };
  }

  const upcomingSignals = orderedSignals
    .filter((s) => s.isAhead)
    .sort((a, b) => a.aheadM - b.aheadM)
    .map((s, i) => (greenWaveOn ? greenWaveView(s, i === 0) : s));
  const passedSignals = orderedSignals.filter((s) => !s.isAhead);
  // The map's signal lamps follow the same rule, and the next few are labelled with their
  // distance and speed ("1.2 km · 42 km/h"); ones already passed are greyed out
  const MAP_LABELLED = 6;
  const waveById = new Map(upcomingSignals.map((s, i) => [s.junctionId, { s, i }]));
  const mapSignals = !greenWaveOn
    ? signals
    : signals.map((sig) => {
        const hit = waveById.get(sig.junctionId);
        if (!hit) return { ...sig, color: 'passed', label: '' };
        const { s, i } = hit;
        const label = i < MAP_LABELLED ? `${formatDistanceDisplay(s.aheadM)} · ${s.waveText}` : '';
        return { ...sig, color: s.curColor, label };
      });
  const nextSignal = upcomingSignals[0] || null;
  const followingSignals = upcomingSignals.slice(1);
  // Your own SOS is pinned on your map too, alongside other drivers' ones
  // and cars rushing a patient to hospital: a hospital symbol that moves with them
  const mapEmergencies = [
    ...(sosState?.active && sosState.latLng
      ? [{ id: 'my-sos', mine: true, from: 'You', reason: sosState.message, latLng: sosState.latLng }]
      : []),
    ...emergencies,
    ...medicalCars.map((m) => ({ ...m, kind: 'medical' })),
    ...vipCars.map((m) => ({ ...m, kind: 'vip' })),
  ];
  const openHazards = hazardAlerts.filter((h) => h.status === 'new').length;
  const isDemoCorridor = !activeRoute || activeRoute.id === 'CORRIDOR-01';
  const traffic = TRAFFIC_LABEL[primary?.position?.traffic || 'clear'] || TRAFFIC_LABEL.clear;

  // ---- Directions / navigation figures ----
  const routeLenM = activeRoute?.totalLengthM || waypointsEndM(activeRoute) || 1;
  const steps = roadGeom?.steps?.length ? roadGeom.steps : null;
  const fullTrip = remainingTrip(preTravelPlan, 0, routeLenM);
  // The planned mode's time comes from its plan; the other is worked out the same way
  const plannedMode = activeRoute?.travelMode || 'car';
  const modeTimes = MODE_TABS.map((m) => ({
    ...m,
    sec: m.id === plannedMode ? fullTrip.sec : modeTripSec(activeRoute, m.id, cruiseKmh),
  }));
  const chosenMode = modeTimes.find((m) => m.id === travelMode) || modeTimes[0];
  const trafficNote = TRAFFIC_NOTE[fullTrip.traffic] || TRAFFIC_NOTE.clear;
  const isNav = stage === 'nav';
  // The hospital a medical emergency is driving to; remembered after arrival ends the
  // emergency, so the arrival card can say the patient is at the hospital
  if (medical?.hospital?.name) hospitalTripRef.current = medical.hospital.name;
  const atHospitalTrip = isNav && Boolean(hospitalTripRef.current) && hospitalTripRef.current === routeTo;
  const usePlanner = Boolean(planner) && !isNav;
  const isPhone = typeof window !== 'undefined' && window.innerWidth < 900;
  // How much of the map the bottom sheet hides, so framing keeps the route in view
  const sheetCoverPx = isNav
    ? 110
    : !isPhone || !(usePlanner || stage === 'preview')
      ? 20
      : sheetSnap === 'peek'
        ? PEEK_PX + 20
        : Math.round(window.innerHeight * 0.5);
  const isPreview = stage === 'preview' && Boolean(activeRoute) && !activeRoute.ended;
  // Phones browsing the map (no route open) show no route line or signals
  const showRouteOnMap = isNav || (routeShown && (usePlanner || stage !== 'explore'));
  // Phones browsing the map: just the map and search. The route sheet (Car / Bike, Start)
  // comes once a place is searched, and the signals once the drive starts.
  // V2V over the plain map (phones) or over navigation, so the drive carries on underneath
  const showV2vSheet = v2vOpen && ((stage === 'explore' && !usePlanner) || isNav);
  const showSheet = usePlanner || isPreview || isNav || showV2vSheet;
  // Mid-route in the other mode, Start sets off afresh in the chosen one
  const midRoute = primary && primary.progress > 0 && primary.progress < 1 && plannedMode === travelMode;

  // Warn other drivers: a tab in the route sheet, and its own sheet from the map's V2V button
  const v2vContent = (
    <div className="fade-in list-stack">
      <div className="row-between">
        <span className="muted" style={{ fontWeight: 600 }}>Warn other drivers</span>
        <div className="row-wrap">
          <span className="pill" title="Drivers using the app right now">
            {carsOnline} car{carsOnline === 1 ? '' : 's'} online
          </span>
          <span className={`pill ${adminControls?.v2vBroadcast ? 'green' : 'amber'}`}>
            {adminControls?.v2vBroadcast ? 'On' : 'Off'}
          </span>
        </div>
      </div>

      <form onSubmit={handleSendV2V} className="list-stack" style={{ gap: 8 }}>
        <input
          className="input"
          value={v2vDraft}
          onChange={(e) => setV2vDraft(e.target.value)}
          placeholder={v2vMuted ? 'Driver messages are turned off right now' : 'Message to other drivers…'}
          disabled={v2vMuted || v2vSending}
        />
        <div className="row-wrap">
          <MapPin size={15} color="var(--brand-red)" />
          <input
            className="input"
            style={{ flex: 1, minWidth: 140 }}
            value={v2vPlace}
            onChange={(e) => setV2vPlace(e.target.value)}
            placeholder={v2vAtMe ? 'Label (optional), e.g. Walayar' : 'Where? e.g. Walayar (empty = everyone)'}
            disabled={v2vMuted || v2vSending}
          />
        </div>
        <div className="row-between">
          <label className="row-wrap muted" style={{ gap: 6, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={v2vAtMe}
              onChange={(e) => setV2vAtMe(e.target.checked)}
              disabled={v2vMuted || v2vSending}
            />
            At my position
          </label>
          <button type="submit" className="btn btn-primary btn-sm" disabled={v2vMuted || v2vSending}>
            <Send size={13} />
            {v2vSending ? 'Sending…' : v2vPlace.trim() || v2vAtMe ? 'Send hazard' : 'Send'}
          </button>
        </div>
        {v2vResult && (
          <div className={`banner ${v2vResult.level}`} style={{ marginBottom: 0, padding: '8px 11px' }}>
            <span style={{ fontSize: 13 }}>{v2vResult.text}</span>
          </div>
        )}
      </form>

      {v2vMessages.slice(0, 6).map((m) => (
        <div key={m.id} className={`banner ${m.level || 'amber'}`} style={{ marginBottom: 0, padding: '8px 11px' }}>
          <div style={{ fontSize: 13, minWidth: 0 }}>
            <strong>{m.from}</strong>: {m.message}
          </div>
          <span className="muted" style={{ fontSize: 12, flexShrink: 0 }}>{m.timestamp}</span>
        </div>
      ))}

      <div className="muted" style={{ fontWeight: 600, marginTop: 4 }}>Nearby vehicles</div>
      {vehicles.map((v) => (
        <div key={v.id} className="signal-card">
          <div style={{ minWidth: 0 }}>
            <div className="list-title">
              {v.id} • {v.callsign}
            </div>
            <div className="muted">
              {v.position?.roadName} • {v.v2vStatus}
            </div>
          </div>
          <span className={`pill ${v.safety?.overallLevel || 'green'}`}>{v.speedKmh} km/h</span>
        </div>
      ))}
    </div>
  );

  const previewContent = (
    <>
      <div className="drive-head">
        <div className="drive-title">{chosenMode.verb}</div>
        <div className="row-wrap" style={{ gap: 8 }}>
          <button type="button" className="round-btn" onClick={shareRoute} aria-label="Share route">
            <Share2 size={18} />
          </button>
          <button type="button" className="round-btn" onClick={closePreview} aria-label="Close directions">
            <X size={18} />
          </button>
        </div>
      </div>

      <div className="mode-tabs" role="tablist" aria-label="Travel mode">
        {modeTimes.map((m) => (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={travelMode === m.id}
            className={`mode-tab${travelMode === m.id ? ' active' : ''}`}
            onClick={() => chooseMode(m.id)}
            disabled={planning}
            aria-label={`${m.label}: ${formatDuration(m.sec)}`}
          >
            <m.Icon size={18} />
            <span className="mode-tab-label">{m.label}</span>
            {formatDuration(m.sec)}
          </button>
        ))}
      </div>

      <div className="drive-summary">
        <div className="drive-eta">
          <span className={`eta-${trafficNote.cls}`}>{formatDuration(chosenMode.sec)}</span>
          <span className="drive-dist"> ({preTravelPlan?.totalDistanceLabel || formatNavDistance(routeLenM)})</span>
        </div>
        <div className="drive-note">
          {trafficNote.text}
          {travelMode === 'bike' &&
            ` • on a bike: up to ${TRAVEL_MODES.bike.maxCruiseKmh} km/h, quicker through slow traffic`}
        </div>
        {preTravelPlan && (
          <div className="drive-note">
            {preTravelPlan.totalSignals} traffic signal{preTravelPlan.totalSignals === 1 ? '' : 's'}
            {preTravelPlan.totalSignals > 0 && <> • green wave {preTravelPlan.greenWaveCount}/{preTravelPlan.totalSignals}</>}
            {preTravelPlan.greenWaveStartDelaySec > 0 && <> • start in ~{preTravelPlan.greenWaveStartDelaySec}s for more greens</>}
            {activeRoute?.avoiding && <> • avoiding {activeRoute.avoiding.place}</>}
          </div>
        )}
      </div>

      <div className="drive-actions">
        <button type="button" className="btn-teal" onClick={beginNavigation} disabled={planning}>
          <Navigation size={18} />
          {planning ? 'Starting…' : midRoute ? 'Resume' : 'Start'}
        </button>
        <button
          type="button"
          className={`btn-teal-outline${showSteps ? ' active' : ''}`}
          onClick={() => {
            setShowSteps((s) => !s);
            if (!showSteps) setSheetSnap('full');
          }}
        >
          <ListOrdered size={18} />
          Steps
        </button>
        <button type="button" className="btn-teal-outline" onClick={startVoiceSearch}>
          <Mic size={18} />
          Change
        </button>
      </div>

      {showSteps && (
        <div className="step-list">
          {steps ? (
            steps.map((st, i) => {
              const legM = ((steps[i + 1]?.fraction ?? 1) - st.fraction) * routeLenM;
              return (
                <div key={`${st.fraction}-${i}`} className="step-row">
                  <span className="step-icon">
                    <ManeuverIcon kind={stepIconKind(st)} size={22} />
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div className="step-text">{stepSentence(st, routeTo)}</div>
                    {st.type !== 'arrive' && <div className="muted">{formatNavDistance(legM)}</div>}
                  </div>
                </div>
              );
            })
          ) : (
            <div className="muted">Turn-by-turn steps load with the street map (needs internet).</div>
          )}
        </div>
      )}

      {(preTravelPlan?.preTravelSignals || []).length > 0 && (
        <div className="list-stack">
          <div className="muted" style={{ fontWeight: 600 }}>Traffic signals on this route</div>
          {preTravelPlan.preTravelSignals.map((ps) => (
            <div key={ps.junctionId} className="signal-card">
              <div className="row-wrap" style={{ flexWrap: 'nowrap', minWidth: 0 }}>
                <span className={`signal-lamp ${ps.arrivalColor}`} />
                <div style={{ minWidth: 0 }}>
                  <div className="list-title">{ps.name}</div>
                  <div className="muted">
                    {ps.distanceLabel} from start • ETA {ps.etaLabel}
                  </div>
                </div>
              </div>
              <span className={`pill ${ps.arrivalColor}`} style={{ fontSize: 11, padding: '2px 8px' }}>
                {!preTravelPlan.greenWave
                  ? `${ps.arrivalColor} on arrival`
                  : ps.arrivalColor === 'green'
                    ? `Green at ${ps.recommendedSpeedKmh} km/h`
                    : `Short wait ~${ps.waitSec}s`}
              </span>
            </div>
          ))}
        </div>
      )}
    </>
  );

  return (
    <div className={`home-screen stage-${stage}`}>
      {/* Map fills the screen; everything else floats over it */}
      <div className="home-map">
        <CorridorMap
          variant="full"
          navigateToken={navigateToken}
          navMode={isNav}
          recentreToken={recentreToken}
          overviewToken={overviewToken}
          followOffset={isNav ? 0.24 : 0}
          gpsPosition={gpsMode && gpsFix && !onRoute ? gpsFix.latLng : null}
          placeFilter={medical ? HOSPITALS_ONLY : placeFilter}
          showFacilities={!medical}
          onPlaceDirections={directionsToPlace}
          onMapClick={handleMapClick}
          focusSignal={focusSignal}
          fitBottomPx={sheetCoverPx}
          headingUp={headingUp}
          etaLabel={isPreview ? formatDuration(chosenMode.sec) : null}
          onBearingChange={setMapBearing}
          onFollowChange={setFollowing}
          onRoadGeometry={setRoadGeom}
          activeRoute={activeRoute}
          vehicles={vehicles}
          signals={showRouteOnMap ? mapSignals : []}
          nextSignalId={nextSignal?.junctionId}
          hazardAlerts={hazardAlerts}
          emergencies={mapEmergencies}
          medicalMode={Boolean(medical)}
          vipMode={Boolean(vip)}
          hospitals={medical?.hospitals || NO_HOSPITALS}
          headingToHospital={medical?.hospital?.name || null}
          onHospitalGo={onGoToHospital}
          hideRoute={!showRouteOnMap}
          onSelectLoc={handleSelectLoc}
        />
        {isNav && primary && (
          <NavigationOverlay
            vehicle={primary}
            steps={steps}
            routeLenM={routeLenM}
            plan={preTravelPlan}
            destination={routeTo}
            nextSignal={nextSignal}
            upcomingSignals={upcomingSignals}
            sosState={sosState}
            onSos={(reason) => onTriggerSOS(reason, true)}
            medical={medical}
            onStartMedical={onStartMedical}
            onGoToHospital={onGoToHospital}
            onEndMedical={onEndMedical}
            vip={vip}
            onStartVip={onStartVip}
            onEndVip={onEndVip}
            chatUnread={chatUnread}
            onOpenChat={onOpenChat}
            onOpenV2V={() => {
              setV2vOpen(true);
              setSheetSnap('half');
            }}
            v2vBadge={openHazards}
            onPeekSignal={(s) => setFocusSignal({ id: s.junctionId, token: Date.now() })}
            onSafe={onResolveSOS}
            signalAdvisory={adminControls?.signalAdvisory !== false}
            hazardAlerts={hazardAlerts}
            following={following}
            muted={muted}
            onToggleMute={onToggleMute}
            onRecentre={() => setRecentreToken((t) => t + 1)}
            onOverview={() => setOverviewToken((t) => t + 1)}
            bearing={mapBearing}
            headingUp={headingUp}
            onToggleHeading={() => {
              setHeadingUp((h) => !h);
              setRecentreToken((t) => t + 1);
            }}
            onSearch={() => setPlannerOpen(true)}
            onExit={endNavigation}
            onFinish={endNavigation}
            hospitalTrip={atHospitalTrip}
            onReport={reportHazardHere}
            gps={gpsMode ? { fix: gpsFix, error: gpsError, onRoute } : null}
          />
        )}
      </div>

      {/* Top of the screen: search (explore), route card (directions), or the planner */}
      {(!isNav || plannerOpen) && !usePlanner && (
        <div className={`search-wrap${plannerOpen ? ' open' : ''}`}>
          {plannerOpen ? (
        <form className="planner-card" onSubmit={handlePlanSubmit}>
          <div className="planner-row">
            <button type="button" className="icon-btn" onClick={() => setPlannerOpen(false)} aria-label="Close">
              <ArrowLeft size={20} />
            </button>
            <div className="planner-fields">
              <div className="planner-field">
                <PlaceInput
                  value={fromInput}
                  onChange={setFromInput}
                  onPick={rememberPick}
                  onFocus={() => {
                    pickFieldRef.current = 'from';
                  }}
                  near={gpsFix?.latLng}
                  myLocation={MY_LOCATION}
                  placeholder="Choose starting point, or click on the map"
                  ariaLabel="From"
                />
              </div>
              <div className="planner-field">
                <PlaceInput
                  value={toInput}
                  onChange={setToInput}
                  onPick={(p) => {
                    rememberPick(p);
                    // Picking a suggested destination goes straight to its route
                    if (p) previewRoute(fromInput, p.label);
                  }}
                  onFocus={() => {
                    pickFieldRef.current = 'to';
                  }}
                  near={gpsFix?.latLng}
                  placeholder="Choose destination..."
                  ariaLabel="To"
                  autoFocus
                />
                <button
                  type="submit"
                  className="planner-search"
                  disabled={planning || !toInput.trim()}
                  aria-label="Search route"
                >
                  <Search size={20} />
                </button>
              </div>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                setFromInput(toInput);
                setToInput(fromInput);
              }}
              aria-label="Swap start and destination"
            >
              <ArrowUpDown size={18} />
            </button>
          </div>

          <div className="chip-row">
            {PRESETS.map(([from, to]) => (
              <button
                key={`${from}-${to}`}
                type="button"
                className={`btn btn-chip ${isActivePreset(from, to) ? 'btn-primary' : ''}`}
                onClick={() => previewRoute(from, to)}
                disabled={planning}
              >
                {from} → {to}
              </button>
            ))}
          </div>

          <div className="gps-switch" role="group" aria-label="Car position">
            <span className="muted">My location from</span>
            <div className="segmented">
              <button type="button" className={`seg-btn ${!gpsMode ? 'active' : ''}`} onClick={() => setRealGps(false)}>
                Demo drive
              </button>
              <button type="button" className={`seg-btn ${gpsMode ? 'active' : ''}`} onClick={() => setRealGps(true)}>
                <LocateFixed size={13} />
                Phone GPS
              </button>
            </div>
          </div>

          <label className="field-label" style={{ marginTop: 4 }}>
            Cruise speed: <strong>{cruiseKmh} km/h</strong>
          </label>
          <input
            type="range"
            min="30"
            max="80"
            value={cruiseKmh}
            onChange={(e) => setCruiseKmh(Number(e.target.value))}
          />

          <div className="planner-actions">
            <button
              type="button"
              className="btn"
              onClick={() => startDrive()}
              disabled={planning || !toInput.trim()}
              title="Skip the route preview and set off"
            >
              <Navigation size={15} />
              Start now
            </button>
            <button
              type="submit"
              className="btn btn-primary btn-drive"
              disabled={planning || !toInput.trim()}
            >
              <CornerUpRight size={16} />
              {planning ? 'Finding route…' : 'Directions'}
            </button>
          </div>
          {planError && (
            <div className="banner red" style={{ marginBottom: 0, padding: '8px 11px' }}>
              <span style={{ fontSize: 13 }}>{planError}</span>
            </div>
          )}
          <div className="muted" style={{ fontSize: 12.5 }}>
            Any town, area or landmark works — real roads and traffic signals load from OpenStreetMap.
          </div>
        </form>
          ) : isPreview ? (
            <div className="dir-card">
              <button type="button" className="icon-btn" onClick={closePreview} aria-label="Back to map">
                <ArrowLeft size={20} />
              </button>
              <button type="button" className="dir-fields" onClick={() => setPlannerOpen(true)}>
                <span className="dir-field">
                  <span className="dir-dot" />
                  <span className="dir-name">{routeFrom}</span>
                </span>
                <span className="dir-field">
                  <MapPin size={16} className="dir-pin" />
                  <span className="dir-name">{routeTo}</span>
                </span>
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => previewRoute(routeTo, routeFrom)}
                disabled={planning}
                aria-label="Swap start and destination"
              >
                <ArrowUpDown size={18} />
              </button>
            </div>
          ) : (
            <>
              <div className="search-card">
                <button type="button" className="search-trigger" onClick={openPlanner}>
                  <MapPin size={21} className="search-icon" />
                  <span className="muted">Search here</span>
                </button>
                <button
                  type="button"
                  className="icon-btn search-mic"
                  onClick={startVoiceSearch}
                  aria-label="Search by voice"
                  title={canListen ? 'Search by voice' : 'Voice search needs Chrome on https or localhost'}
                >
                  <Mic size={20} />
                </button>
                <button type="button" className="search-avatar" onClick={onOpenProfile} aria-label="Driver profile">
                  <Avatar name={user?.name} photo={user?.photo} size={34} />
                </button>
              </div>
              <div className="cat-row">
                {(medical ? CATEGORIES.filter((c) => c.id === 'hospital') : CATEGORIES).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`cat-chip${medical || placeFilter.includes(c.id) ? ' active' : ''}`}
                    onClick={() => searchCategory(c)}
                    aria-pressed={placeFilter.includes(c.id)}
                  >
                    <c.Icon size={16} />
                    {c.label}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {!plannerOpen && (planning || planError) && (
        <div className={`map-toast ${planError ? 'red' : ''}`} role="status">
          {planError || 'Finding the best route…'}
          {planError && (
            <button type="button" className="icon-btn" onClick={() => setPlanError(null)} aria-label="Dismiss">
              <X size={16} />
            </button>
          )}
        </div>
      )}

      {gpsMode && gpsError && !isNav && !plannerOpen && (
        <div className="map-toast red gps-toast" role="status">
          {gpsError}
        </div>
      )}

      {listening && (
        <div className="voice-overlay" onClick={cancelVoiceSearch}>
          <div className="voice-card" onClick={(e) => e.stopPropagation()}>
            <div className={`voice-mic${listening.error ? ' error' : ' live'}`}>
              <Mic size={30} />
            </div>
            <div className="voice-text">{listening.error || listening.text || 'Listening…'}</div>
            <div className="muted">Say a place, or “Navigate to Coimbatore”</div>
            <div className="row-wrap" style={{ justifyContent: 'center' }}>
              {listening.error && canListen && (
                <button type="button" className="btn btn-sm btn-primary" onClick={startVoiceSearch}>
                  Try again
                </button>
              )}
              <button type="button" className="btn btn-sm" onClick={cancelVoiceSearch}>
                {listening.error ? 'Close' : 'Cancel'}
              </button>
            </div>
          </div>
        </div>
      )}

      {!showSheet && (
        <>
          <button
            type="button"
            className="v2v-fab"
            onClick={() => {
              setV2vOpen(true);
              setSheetSnap('half');
            }}
            aria-label="V2V: warn other drivers"
          >
            <Radio size={18} />
            V2V
            {openHazards > 0 && <span className="tab-badge">{openHazards}</span>}
          </button>
          <button type="button" className="dir-fab floating" onClick={openPlanner} aria-label="Directions">
            <CornerUpRight size={26} strokeWidth={2.6} />
          </button>
        </>
      )}

      {showSheet && (
      <BottomSheet
        snap={sheetSnap}
        onSnap={setSheetSnap}
        className={isNav && !showV2vSheet ? 'sheet-navigating' : usePlanner ? 'sheet-planner' : ''}
      >
        {usePlanner ? planner : isPreview ? previewContent : showV2vSheet ? (
          <>
            <div className="drive-head">
              <div className="drive-title">V2V</div>
              {isNav ? (
                // Over navigation: back to the drive, which never stopped
                <button type="button" className="btn-continue" onClick={() => setV2vOpen(false)}>
                  <Navigation size={16} />
                  Continue
                </button>
              ) : (
                <button type="button" className="round-btn" onClick={() => setV2vOpen(false)} aria-label="Close V2V">
                  <X size={18} />
                </button>
              )}
            </div>
            {v2vContent}
          </>
        ) : (
        <>
        {/* Route summary + main action: what the peek height always shows */}
        <div className="sheet-summary">
          <div style={{ minWidth: 0 }}>
            <div className="sheet-title">
              {activeRoute ? `${routeFrom} → ${routeTo}` : 'No route yet'}
            </div>
            {preTravelPlan && (
              <div className="sheet-sub">
                <strong>{preTravelPlan.estimatedDurationLabel}</strong> • {preTravelPlan.totalDistanceLabel} •{' '}
                {preTravelPlan.totalSignals} signals
                {activeRoute?.avoiding && <> • avoiding {activeRoute.avoiding.place}</>}
              </div>
            )}
          </div>
          {primary?.progress > 0 || isDriving ? (
            <button
              type="button"
              className={`btn ${isDriving ? '' : 'btn-primary'} sheet-cta`}
              onClick={() =>
                isDriving ? onTelemetryChange({ liveLocation: false, speedKmh: 0 }) : beginNavigation()
              }
            >
              {isDriving ? <Pause size={16} /> : <Play size={16} />}
              {isDriving ? 'Pause' : primary?.progress >= 1 ? 'Drive again' : 'Resume'}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary sheet-cta"
              onClick={() => startDrive()}
              disabled={planning}
            >
              <Navigation size={16} />
              {planning ? 'Starting…' : 'Start'}
            </button>
          )}
        </div>

        {primary && (
          <div className="sheet-stats">
            <div>
              <div className="sheet-stat-value">
                {primary.speedKmh}
                <small> / {primary.safety?.effectiveLimitKmh} km/h</small>
              </div>
              <div className="muted">Speed</div>
            </div>
            <div>
              <div className="sheet-stat-value">{Math.round((primary.progress || 0) * 100)}%</div>
              <div className="muted">{formatDistanceDisplay(primary.position?.distanceM)} driven</div>
            </div>
            <div>
              <span className={`pill ${traffic.cls}`}>{traffic.text}</span>
              <div className="muted" style={{ marginTop: 4 }}>Traffic</div>
            </div>
          </div>
        )}

        {/* Next signal */}
        {nextSignal && adminControls?.signalAdvisory !== false ? (
          <div className={`next-signal ${nextSignal.curColor}`}>
            <span className={`signal-lamp ${nextSignal.curColor}`} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="next-signal-title">
                {nextSignal.name} • {formatDistanceDisplay(nextSignal.aheadM)}
              </div>
              <div className="muted">
                {advice?.speedAdvice || nextSignal.preTravelAdvice}
                {advice?.etaSec !== null && advice?.etaSec !== undefined ? ` • ETA ${advice.etaSec} s` : ''}
              </div>
            </div>
            <span className={`pill ${nextSignal.curColor}`} style={{ fontWeight: 800 }}>
              {nextSignal.waveText || `${nextSignal.curColor.toUpperCase()} ${nextSignal.curRem}s`}
            </span>
          </div>
        ) : (
          activeRoute && (
            <div className="banner green" style={{ marginBottom: 0 }}>
              <span>No more signals ahead — continue to the destination.</span>
            </div>
          )
        )}

        <div className="segmented sheet-tabs">
          <button
            type="button"
            className={`seg-btn ${sideTab === 'signals' ? 'active' : ''}`}
            onClick={() => setSideTab('signals')}
          >
            <Clock size={13} />
            Signals ({preTravelPlan?.totalSignals || signals.length})
          </button>
          <button
            type="button"
            className={`seg-btn ${sideTab === 'traffic' ? 'active' : ''}`}
            onClick={() => setSideTab('traffic')}
          >
            Traffic
          </button>
          <button
            type="button"
            className={`seg-btn ${sideTab === 'v2v' ? 'active' : ''}`}
            onClick={() => setSideTab('v2v')}
          >
            <Radio size={13} />
            V2V
            {openHazards > 0 && <span className="tab-badge">{openHazards}</span>}
          </button>
        </div>

        {sideTab === 'signals' && (
          <div className="fade-in list-stack">
            <div className="row-between">
              <span className="muted" style={{ fontWeight: 600 }}>
                Coming up
              </span>
              {preTravelPlan && (
                <span className="pill green">
                  Green wave {preTravelPlan.greenWaveCount}/{preTravelPlan.totalSignals}
                </span>
              )}
            </div>

            {followingSignals.length === 0 ? (
              <div className="muted">No more signals after the next junction.</div>
            ) : (
              followingSignals.map((ps) => (
                <div key={ps.junctionId} className="signal-card">
                  <div className="row-wrap" style={{ flexWrap: 'nowrap', minWidth: 0 }}>
                    <span className={`signal-lamp ${ps.curColor}`} />
                    <div style={{ minWidth: 0 }}>
                      <div className="list-title">{ps.name}</div>
                      <div className="muted">
                        {formatDistanceDisplay(ps.aheadM)} ahead •{' '}
                        {ps.waveKmh ? "hold this speed for green" : ps.waveText ? "short wait at this one" : `ETA ${ps.etaLabel}`}
                      </div>
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    {ps.waveText ? (
                      <span className={`pill ${ps.curColor}`} style={{ fontSize: 11, padding: '2px 8px' }}>
                        {ps.waveText}
                      </span>
                    ) : (
                      <>
                        <div style={{ fontWeight: 700, fontSize: 13 }}>
                          {ps.curColor.toUpperCase()} {ps.curRem}s
                        </div>
                        <span className={`pill ${ps.arrivalColor}`} style={{ marginTop: 3, fontSize: 11, padding: '2px 8px' }}>
                          On arrival: {ps.arrivalColor}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              ))
            )}

            {passedSignals.length > 0 && (
              <div className="muted" style={{ fontSize: 12.5 }}>
                Passed {passedSignals.length} signal{passedSignals.length === 1 ? '' : 's'}
              </div>
            )}
          </div>
        )}

        {sideTab === 'traffic' && (
          <div className="fade-in list-stack">
            <div className="row-wrap">
              <span className="pill green">Clear {preTravelPlan?.trafficSummary?.clear || 0}</span>
              <span className="pill amber">Moderate {preTravelPlan?.trafficSummary?.moderate || 0}</span>
              <span className="pill red">Heavy {preTravelPlan?.trafficSummary?.heavy || 0}</span>
            </div>
            {(preTravelPlan?.segments || []).map((seg) => {
              const tMeta = TRAFFIC_LABEL[seg.traffic] || TRAFFIC_LABEL.clear;
              return (
                <div key={seg.id} className="signal-card">
                  <div style={{ minWidth: 0 }}>
                    <div className="list-title">
                      {seg.fromRoad} → {seg.toRoad}
                    </div>
                    <div className="muted">
                      {seg.distanceLabel} • Avg {seg.effectiveSpeedKmh} km/h
                    </div>
                  </div>
                  <span className={`pill ${tMeta.cls}`}>{tMeta.text}</span>
                </div>
              );
            })}
          </div>
        )}

        {sideTab === 'v2v' && v2vContent}

        </>
        )}
      </BottomSheet>
      )}
    </div>
  );
}
