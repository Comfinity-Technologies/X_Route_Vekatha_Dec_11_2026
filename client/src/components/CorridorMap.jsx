import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Globe, Layers, Navigation, Satellite } from 'lucide-react';
import {
  EMERGENCY_SERVICES,
  FACILITIES,
  LOCKED_LOCATIONS,
  ROUTE_WAYPOINTS,
} from '@shared/lockedData.js';
import {
  fetchRoadGeometry,
  pointAtFraction,
  roadRouteRequestPoints,
  sliceByFraction,
} from '@shared/roadRoute.js';

const SIGNAL_HEX = {
  green: '#22c55e',
  amber: '#f59e0b',
  red: '#ef4444',
};

const TRAFFIC_HEX = {
  clear: '#22c55e',
  moderate: '#f59e0b',
  heavy: '#ef4444',
};

// Online base maps. Esri World Imagery needs no API key; its attribution must stay visible.
const ESRI_ATTRIBUTION =
  'Imagery &copy; Esri, Maxar, Earthstar Geographics &amp; the GIS User Community (Simulated Route Overlay)';
const BASE_LAYERS = {
  osm: [
    {
      url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      options: { attribution: '&copy; OpenStreetMap (Simulated Route Overlay)', maxZoom: 18 },
    },
  ],
  satellite: [
    {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      options: { attribution: ESRI_ATTRIBUTION, maxZoom: 19 },
    },
    // Road and place-name overlays so the imagery still reads like a map
    {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}',
      options: { maxZoom: 19, opacity: 0.7 },
    },
    {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
      options: { maxZoom: 19 },
    },
  ],
};

const MAP_MODES = [
  { id: 'offline', label: 'Offline' },
  { id: 'osm', label: 'Street' },
  { id: 'satellite', label: 'Satellite' },
];

