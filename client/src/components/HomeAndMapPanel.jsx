import React, { useEffect, useRef, useState } from 'react';
import {
  Clock,
  MapPin,
  Navigation,
  Pause,
  Play,
  Radio,
  Route,
  Search,
  Send,
} from 'lucide-react';
import { KNOWN_CITIES, LOCKED_LOCATIONS } from '@shared/lockedData.js';
import CorridorMap from './CorridorMap.jsx';

const TRAFFIC_LABEL = {
  clear: { text: 'Clear', cls: 'green' },
  moderate: { text: 'Moderate', cls: 'amber' },
  heavy: { text: 'Heavy', cls: 'red' },
};

function formatDistanceDisplay(meters) {
  if (!meters && meters !== 0) return '0 m';
  const m = Math.max(0, Math.round(meters));
  if (m >= 10000) return `${Math.round(m / 1000)} km`;
  if (m >= 1050) return `${(m / 1000).toFixed(1)} km`;
  if (m >= 980) return '1 km';
  const step10 = Math.max(0, Math.round(m / 10) * 10);
  return `${step10} m`;
}

export default function HomeAndMapPanel({
  corridorData,
  simPace = 'auto',
  vehicles,
  signals,
  v2vMessages,
  adminControls,
  onTelemetryChange,
  onPingV2V,
  onPlanRoute,
}) {
  const [fromInput, setFromInput] = useState('Coimbatore');
  const [toInput, setToInput] = useState('Chennai');
  const [cruiseKmh, setCruiseKmh] = useState(55);
  const [planning, setPlanning] = useState(false);
  const [navigateToken, setNavigateToken] = useState(0); // bumps to put the map into navigation
  const mapCardRef = useRef(null);
  const [sideTab, setSideTab] = useState('signals'); // 'signals' | 'traffic' | 'v2v'

  const [searchQuery, setSearchQuery] = useState('');
  const [v2vDraft, setV2vDraft] = useState('Slowing down at upcoming signal junction.');
  const [showFacilities, setShowFacilities] = useState(true);
  const [showEmergency, setShowEmergency] = useState(true);

  const primary = vehicles.find((v) => v.isPrimary) || vehicles[0];
  const advice = primary?.signalAdvice;
  const activeRoute = corridorData?.activeRoute;
  const preTravelPlan = corridorData?.preTravelPlan;

  // Short labels for the running route, matching how the inputs and presets name it
  const routeFrom = activeRoute?.id === 'CORRIDOR-01' ? 'LOC-1' : activeRoute?.from;
  const routeTo = activeRoute?.id === 'CORRIDOR-01' ? 'LOC-2' : activeRoute?.to;

  // Keep the From/To boxes in step with the route actually running
  useEffect(() => {
    if (!routeFrom || !routeTo) return;
    setFromInput(routeFrom);
    setToInput(routeTo);
  }, [activeRoute?.id, routeFrom, routeTo]);

  const isActivePreset = (from, to) => routeFrom === from && routeTo === to;

  // The demo's main flow: plan the route, set off, and hand the map over to navigation
  async function startDrive(from = fromInput, to = toInput) {
    setFromInput(from);
    setToInput(to);
    setPlanning(true);
    try {
      const res = await onPlanRoute({ from, to, cruiseSpeedKmh: cruiseKmh, startDrive: true });
      if (res?.ok === false) return;
      setNavigateToken((t) => t + 1);
      mapCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } finally {
      setPlanning(false);
    }
  }

  async function previewRoute() {
    setPlanning(true);
    try {
      await onPlanRoute({ from: fromInput, to: toInput, cruiseSpeedKmh: cruiseKmh, startDrive: false });
    } finally {
      setPlanning(false);
    }
  }

  function handlePlanSubmit(e) {
    e.preventDefault();
    startDrive();
  }

  async function handleSelectLoc(locCode) {
    await onTelemetryChange({ activeLoc: locCode, snapToLoc: true });
  }

  const v2vMuted = adminControls?.v2vBroadcast === false;

  async function handleSendV2V(e) {
    e.preventDefault();
    if (!v2vDraft.trim()) return;
    const res = await onPingV2V(v2vDraft.trim(), 'amber');
    if (res?.ok === false) return; // keep the draft if the mesh refused it
    setV2vDraft('');
  }

  const cityNames = [...Object.values(KNOWN_CITIES).map((c) => c.name), 'LOC-1', 'LOC-2'];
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

  const upcomingSignals = orderedSignals
    .filter((s) => s.isAhead)
    .sort((a, b) => a.aheadM - b.aheadM);
  const passedSignals = orderedSignals.filter((s) => !s.isAhead);
  const nextSignal = upcomingSignals[0] || null;
  const followingSignals = upcomingSignals.slice(1);

  return (
    <div className="list-stack" style={{ gap: 16 }}>
      {/* Sleek Route Planner Bar */}
      <div className="card" style={{ padding: '16px 20px' }}>
        <div className="row-between" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
          <div className="row-wrap">
            <Route size={18} color="#e3262b" />
            <h2 className="card-title">Plan Route &amp; Preview Signals</h2>
            {preTravelPlan && (
              <span className="pill sim">
                {activeRoute?.from} → {activeRoute?.to} • {preTravelPlan.totalDistanceLabel} •{' '}
                {preTravelPlan.estimatedDurationLabel}
              </span>
            )}
          </div>

          <div className="row-wrap">
            <button
              type="button"
              className={`btn btn-chip ${isActivePreset('Coimbatore', 'Chennai') ? 'btn-primary' : ''}`}
              onClick={() => startDrive('Coimbatore', 'Chennai')}
            >
              Coimbatore → Chennai
            </button>
            <button
              type="button"
              className={`btn btn-chip ${isActivePreset('Chennai', 'Bengaluru') ? 'btn-primary' : ''}`}
              onClick={() => startDrive('Chennai', 'Bengaluru')}
            >
              Chennai → Bengaluru
            </button>
            <button
              type="button"
              className={`btn btn-chip ${isActivePreset('LOC-1', 'LOC-2') ? 'btn-primary' : ''}`}
              onClick={() => startDrive('LOC-1', 'LOC-2')}
            >
              LOC-1 → LOC-2
            </button>
          </div>
        </div>

        <form onSubmit={handlePlanSubmit} className="row-wrap" style={{ alignItems: 'flex-end', gap: 10 }}>
          <div style={{ flex: '1 1 170px' }}>
            <label className="field-label">From</label>
            <input
              list="vegatha-cities"
              className="input"
              value={fromInput}
              onChange={(e) => setFromInput(e.target.value)}
              placeholder="e.g. Coimbatore"
            />
          </div>
          <div style={{ flex: '1 1 170px' }}>
            <label className="field-label">To</label>
            <input
              list="vegatha-cities"
              className="input"
              value={toInput}
              onChange={(e) => setToInput(e.target.value)}
              placeholder="e.g. Chennai"
            />
          </div>
          <div style={{ flex: '1 1 170px' }}>
            <label className="field-label">
              Cruise Speed: <strong>{cruiseKmh} km/h</strong>
            </label>
            <input
              type="range"
              min="30"
              max="80"
              value={cruiseKmh}
              onChange={(e) => setCruiseKmh(Number(e.target.value))}
            />
          </div>
          <button
            type="submit"
            className="btn btn-primary btn-drive"
            disabled={planning || !fromInput.trim() || !toInput.trim()}
          >
            <Play size={16} />
            {planning ? 'Starting…' : 'Start Drive'}
          </button>
          <button type="button" className="btn" onClick={previewRoute} disabled={planning}>
            <Search size={15} />
            Preview Route
          </button>
          {primary?.progress > 0 && (
            <button
              type="button"
              className="btn"
              onClick={() =>
                onTelemetryChange({
                  liveLocation: !isDriving,
                  speedKmh: isDriving ? 0 : cruiseKmh,
                })
              }
            >
              {isDriving ? <Pause size={15} /> : <Play size={15} />}
              {isDriving ? 'Pause' : 'Resume'}
            </button>
          )}
        </form>

        <datalist id="vegatha-cities">
          {cityNames.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>

        <div className="row-between" style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--border)', flexWrap: 'wrap' }}>
          <div className="row-wrap">
            <span className="muted" style={{ fontSize: 12, fontWeight: 600 }}>Sim Pace:</span>
            <div className="segmented">
              {[
                { id: 'auto', label: 'Auto Approach' },
                { id: '1x', label: '1x Real' },
                { id: '10x', label: '10x' },
                { id: '50x', label: '50x' },
              ].map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`seg-btn ${simPace === p.id ? 'active' : ''}`}
                  style={{ padding: '5px 10px', fontSize: 11.5 }}
                  onClick={() => onTelemetryChange({ simPace: p.id })}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            className="btn btn-chip"
            onClick={() =>
              onTelemetryChange({
                jumpBeforeNextSignalM: 1500,
                liveLocation: true,
                speedKmh: primary?.speedKmh > 0 ? primary.speedKmh : cruiseKmh,
              })
            }
          >
            Jump to 1.5 km Before Next Signal
          </button>
        </div>
      </div>

      {/* Live Next Signal Hero Strip */}
      {nextSignal && adminControls?.signalAdvisory !== false && (
        <div className={`banner ${nextSignal.curColor}`} style={{ marginBottom: 0 }}>
          <div className="row-wrap" style={{ gap: 12 }}>
            <span className={`signal-lamp ${nextSignal.curColor}`} style={{ width: 18, height: 18 }} />
            <div>
              <div style={{ fontWeight: 800, fontSize: 15 }}>
                NEXT SIGNAL: {nextSignal.junctionId} {nextSignal.name} •{' '}
                {formatDistanceDisplay(nextSignal.aheadM)} ahead
              </div>
              <div className="muted" style={{ color: '#e2e8f0', marginTop: 2 }}>
                {advice?.speedAdvice || nextSignal.preTravelAdvice}
                {advice?.etaSec !== null && advice?.etaSec !== undefined
                  ? ` • ETA ${advice.etaSec} s`
                  : ''}
              </div>
            </div>
          </div>
          <div style={{ textAlign: 'right', flexShrink: 0 }}>
            <span
              className={`pill ${nextSignal.curColor}`}
              style={{ fontSize: 15, fontWeight: 800, padding: '8px 14px' }}
            >
              {nextSignal.curColor.toUpperCase()} • {nextSignal.curRem}s
            </span>
          </div>
        </div>
      )}

      {/* Main 2-Column Cockpit: Hero Map + Tabbed Side Panel */}
      <div className="grid-2">
        {/* Left: Map + Compact Telemetry Strip */}
        <div className="card map-card" ref={mapCardRef}>
          <div className="card-header">
            <h2 className="card-title">
              <Navigation size={17} color="#e3262b" />
              Live Corridor Map
            </h2>
            <div className="row-wrap">
              <div style={{ position: 'relative', width: 185 }}>
                <Search
                  size={13}
                  style={{ position: 'absolute', left: 10, top: 10, color: '#94a3b8' }}
                />
                <input
                  className="input"
                  style={{ padding: '7px 10px 7px 29px', fontSize: 12 }}
                  placeholder="Find signal / EV..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>

              {(!activeRoute || activeRoute.id === 'CORRIDOR-01') &&
                Object.values(LOCKED_LOCATIONS).map((loc) => (
                  <button
                    key={loc.code}
                    type="button"
                    className={`btn btn-sm ${primary?.activeLoc === loc.code ? 'btn-primary' : ''}`}
                    onClick={() => handleSelectLoc(loc.code)}
                  >
                    <MapPin size={12} />
                    {loc.code}
                  </button>
                ))}

              <button
                type="button"
                className={`toggle-btn ${primary?.liveLocation ? 'on' : 'off'}`}
                onClick={() => onTelemetryChange({ liveLocation: !primary?.liveLocation })}
              >
                GPS: {primary?.liveLocation ? 'ON' : 'OFF'}
              </button>
            </div>
          </div>

          <CorridorMap
            navigateToken={navigateToken}
            activeRoute={activeRoute}
            vehicles={vehicles}
            signals={signals}
            nextSignalId={nextSignal?.junctionId}
            showFacilities={showFacilities}
            showEmergency={showEmergency}
            highlightQuery={searchQuery}
            onSelectLoc={handleSelectLoc}
          />

          {/* Clean 3-Stat HUD Strip */}
          {primary && (
            <div className="grid-3" style={{ marginTop: 14 }}>
              <div className="stat-tile">
                <div className="muted">Road Progress</div>
                <div style={{ fontWeight: 700, fontSize: 14, marginTop: 3 }}>
                  {primary.position?.roadName}
                </div>
                <div className="muted">
                  {formatDistanceDisplay(primary.position?.distanceM)} /{' '}
                  {formatDistanceDisplay(activeRoute?.totalLengthM || 2800)} (
                  {Math.round((primary.progress || 0) * 100)}%)
                </div>
              </div>
              <div className="stat-tile">
                <div className="muted">Current Speed</div>
                <div className="stat-value">
                  {primary.speedKmh}{' '}
                  <span className="muted" style={{ fontWeight: 500 }}>
                    / {primary.safety?.effectiveLimitKmh} km/h
                  </span>
                </div>
              </div>
              <div className="stat-tile">
                <div className="muted">Road Traffic</div>
                <div style={{ marginTop: 6 }}>
                  <span
                    className={`pill ${TRAFFIC_LABEL[primary.position?.traffic || 'clear']?.cls || 'green'}`}
                  >
                    {TRAFFIC_LABEL[primary.position?.traffic || 'clear']?.text || 'Clear'}
                  </span>
                </div>
              </div>
            </div>
          )}

          {(!activeRoute || activeRoute.id === 'CORRIDOR-01') && (
            <div className="row-wrap" style={{ marginTop: 10 }}>
              <button
                type="button"
                className={`btn btn-chip ${showFacilities ? 'btn-primary' : ''}`}
                onClick={() => setShowFacilities((s) => !s)}
              >
                Parking &amp; Fuel Pins
              </button>
              <button
                type="button"
                className={`btn btn-chip ${showEmergency ? 'btn-primary' : ''}`}
                onClick={() => setShowEmergency((s) => !s)}
              >
                Emergency Pins
              </button>
            </div>
          )}
        </div>

        {/* Right: Clean Tabbed Side Inspector (Signals | Traffic | V2V) */}
        <div className="card">
          <div className="card-header">
            <div className="segmented" style={{ width: '100%', justifyContent: 'space-between' }}>
              <button
                type="button"
                className={`seg-btn ${sideTab === 'signals' ? 'active' : ''}`}
                style={{ flex: 1 }}
                onClick={() => setSideTab('signals')}
              >
                <Clock size={13} style={{ verticalAlign: 'middle', marginRight: 5 }} />
                Signals ({preTravelPlan?.totalSignals || signals.length})
              </button>
              <button
                type="button"
                className={`seg-btn ${sideTab === 'traffic' ? 'active' : ''}`}
                style={{ flex: 1 }}
                onClick={() => setSideTab('traffic')}
              >
                Traffic ({preTravelPlan?.segments?.length || 0})
              </button>
              <button
                type="button"
                className={`seg-btn ${sideTab === 'v2v' ? 'active' : ''}`}
                style={{ flex: 1 }}
                onClick={() => setSideTab('v2v')}
              >
                <Radio size={13} style={{ verticalAlign: 'middle', marginRight: 5 }} />
                V2V ({vehicles.length})
              </button>
            </div>
          </div>

          {sideTab === 'signals' && (
            <div className="fade-in list-stack" style={{ gap: 12 }}>
              {/* Immediate Next Signal Hero Card */}
              {nextSignal ? (
                <div
                  className={`banner ${nextSignal.curColor}`}
                  style={{ marginBottom: 0, flexDirection: 'column', alignItems: 'stretch', gap: 8 }}
                >
                  <div className="row-between">
                    <span className="pill sim" style={{ fontSize: 11 }}>
                      NEXT SIGNAL AHEAD
                    </span>
                    <span style={{ fontWeight: 800, fontSize: 18 }}>
                      {nextSignal.curColor.toUpperCase()} • {nextSignal.curRem}s
                    </span>
                  </div>
                  <div className="row-between">
                    <div>
                      <div style={{ fontWeight: 800, fontSize: 15 }}>
                        {nextSignal.junctionId}: {nextSignal.name}
                      </div>
                      <div className="muted" style={{ color: '#e2e8f0' }}>
                        {formatDistanceDisplay(nextSignal.aheadM)} ahead • At{' '}
                        {nextSignal.distanceLabel}
                      </div>
                    </div>
                    <span className={`signal-lamp ${nextSignal.curColor}`} style={{ width: 20, height: 20 }} />
                  </div>
                  <div style={{ fontSize: 12.5, color: '#bae6fd', fontWeight: 600 }}>
                    {advice?.speedAdvice || nextSignal.preTravelAdvice}
                  </div>
                </div>
              ) : (
                <div className="banner green" style={{ marginBottom: 0 }}>
                  <span>Reached end of corridor — turn around or pick a new route.</span>
                </div>
              )}

              {/* Upcoming Nearby Signals Running One Below One */}
              <div className="row-between">
                <span className="muted" style={{ fontWeight: 600 }}>
                  Upcoming Nearby Signals (Next → Next)
                </span>
                {preTravelPlan && (
                  <span className="pill green">
                    Green Wave: {preTravelPlan.greenWaveCount}/{preTravelPlan.totalSignals}
                  </span>
                )}
              </div>

              <div className="list-stack" style={{ maxHeight: 360, overflowY: 'auto' }}>
                {followingSignals.length === 0 ? (
                  <div className="muted">No more signals after the next junction.</div>
                ) : (
                  followingSignals.map((ps, idx) => (
                    <div
                      key={ps.junctionId}
                      className="signal-card"
                      style={{ alignItems: 'center' }}
                    >
                      <div className="row-wrap" style={{ alignItems: 'center', flexWrap: 'nowrap' }}>
                        <span className="pill" style={{ fontSize: 11, padding: '3px 8px' }}>
                          #{idx + 2}
                        </span>
                        <span className={`signal-lamp ${ps.curColor}`} />
                        <div>
                          <div style={{ fontWeight: 700, fontSize: 13 }}>
                            {ps.junctionId}: {ps.name}
                          </div>
                          <div className="muted">
                            +{formatDistanceDisplay(ps.aheadM)} ahead • ETA {ps.etaLabel}
                          </div>
                        </div>
                      </div>
                      <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        <div style={{ fontWeight: 800, fontSize: 13, textTransform: 'uppercase' }}>
                          {ps.curColor} {ps.curRem}s
                        </div>
                        <span
                          className={`pill ${ps.arrivalColor}`}
                          style={{ marginTop: 3, fontSize: 10.5, padding: '2px 8px' }}
                        >
                          Arrival: {ps.arrivalColor.toUpperCase()}
                        </span>
                      </div>
                    </div>
                  ))
                )}

                {passedSignals.length > 0 && (
                  <div
                    className="muted"
                    style={{
                      paddingTop: 6,
                      borderTop: '1px solid var(--border)',
                      fontSize: 12,
                    }}
                  >
                    Passed ({passedSignals.length}):{' '}
                    {passedSignals.map((s) => s.junctionId).join(', ')}
                  </div>
                )}
              </div>
            </div>
          )}

          {sideTab === 'traffic' && (
            <div className="fade-in">
              <div className="row-wrap" style={{ marginBottom: 10 }}>
                <span className="pill green">Clear: {preTravelPlan?.trafficSummary?.clear || 0}</span>
                <span className="pill amber">
                  Moderate: {preTravelPlan?.trafficSummary?.moderate || 0}
                </span>
                <span className="pill red">Heavy: {preTravelPlan?.trafficSummary?.heavy || 0}</span>
              </div>

              <div className="list-stack" style={{ maxHeight: 480, overflowY: 'auto' }}>
                {(preTravelPlan?.segments || []).map((seg) => {
                  const tMeta = TRAFFIC_LABEL[seg.traffic] || TRAFFIC_LABEL.clear;
                  return (
                    <div key={seg.id} className="signal-card">
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 13 }}>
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
            </div>
          )}

          {sideTab === 'v2v' && (
            <div className="fade-in list-stack">
              <div className="row-between">
                <span className="muted">Nearby Fleet &amp; V2V Mesh</span>
                <span className={`pill ${adminControls?.v2vBroadcast ? 'green' : 'amber'}`}>
                  {adminControls?.v2vBroadcast ? 'Mesh Active' : 'Muted'}
                </span>
              </div>

              <div className="list-stack">
                {vehicles.map((v) => (
                  <div key={v.id} className="signal-card">
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 13 }}>
                        {v.id} • {v.callsign}
                      </div>
                      <div className="muted">
                        {v.position?.roadName} • {v.v2vStatus}
                      </div>
                    </div>
                    <span className={`pill ${v.safety?.overallLevel || 'green'}`}>
                      {v.speedKmh} km/h
                    </span>
                  </div>
                ))}
              </div>

              <form onSubmit={handleSendV2V} className="row-wrap" style={{ marginTop: 4 }}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  value={v2vDraft}
                  onChange={(e) => setV2vDraft(e.target.value)}
                  placeholder={v2vMuted ? 'V2V Mesh muted by admin' : 'Broadcast V2V alert...'}
                  disabled={v2vMuted}
                />
                <button type="submit" className="btn btn-primary btn-sm" disabled={v2vMuted}>
                  <Send size={13} />
                  Send
                </button>
              </form>

              <div className="list-stack" style={{ maxHeight: 160, overflowY: 'auto' }}>
                {v2vMessages.slice(0, 4).map((m) => (
                  <div
                    key={m.id}
                    className={`banner ${m.level || 'amber'}`}
                    style={{ marginBottom: 0, padding: '8px 11px' }}
                  >
                    <div style={{ fontSize: 12 }}>
                      <strong>{m.from}</strong>: {m.message}
                    </div>
                    <span className="muted">{m.timestamp}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