/** Compass bearing in degrees from a to b ([lat, lng]); 0 = north, 90 = east. */
function bearingDeg(a, b) {
  const toRad = (d) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(b[1] - a[1])) * Math.cos(toRad(b[0]));
  const x =
    Math.cos(toRad(a[0])) * Math.sin(toRad(b[0])) -
    Math.sin(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.cos(toRad(b[1] - a[1]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

const LABEL_W = 84;
const LABEL_H = 18;

/**
 * Picks a vertical offset for each vehicle's speed label so labels don't sit on top of
 * each other or on the signal timer labels. Returns { [vehicleId]: rectY } relative to
 * the vehicle dot.
 */
function placeVehicleLabels(vehicles, signals) {
  const boxes = signals
    .filter((s) => s.svg)
    .map((s) => ({ x: s.svg.x - 36, y: s.svg.y + 21, w: 72, h: 19 }));
  const hits = (b) =>
    boxes.some((o) => b.x < o.x + o.w + 2 && b.x + b.w + 2 > o.x && b.y < o.y + o.h + 2 && b.y + b.h + 2 > o.y);

  const result = {};
  const ordered = [...vehicles].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
  for (const v of ordered) {
    const pt = v.position?.svg;
    if (!pt) continue;
    const tries = v.isPrimary ? [-35, 14, -57, 36, -79, 58] : [14, -35, 36, -57, 58, -79, 80, -101];
    let chosen = tries[0];
    for (const dy of tries) {
      if (!hits({ x: pt.x - LABEL_W / 2, y: pt.y + dy, w: LABEL_W, h: LABEL_H })) {
        chosen = dy;
        break;
      }
    }
    result[v.id] = chosen;
    boxes.push({ x: pt.x - LABEL_W / 2, y: pt.y + chosen, w: LABEL_W, h: LABEL_H });
  }
  return result;
}

function formatKm(m) {
  return m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} km` : `${Math.max(0, Math.round(m))} m`;
}

/** Google-Maps-style instruction card: next signal, its live timer and what to do. */
function NavPanel({ vehicle, routeLenM }) {
  if (!vehicle || !vehicle.liveLocation) return null;
  const advice = vehicle.signalAdvice;
  const sig = advice?.signal;
  const color = sig?.color || 'green';
  const remainingM = (vehicle.direction >= 0 ? 1 - vehicle.progress : vehicle.progress) * routeLenM;
  const waiting = Boolean(vehicle.waitingAtSignal);

  return (
    <div className={`nav-panel ${color}`}>
      {advice?.hasUpcoming ? (
        <>
          <div className="nav-lamp-box">
            <span className={`signal-lamp ${color}`} />
            <span className="nav-timer">{sig.remainingSec}s</span>
          </div>
          <div className="nav-main">
            <div className="nav-title">
              {waiting ? 'Stopped at ' : ''}
              {advice.junctionName}
              {!waiting && <span className="nav-dist"> in {formatKm(advice.distanceAheadM)}</span>}
            </div>
            <div className="nav-advice">
              {waiting
                ? `Red light — moving off in ${sig.secondsToNextGreen || sig.remainingSec}s`
                : advice.speedAdvice}
            </div>
          </div>
        </>
      ) : (
        <div className="nav-main">
          <div className="nav-title">No more signals</div>
          <div className="nav-advice">Continue to destination</div>
        </div>
      )}
      <div className="nav-side">
        <div className="nav-speed">
          {vehicle.speedKmh}
          <small>km/h</small>
        </div>
        <div className="nav-left">{formatKm(remainingM)} left</div>
      </div>
    </div>
  );
}

export default function CorridorMap({
  navigateToken = 0,
  activeRoute,
  vehicles = [],
  signals = [],
  nextSignalId = null,
  showFacilities = true,
  showEmergency = true,
  highlightQuery = '',
  onSelectLoc,
  compact = false,
}) {
  const [mapMode, setMapMode] = useState('offline'); // 'offline' | 'osm' | 'satellite'
  const [tileError, setTileError] = useState(false);
  const leafletContainerRef = useRef(null);
  const leafletMapRef = useRef(null);
  const routeLayerRef = useRef(null);
  const markersLayerRef = useRef(null);
  const baseLayersRef = useRef([]);
  const fittedRouteKeyRef = useRef(null);
  const [road, setRoad] = useState(null); // { key, geom } real-road geometry for the active route
  const [follow, setFollow] = useState(false); // keep the map centred on the primary vehicle
  const [pendingFollow, setPendingFollow] = useState(false); // Start Drive: follow once the map is ready
  const followRef = useRef(false);
  followRef.current = follow || pendingFollow; // either way, don't re-frame the whole route
  const markerRefs = useRef({ vehicles: new Map(), signals: new Map() });
  const isOnline = mapMode !== 'offline';

  const waypoints = activeRoute?.waypoints || ROUTE_WAYPOINTS;
  const isDefaultCorridor = !activeRoute || activeRoute.id === 'CORRIDOR-01';
  const query = highlightQuery.trim().toLowerCase();
  // Stable identity for the route: data polls hand us a fresh array every 500 ms
  const routeKey = [
    activeRoute?.id,
    activeRoute?.from,
    activeRoute?.to,
    JSON.stringify(waypoints[0]?.latLng),
    JSON.stringify(waypoints[waypoints.length - 1]?.latLng),
  ].join('|');

  // Initialize / tear down Leaflet only while an online map (street or satellite) is shown
  useEffect(() => {
    if (!isOnline || !leafletContainerRef.current) return undefined;

    const map = L.map(leafletContainerRef.current, {
      center: [12.1, 78.6],
      zoom: 7,
      zoomControl: true,
    });

    map.attributionControl.addAttribution('Road routing &copy; OSRM / OpenStreetMap');
    routeLayerRef.current = L.layerGroup().addTo(map);
    markersLayerRef.current = L.layerGroup().addTo(map);
    leafletMapRef.current = map;

    return () => {
      map.remove();
      leafletMapRef.current = null;
      routeLayerRef.current = null;
      markersLayerRef.current = null;
      baseLayersRef.current = [];
      fittedRouteKeyRef.current = null;
      markerRefs.current = { vehicles: new Map(), signals: new Map() };
    };
  }, [isOnline]);

  // Dragging the map hands control back to the viewer, like Google Maps
  useEffect(() => {
    const map = leafletMapRef.current;
    if (!isOnline || !map) return undefined;
    const stopFollowing = () => setFollow(false);
    map.on('dragstart', stopFollowing);
    return () => map.off('dragstart', stopFollowing);
  }, [isOnline]);

  // Swap the base tiles (street ↔ satellite) without rebuilding the map or losing the view
  useEffect(() => {
    const map = leafletMapRef.current;
    if (!isOnline || !map) return;

    setTileError(false);
    baseLayersRef.current.forEach((layer) => layer.remove());
    // Tile layers always draw beneath the route and markers; zIndex stacks photo < roads < names
    baseLayersRef.current = (BASE_LAYERS[mapMode] || BASE_LAYERS.osm).map(({ url, options }, idx) => {
      const layer = L.tileLayer(url, { ...options, zIndex: idx + 1 });
      layer.on('tileerror', () => setTileError(true));
      return layer.addTo(map);
    });
  }, [isOnline, mapMode]);

  // Fetch the real-road shape for this route; straight lines remain the fallback
  useEffect(() => {
    if (!isOnline) return undefined;
    let cancelled = false;
    fetchRoadGeometry(roadRouteRequestPoints(activeRoute, waypoints)).then((geom) => {
      if (!cancelled) setRoad(geom ? { key: routeKey, geom } : null);
    });
    return () => {
      cancelled = true;
    };
  }, [isOnline, routeKey]);

  const roadGeom = road?.key === routeKey ? road.geom : null;
  const routeLenM = activeRoute?.totalLengthM || waypoints[waypoints.length - 1]?.distanceM || 1;
  const fractionOf = (distanceM) => Math.min(1, Math.max(0, distanceM / routeLenM));

  // Draw active route & traffic segments in Leaflet when activeRoute changes
  useEffect(() => {
    if (!isOnline || !leafletMapRef.current || !routeLayerRef.current) return;
    const map = leafletMapRef.current;
    const layer = routeLayerRef.current;
    layer.clearLayers();

    // Dark casing so the route stands out on satellite imagery
    L.polyline(roadGeom ? roadGeom.coords : waypoints.map((w) => w.latLng), {
      color: '#000',
      weight: 11,
      opacity: 0.45,
      interactive: false,
    }).addTo(layer);

    for (let i = 0; i < waypoints.length - 1; i++) {
      const a = waypoints[i];
      const b = waypoints[i + 1];
      const segColor = TRAFFIC_HEX[a.traffic || 'clear'] || '#38bdf8';
      const path = roadGeom
        ? sliceByFraction(roadGeom, fractionOf(a.distanceM), fractionOf(b.distanceM))
        : [a.latLng, b.latLng];
      L.polyline(path, {
        color: segColor,
        weight: 6,
        opacity: 0.9,
      })
        .bindTooltip(`${a.roadName} → ${b.roadName} (${(a.traffic || 'clear').toUpperCase()})`)
        .addTo(layer);
    }

    const startLatLng = roadGeom ? roadGeom.coords[0] : waypoints[0]?.latLng;
    const endLatLng = roadGeom ? roadGeom.coords[roadGeom.coords.length - 1] : waypoints[waypoints.length - 1]?.latLng;
    if (startLatLng) {
      L.circleMarker(startLatLng, {
        radius: 9,
        color: '#031524',
        fillColor: '#38bdf8',
        fillOpacity: 1,
      })
        .bindPopup(`<b>FROM:</b> ${activeRoute?.from || 'Start'}`)
        .addTo(layer);
    }
    if (endLatLng) {
      L.circleMarker(endLatLng, {
        radius: 9,
        color: '#031524',
        fillColor: '#22c55e',
        fillOpacity: 1,
      })
        .bindPopup(`<b>TO:</b> ${activeRoute?.to || 'Destination'}`)
        .addTo(layer);
    }

    // Frame the route only when it changes, so the viewer can zoom and pan freely
    // (re-framed once more when the road shape arrives, since it can bulge past the waypoints)
    const fitKey = `${routeKey}|${roadGeom ? 'road' : 'line'}`;
    if (waypoints.length >= 2 && fittedRouteKeyRef.current !== fitKey && !followRef.current) {
      fittedRouteKeyRef.current = fitKey;
      const bounds = L.latLngBounds(roadGeom ? roadGeom.coords : waypoints.map((w) => w.latLng));
      if (bounds.getNorthEast().distanceTo(bounds.getSouthWest()) < 500) {
        map.setView(bounds.getCenter(), 13); // degenerate route: avoid zooming to street level
      } else {
        // Zoomed out past the route itself so the surrounding area gives context
        map.fitBounds(bounds.pad(0.45), { padding: [20, 20] });
      }
    }
  }, [isOnline, routeKey, roadGeom]);

  // Update signal & vehicle markers in place (setLatLng) so CSS can glide them between
  // the 500 ms data updates instead of jumping; rebuilding them would reset the animation
  useEffect(() => {
    if (!isOnline || !markersLayerRef.current) return;
    const layer = markersLayerRef.current;
    const refs = markerRefs.current;

    const upsert = (store, id, latLng, html, opts) => {
      let entry = store.get(id);
      if (!entry) {
        const marker = L.marker(latLng, {
          ...opts,
          icon: L.divIcon({ className: 'lf-marker lf-glide', iconSize: [0, 0], html }),
        }).addTo(layer);
        entry = { marker, html };
        store.set(id, entry);
      } else {
        entry.marker.setLatLng(latLng);
        if (entry.html !== html) {
          const el = entry.marker.getElement()?.firstElementChild;
          if (el) el.outerHTML = html; // swap contents, keep the moving wrapper element
          entry.html = html;
        }
      }
      return entry.marker;
    };
    const setTip = (marker, text) =>
      marker.getTooltip() ? marker.setTooltipContent(text) : marker.bindTooltip(text);
    const prune = (store, liveIds) => {
      for (const [id, entry] of store) {
        if (!liveIds.has(id)) {
          entry.marker.remove();
          store.delete(id);
        }
      }
    };

    // Labelled markers so signals and vehicles are easy to tell apart on street/satellite
    const liveSignals = new Set();
    signals.forEach((s) => {
      const latLng = roadGeom ? pointAtFraction(roadGeom, fractionOf(s.distanceM)) : s.latLng;
      if (!latLng) return;
      liveSignals.add(s.junctionId);
      const hex = SIGNAL_HEX[s.color] || '#22c55e';
      const isNext = nextSignalId && s.junctionId === nextSignalId;
      upsert(
        refs.signals,
        s.junctionId,
        latLng,
        `<div class="lf-signal${isNext ? ' next' : ''}" style="--c:${hex}"><span class="lf-lamp"></span><span class="lf-tag">${isNext ? 'NEXT ' : ''}${s.junctionId} • ${s.remainingSec}s</span></div>`,
        { zIndexOffset: 100 }
      );
      setTip(refs.signals.get(s.junctionId).marker, `${s.junctionId} ${s.name}: ${s.color.toUpperCase()} (${s.remainingSec}s)`);
    });
    prune(refs.signals, liveSignals);

    const liveVehicles = new Set();
    let primaryLatLng = null;
    vehicles.forEach((v) => {
      const latLng = roadGeom ? pointAtFraction(roadGeom, v.progress) : v.position?.latLng;
      if (!latLng) return;
      liveVehicles.add(v.id);
      const color = v.isPrimary ? '#38bdf8' : v.isEmergency ? '#ef4444' : '#a78bfa';
      const status = v.waitingAtSignal ? 'STOP' : `${v.speedKmh}km/h`;
      // Heading along the road (or the straight segment) in the direction of travel
      const ahead = roadGeom
        ? pointAtFraction(roadGeom, v.progress + (v.direction >= 0 ? 0.002 : -0.002))
        : null;
      const heading = ahead ? bearingDeg(latLng, ahead) : 0;
      const mark = v.isPrimary
        ? `<span class="lf-arrow" style="transform: rotate(${Math.round(heading)}deg)"></span>`
        : '<span class="lf-dot"></span>';
      upsert(
        refs.vehicles,
        v.id,
        latLng,
        `<div class="lf-vehicle${v.isPrimary ? ' primary' : ''}" style="--c:${color}">${mark}<span class="lf-tag">${v.id} • ${status}</span></div>`,
        { zIndexOffset: v.isPrimary ? 1000 : 500 }
      );
      setTip(refs.vehicles.get(v.id).marker, `${v.callsign || v.id} (${v.speedKmh} km/h)`);
      if (v.isPrimary) primaryLatLng = latLng;
    });
    prune(refs.vehicles, liveVehicles);

    if (follow && primaryLatLng && leafletMapRef.current) {
      leafletMapRef.current.panTo(primaryLatLng, { animate: true, duration: 0.5, easeLinearity: 1 });
    }
  }, [isOnline, signals, vehicles, nextSignalId, roadGeom, follow]);

  // Start Drive: switch to the real map and, once it (and ideally the road shape) is
  // ready, zoom onto the vehicle and follow it
  useEffect(() => {
    if (!navigateToken) return;
    setFollow(false);
    setMapMode((m) => (m === 'offline' ? 'satellite' : m));
    setPendingFollow(true);
  }, [navigateToken]);

  useEffect(() => {
    if (!pendingFollow || !isOnline || !leafletMapRef.current) return undefined;
    const go = () => {
      setPendingFollow(false);
      // Leaflet drops a zoom requested mid-animation, so wait for any running zoom to end
      const map = leafletMapRef.current;
      if (map?._animatingZoom) map.once('zoomend', startFollowing);
      else startFollowing();
    };
    if (roadGeom) {
      go();
      return undefined;
    }
    const timer = setTimeout(go, 3500); // routing slow or offline: follow the straight-line route
    return () => clearTimeout(timer);
  }, [pendingFollow, isOnline, roadGeom]);

  function startFollowing() {
    const map = leafletMapRef.current;
    const primaryVehicle = vehicles.find((v) => v.isPrimary);
    if (!map || !primaryVehicle) return;
    const latLng = roadGeom
      ? pointAtFraction(roadGeom, primaryVehicle.progress)
      : primaryVehicle.position?.latLng;
    // Street level in the city, a little wider on highways so the next signal is in view
    const navZoom = routeLenM <= 10000 ? 16 : 14;
    if (latLng) map.setView(latLng, Math.max(map.getZoom(), navZoom));
    setFollow(true);
  }

  const routePointsAttr = waypoints.map((w) => `${w.svg.x},${w.svg.y}`).join(' ');
  const primary = vehicles.find((v) => v.isPrimary) || vehicles[0];
  const vehicleLabelY = placeVehicleLabels(vehicles, signals);
  const startWp = waypoints[0];
  const endWp = waypoints[waypoints.length - 1];

  return (
    <div>
      <div className="row-between" style={{ marginBottom: 10 }}>
        <div className="row-wrap">
          <span className="pill sim">
            <Layers size={13} />
            {mapMode === 'offline'
              ? 'Offline Simulated Route Map'
              : mapMode === 'satellite'
                ? 'Satellite (Esri) + Traffic Overlay'
                : 'Online OSM + Traffic Overlay'}
          </span>
          {primary && (
            <span className="pill">
              Segment: <strong>{primary.position?.roadName || 'Corridor'}</strong>
            </span>
          )}
        </div>
        <div className="row-wrap">
        {isOnline && (
          <button
            type="button"
            className={`btn btn-sm ${follow ? 'btn-primary' : ''}`}
            onClick={() => (follow ? setFollow(false) : startFollowing())}
            title="Keep the map centred on your vehicle"
          >
            <Navigation size={13} />
            {follow ? 'Following' : 'Follow'}
          </button>
        )}
        <div className="segmented" role="group" aria-label="Map view">
          {MAP_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              className={`seg-btn ${mapMode === m.id ? 'active' : ''}`}
              onClick={() => setMapMode(m.id)}
            >
              {m.id === 'satellite' ? <Satellite size={13} /> : m.id === 'osm' ? <Globe size={13} /> : null}
              {m.label}
            </button>
          ))}
        </div>
        </div>
      </div>

      {tileError && isOnline && (
        <div className="banner amber" style={{ marginBottom: 10 }}>
          <span>
            Online map tiles unreachable — switch back to the <strong>Offline Vector Map</strong> for
            zero-internet demo view.
          </span>
          <button type="button" className="btn btn-sm" onClick={() => setMapMode('offline')}>
            Use Offline Map
          </button>
        </div>
      )}

      <div className="map-frame">
        <NavPanel vehicle={vehicles.find((v) => v.isPrimary)} routeLenM={routeLenM} />
      <div className="map-shell">
        {isOnline ? (
          <div ref={leafletContainerRef} className="leaflet-box" />
        ) : (
          <svg
            viewBox="0 0 1000 540"
            className="map-svg"
            style={{ maxHeight: compact ? 310 : 420 }}
            role="img"
            aria-label="Exroute Vegatha Simulated Route & Traffic Map"
          >
            <defs>
              <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
                <path
                  d="M 40 0 L 0 0 0 40"
                  fill="none"
                  stroke="rgba(148,163,184,0.08)"
                  strokeWidth="1"
                />
              </pattern>
            </defs>

            <rect width="1000" height="540" fill="#0a0b0f" />
            <rect width="1000" height="540" fill="url(#grid)" />

            {/* Subtle block silhouettes */}
            <rect x="70" y="70" width="160" height="110" rx="14" fill="rgba(255,255,255,0.035)" />
            <rect x="290" y="90" width="170" height="90" rx="14" fill="rgba(255,255,255,0.035)" />
            <rect x="520" y="370" width="210" height="110" rx="14" fill="rgba(255,255,255,0.035)" />
            <rect x="770" y="300" width="160" height="140" rx="14" fill="rgba(255,255,255,0.035)" />

            {/* Road casing */}
            <polyline
              points={routePointsAttr}
              fill="none"
              stroke="#262a33"
              strokeWidth="26"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Traffic-coloured route segments (Clear=Green, Moderate=Amber, Heavy=Red) */}
            {waypoints.slice(0, -1).map((a, idx) => {
              const b = waypoints[idx + 1];
              const segHex = TRAFFIC_HEX[a.traffic || 'clear'] || '#38bdf8';
              return (
                <line
                  key={`${a.id}-${b.id}`}
                  x1={a.svg.x}
                  y1={a.svg.y}
                  x2={b.svg.x}
                  y2={b.svg.y}
                  stroke={segHex}
                  strokeWidth="8"
                  strokeLinecap="round"
                />
              );
            })}

            <polyline
              points={routePointsAttr}
              fill="none"
              stroke="rgba(255,255,255,0.45)"
              strokeWidth="2"
              strokeDasharray="10 12"
            />

            {/* Toll Plaza Marker at midpoint */}
            {waypoints[Math.floor(waypoints.length / 2)] && (
              <g
                transform={`translate(${waypoints[Math.floor(waypoints.length / 2)].svg.x}, ${waypoints[Math.floor(waypoints.length / 2)].svg.y})`}
              >
                <rect x="-48" y="-38" width="96" height="22" rx="6" fill="#111318" stroke="#f59e0b" />
                <text
                  x="0"
                  y="-23"
                  textAnchor="middle"
                  fill="#fcd34d"
                  fontSize="10"
                  fontWeight="700"
                >
                  TOLL ₹{activeRoute?.tollFeeInr || 45}
                </text>
              </g>
            )}

            {/* Facilities & Emergency pins on default corridor */}
            {isDefaultCorridor &&
              showFacilities &&
              FACILITIES.map((f) => {
                const match = query && f.name.toLowerCase().includes(query);
                const badgeColor =
                  f.category === 'parking' ? '#60a5fa' : f.category === 'ev' ? '#34d399' : '#fbbf24';
                const tag = f.category === 'parking' ? 'P' : f.category === 'ev' ? 'EV' : 'F';
                return (
                  <g key={f.id} transform={`translate(${f.svg.x}, ${f.svg.y})`}>
                    {match && <circle r="22" fill="rgba(56,189,248,0.28)" />}
                    <circle r="13" fill="#111318" stroke={badgeColor} strokeWidth="2.5" />
                    <text y="4" textAnchor="middle" fill={badgeColor} fontSize="10" fontWeight="800">
                      {tag}
                    </text>
                  </g>
                );
              })}

            {isDefaultCorridor &&
              showEmergency &&
              EMERGENCY_SERVICES.map((e) => {
                const match = query && e.name.toLowerCase().includes(query);
                const tag = e.type === 'police' ? 'POL' : e.type === 'fire' ? 'FIRE' : '108';
                return (
                  <g key={e.id} transform={`translate(${e.svg.x}, ${e.svg.y})`}>
                    {match && <circle r="22" fill="rgba(239,68,68,0.28)" />}
                    <rect
                      x="-18"
                      y="-11"
                      width="36"
                      height="22"
                      rx="6"
                      fill="#450a0a"
                      stroke="#f87171"
                      strokeWidth="1.5"
                    />
                    <text y="4" textAnchor="middle" fill="#fecaca" fontSize="9.5" fontWeight="800">
                      {tag}
                    </text>
                  </g>
                );
              })}

            {/* Start / End Pins (FROM -> TO or LOC-1 -> LOC-2) */}
            {isDefaultCorridor
              ? Object.values(LOCKED_LOCATIONS).map((loc) => {
                  const isSelected = primary?.activeLoc === loc.code;
                  return (
                    <g
                      key={loc.code}
                      transform={`translate(${loc.svg.x}, ${loc.svg.y})`}
                      style={{ cursor: onSelectLoc ? 'pointer' : 'default' }}
                      onClick={() => onSelectLoc && onSelectLoc(loc.code)}
                    >
                      <circle
                        r={isSelected ? 22 : 16}
                        fill={isSelected ? 'rgba(56,189,248,0.22)' : 'rgba(148,163,184,0.12)'}
                        stroke={isSelected ? '#38bdf8' : '#64748b'}
                        strokeWidth="2"
                      />
                      <rect x="-26" y="-36" width="52" height="20" rx="6" fill="#c81e24" />
                      <text y="-22" textAnchor="middle" fill="#fff" fontSize="11" fontWeight="800">
                        {loc.code}
                      </text>
                      <text y="33" textAnchor="middle" fill="#cbd5e1" fontSize="10.5" fontWeight="600">
                        {loc.name.split('(')[0].trim()}
                      </text>
                    </g>
                  );
                })
              : (
                <>
                  {startWp && (
                    <g transform={`translate(${startWp.svg.x}, ${startWp.svg.y})`}>
                      <circle r="18" fill="rgba(56,189,248,0.22)" stroke="#38bdf8" strokeWidth="2" />
                      <rect x="-46" y="-38" width="92" height="20" rx="6" fill="#c81e24" />
                      <text y="-24" textAnchor="middle" fill="#fff" fontSize="10.5" fontWeight="800">
                        FROM: {activeRoute?.from}
                      </text>
                    </g>
                  )}
                  {endWp && (
                    <g transform={`translate(${endWp.svg.x}, ${endWp.svg.y})`}>
                      <circle r="18" fill="rgba(34,197,94,0.22)" stroke="#22c55e" strokeWidth="2" />
                      <rect x="-46" y="-38" width="92" height="20" rx="6" fill="#15803d" />
                      <text y="-24" textAnchor="middle" fill="#fff" fontSize="10.5" fontWeight="800">
                        TO: {activeRoute?.to}
                      </text>
                    </g>
                  )}
                </>
              )}

            {/* Traffic Signal Junctions along active route */}
            {signals.map((sig) => {
              if (!sig.svg) return null;
              const hex = SIGNAL_HEX[sig.color] || '#22c55e';
              const match = query && sig.name.toLowerCase().includes(query);
              const isNext = nextSignalId && sig.junctionId === nextSignalId;
              return (
                <g key={sig.junctionId} transform={`translate(${sig.svg.x}, ${sig.svg.y})`}>
                  {isNext && (
                    <circle
                      r="25"
                      fill="none"
                      stroke="#38bdf8"
                      strokeWidth="2.5"
                      strokeDasharray="4 3"
                    />
                  )}
                  {match && <circle r="28" fill="rgba(250,204,21,0.25)" />}
                  <circle r="16" fill="rgba(17,19,24,0.92)" stroke={hex} strokeWidth="3" />
                  <circle r="6.5" fill={hex} />
                  <rect x="-36" y="21" width="72" height="19" rx="5" fill="#111318" stroke={isNext ? '#38bdf8' : hex} />
                  <text y="34" textAnchor="middle" fill="#f8fafc" fontSize="9.5" fontWeight="700">
                    {isNext ? `NEXT ${sig.remainingSec}s` : `${sig.junctionId} • ${sig.remainingSec}s`}
                  </text>
                </g>
              );
            })}

            {/* V2V Link Dashed Line */}
            {vehicles.length >= 2 && primary?.position?.svg && vehicles[1]?.position?.svg && (
              <line
                x1={primary.position.svg.x}
                y1={primary.position.svg.y}
                x2={vehicles[1].position.svg.x}
                y2={vehicles[1].position.svg.y}
                stroke="#a78bfa"
                strokeWidth="2"
                strokeDasharray="4 4"
                opacity="0.7"
              />
            )}

            {/* Moving Vehicles */}
            {vehicles.map((v) => {
              const pt = v.position?.svg;
              if (!pt) return null;
              const isPrimary = v.isPrimary;
              const fill = isPrimary
                ? '#38bdf8'
                : v.isEmergency
                  ? '#ef4444'
                  : v.safety?.overallLevel === 'red'
                    ? '#f97316'
                    : '#a78bfa';

              return (
                <g key={v.id} transform={`translate(${pt.x}, ${pt.y})`}>
                  {isPrimary && (
                    <circle
                      r="22"
                      fill="rgba(56,189,248,0.22)"
                      stroke="#38bdf8"
                      strokeWidth="1.5"
                    />
                  )}
                  {(() => {
                    // Leader line when the label had to be pushed away to avoid overlap
                    const ly = vehicleLabelY[v.id];
                    const home = isPrimary ? -35 : 14;
                    if (ly === undefined || ly === home) return null;
                    return (
                      <line
                        x1="0"
                        y1="0"
                        x2="0"
                        y2={ly < 0 ? ly + LABEL_H : ly}
                        stroke={fill}
                        strokeWidth="1"
                        opacity="0.8"
                      />
                    );
                  })()}
                  <circle r={isPrimary ? 11 : 8} fill={fill} stroke="#ffffff" strokeWidth="2.5" />
                  <rect
                    x="-42"
                    y={vehicleLabelY[v.id] ?? (isPrimary ? -35 : 14)}
                    width="84"
                    height="18"
                    rx="5"
                    fill="#0a0b0f"
                    stroke={fill}
                    strokeWidth="1"
                  />
                  <text
                    y={(vehicleLabelY[v.id] ?? (isPrimary ? -35 : 14)) + 13}
                    textAnchor="middle"
                    fill="#f8fafc"
                    fontSize="9.5"
                    fontWeight="700"
                  >
                    {v.id} • {v.speedKmh}km/h
                  </text>
                </g>
              );
            })}
          </svg>
        )}
      </div>

      </div>

      <div className="map-legend">
        <span>🟢 Clear Road</span>
        <span>🟡 Moderate Traffic</span>
        <span>🔴 Heavy Congestion</span>
        <span>🔵 Primary Vehicle</span>
        <span>🚦 Live Signal Timers</span>
      </div>
    </div>
  );
}
