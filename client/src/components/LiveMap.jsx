import React, { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Globe, Layers, LocateFixed, Map as MapIcon, Satellite } from 'lucide-react';
import CompassNeedle from './CompassNeedle.jsx';
import { formatAway } from './EmergencyAlertBanner.jsx';
import { fetchRouteGeometry, pointAtFraction, sliceByFraction } from '@shared/roadRoute.js';

// Vector street map from OpenFreeMap (OpenStreetMap data, free, no API key), recoloured
// below to read like Google Maps. MapLibre draws it with WebGL, so the map can turn with
// the car and tilt into the 3D driving view.
const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
const ESRI_IMAGERY =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

const ROUTE_HEX = { clear: '#1a73e8', moderate: '#f29900', heavy: '#d93025' };
const ANIM_MS = 520; // a little over the 500 ms data refresh, so the car never stalls
const NAV_PITCH = 55;

const MAP_MODES = [
  { id: 'osm', label: 'Default', Icon: Globe },
  { id: 'satellite', label: 'Satellite', Icon: Satellite },
  { id: 'offline', label: 'Offline', Icon: MapIcon },
];

// Google Maps' light palette, applied to the OpenFreeMap "liberty" layers by id.
// First match wins; 'hide' turns a layer off.
const TEXT = { 'text-color': '#5f6368', 'text-halo-color': '#ffffff', 'text-halo-width': 1.4 };
const GOOGLE_LOOK = [
  [/^(natural_earth|park_outline|building-3d|road_area_pattern|landuse_residential)$/, 'hide'],
  [/^background$/, { 'background-color': '#f1f3f4' }],
  [/^(park|landcover_wood|landcover_grass|landuse_pitch|landuse_track)$/, { 'fill-color': '#c8ebcd', 'fill-opacity': 1 }],
  [/^landcover_wetland$/, { 'fill-color': '#d5efdc' }],
  [/^landuse_hospital$/, { 'fill-color': '#fbe9e7' }],
  [/^landuse_(school|cemetery)$/, { 'fill-color': '#e8eaed' }],
  [/^landcover_sand$/, { 'fill-color': '#f5ecd2' }],
  [/^water$/, { 'fill-color': '#9fd3f2' }],
  [/^waterway_(tunnel|river|other)$/, { 'line-color': '#9fd3f2' }],
  [/^aeroway_fill$/, { 'fill-color': '#e8eaed' }],
  [/^building$/, { 'fill-color': '#e8eaed', 'fill-outline-color': '#d6d9dd' }],
  [/motorway(_link)?_casing$/, { 'line-color': '#e3a73c' }],
  [/motorway(_link)?$/, { 'line-color': '#fcd06b' }],
  [/trunk_primary_casing$/, { 'line-color': '#e6c36a' }],
  [/trunk_primary$/, { 'line-color': '#fde9a8' }],
  [/_casing$/, { 'line-color': '#d2d5d9' }],
  [/(secondary_tertiary|minor|street|link|service_track)$/, { 'line-color': '#ffffff' }],
  [/(major|transit)_rail(_hatching)?$/, { 'line-color': '#c4c7cc' }],
  [/^(water_name|waterway_line_label)/, { 'text-color': '#3f7cb8', 'text-halo-color': '#ffffff' }],
  [/^label_(city|city_capital|state|country)/, { ...TEXT, 'text-color': '#202124' }],
  [/^(label_|highway-name|airport)/, TEXT],
];

function applyGoogleLook(map) {
  for (const layer of map.getStyle().layers) {
    const rule = GOOGLE_LOOK.find(([re]) => re.test(layer.id));
    if (!rule) continue;
    try {
      if (rule[1] === 'hide') {
        map.setLayoutProperty(layer.id, 'visibility', 'none');
        continue;
      }
      for (const [prop, value] of Object.entries(rule[1])) {
        // Only properties that fit the layer's type (fill-* on fills, text-* on symbols...)
        if (prop.startsWith(`${layer.type}-`) || (layer.type === 'symbol' && prop.startsWith('text-'))) {
          map.setPaintProperty(layer.id, prop, value);
        }
      }
    } catch {
      // a layer the style no longer has
    }
  }
}

// Places on the map, Google Maps style: petrol, EV charging, parking, hospitals, police,
// restaurants and hotels, read straight from the map's own OpenStreetMap tiles (no extra
// requests). Ids match the category chips under the search bar.
export const PLACE_KINDS = {
  fuel: { label: 'Petrol', color: '#1a73e8', icon: 'fuel_11' },
  ev: { label: 'EV charging', color: '#0b8043', icon: 'fuel_11' },
  parking: { label: 'Parking', color: '#3367d6', icon: 'parking_11' },
  hospital: { label: 'Hospital', color: '#d93025', icon: 'hospital_11' },
  police: { label: 'Police', color: '#5f6368', icon: 'police_11' },
  food: { label: 'Restaurant', color: '#e8710a', icon: 'restaurant_11' },
  hotel: { label: 'Hotel', color: '#c2185b', icon: 'lodging_11' },
};
const PLACES_MIN_ZOOM = 14; // the map tiles carry places from zoom 14
const POI_CLASS = ['to-string', ['get', 'class']];
const PLACE_KIND = [
  'case',
  ['==', ['to-string', ['get', 'subclass']], 'charging_station'], 'ev',
  ['==', POI_CLASS, 'fuel'], 'fuel',
  ['==', POI_CLASS, 'parking'], 'parking',
  ['match', POI_CLASS, ['hospital', 'doctors'], true, false], 'hospital',
  ['==', POI_CLASS, 'police'], 'police',
  ['match', POI_CLASS, ['restaurant', 'fast_food', 'cafe'], true, false], 'food',
  ['==', POI_CLASS, 'lodging'], 'hotel',
  '',
];
const byKind = (field, fallback) => [
  'match',
  PLACE_KIND,
  ...Object.entries(PLACE_KINDS).flatMap(([id, k]) => [id, k[field]]),
  fallback,
];
// Only the picked kinds (several at once), or every kind when none is picked
const placesFilter = (kinds) =>
  kinds?.length ? ['match', PLACE_KIND, kinds, true, false] : ['!=', PLACE_KIND, ''];
const POI_NAME = ['coalesce', ['get', 'name_en'], ['get', 'name'], ''];

// PLACE_KIND, for a tapped feature
function placeKindOf({ class: cls, subclass }) {
  if (subclass === 'charging_station') return 'ev';
  if (cls === 'hospital' || cls === 'doctors') return 'hospital';
  if (cls === 'restaurant' || cls === 'fast_food' || cls === 'cafe') return 'food';
  if (cls === 'lodging') return 'hotel';
  return PLACE_KINDS[cls] ? cls : '';
}

const escapeHtml = (text) =>
  String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const ll = (p) => [p[1], p[0]]; // our [lat, lng] → MapLibre's [lng, lat]
const lineFeature = (coords, props = {}) => ({
  type: 'Feature',
  properties: props,
  geometry: { type: 'LineString', coordinates: coords.map(ll) },
});
const EMPTY = { type: 'FeatureCollection', features: [] };

/** Compass bearing in degrees from a to b ([lat, lng]); 0 = north, 90 = east. */
function bearingDeg(a, b) {
  const toRad = (d) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(b[1] - a[1])) * Math.cos(toRad(b[0]));
  const x =
    Math.cos(toRad(a[0])) * Math.sin(toRad(b[0])) -
    Math.sin(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.cos(toRad(b[1] - a[1]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Turns `from` part of the way towards `to`, the short way round. */
function easeAngle(from, to, k) {
  const d = ((to - from + 540) % 360) - 180;
  return (from + d * k + 360) % 360;
}

// Top-down blue car, as Google Maps shows while driving
const CAR_SVG = `<svg viewBox="0 0 40 64" width="36" height="58" aria-hidden="true">
  <rect x="4" y="2" width="32" height="60" rx="12" fill="#1a73e8" stroke="#fff" stroke-width="3"/>
  <rect x="8" y="5" width="6" height="3" rx="1.5" fill="#fff8c4"/><rect x="26" y="5" width="6" height="3" rx="1.5" fill="#fff8c4"/>
  <path d="M9 19 Q20 13 31 19 L29 28 Q20 25 11 28 Z" fill="#d2e3fc"/>
  <rect x="10.5" y="30" width="19" height="15" rx="4" fill="#1765cc"/>
  <path d="M11 47 Q20 49.5 29 47 L30 53 Q20 56 10 53 Z" fill="#d2e3fc"/>
</svg>`;

// Google's red destination pin
const PIN_SVG = `<svg viewBox="0 0 24 36" width="30" height="45" aria-hidden="true">
  <path d="M12 1C5.9 1 1 5.8 1 11.8c0 8.2 9.6 21.4 10.1 22a1.1 1.1 0 0 0 1.8 0C13.4 33.2 23 20 23 11.8 23 5.8 18.1 1 12 1z" fill="#ea4335" stroke="#b31412" stroke-width="1.2"/>
  <circle cx="12" cy="11.8" r="4" fill="#b31412"/>
</svg>`;

const HAZARD_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
  <path d="M12 3 2 20h20L12 3z" fill="none" stroke="#202124" stroke-width="2.2" stroke-linejoin="round"/>
  <path d="M12 10v4.5M12 17.2v.3" stroke="#202124" stroke-width="2.4" stroke-linecap="round"/>
</svg>`;

// White hospital cross, for cars rushing a patient to hospital
const CROSS_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
  <path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z" fill="#fff"/>
</svg>`;
// On your own car while your medical emergency is on
const MEDICAL_BADGE = `<span class="gm-medical-badge">${CROSS_SVG}</span>`;
// On your own car while your VIP movement is on
const VIP_BADGE = '<span class="gm-medical-badge gm-vip-badge">VIP</span>';

/**
 * The full-screen street / satellite map of the home screen, Google Maps style:
 * blue route over the road, the car gliding along it, and the turning, tilted
 * camera while navigating.
 */
export default function LiveMap({
  activeRoute,
  waypoints,
  routeKey,
  routeLenM,
  vehicles = [],
  signals = [],
  nextSignalId = null,
  hazardAlerts = [],
  emergencies = [], // live SOS pins (yours and other drivers') and medical cars (kind: 'medical')
  medicalMode = false, // this car is rushing a patient to hospital: a hospital badge rides on it
  vipMode = false, // this car is on a VIP movement: a purple badge rides on it
  hospitals = [], // during a medical emergency: the nearest hospitals, pinned to tap and go
  headingToHospital = null, // name of the hospital being driven to
  onHospitalGo, // (hospitalId) from a hospital pin's popup; resolves to { ok, message }
  hideRoute = false, // no trip planned yet: show the map without a route
  mapMode,
  onMapMode,
  navMode = false,
  headingUp = true,
  navigateToken = 0,
  recentreToken = 0,
  overviewToken = 0,
  fitBottomPx = 20,
  etaLabel = null,
  onFollowChange,
  onRoadGeometry,
  onBearingChange,
  gpsPosition = null,
  placeFilter = [], // PLACE_KINDS ids picked with the chips: only those places; none = all of them
  onPlaceDirections, // ({ name, kind, latLng }) from a place's popup
  onMapClick, // ([lat, lng]) a tap on the map itself, e.g. to choose a route's start
  focusSignal = null, // { id, token }: fly to that signal (the car keeps driving; Re-centre comes back)
}) {
  const boxRef = useRef(null);
  const mapRef = useRef(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tileError, setTileError] = useState(false);
  const [road, setRoad] = useState(null); // { key, geom }
  const [follow, setFollow] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [bearing, setBearing] = useState(0);
  const [tilted, setTilted] = useState(false);
  const [focusedId, setFocusedId] = useState(null); // signal just shown: highlighted with its name

  const markersRef = useRef({ vehicles: new Map(), signals: new Map(), hazards: new Map(), sos: new Map(), hospitals: new Map(), ends: [], eta: null });
  const animRef = useRef(new Map()); // vehicle id → { from, to, start, dir, fromLatLng, toLatLng, shown }
  const headingRef = useRef(0);
  const cameraBusyUntilRef = useRef(0);
  const touchingRef = useRef(false); // the viewer's finger (or mouse button) is on the map
  const fittedRef = useRef(null);
  const lastOverviewRef = useRef(0);

  const roadGeom = road?.key === routeKey ? road.geom : null;
  // The animation loop reads the latest props through this, not through stale closures
  const liveRef = useRef({});
  liveRef.current = { follow, navMode, headingUp, roadGeom, fitBottomPx, routeLenM, onPlaceDirections, onMapClick, onHospitalGo };
  const gpsKey = gpsPosition ? gpsPosition.join(',') : '';

  // ---------------- Map setup ----------------
  useEffect(() => {
    let map;
    try {
      map = new maplibregl.Map({
        container: boxRef.current,
        style: STYLE_URL,
        center: [78.6, 12.1],
        zoom: 6,
        maxPitch: 70,
        attributionControl: { compact: true },
      });
    } catch {
      setFailed(true); // no WebGL
      return undefined;
    }
    mapRef.current = map;

    map.on('load', () => {
      applyGoogleLook(map);
      const firstSymbol = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
      const firstRoad = map.getStyle().layers.find((l) => l['source-layer'] === 'transportation')?.id;

      // Satellite: photo imagery slotted under the roads and names (Google's hybrid view)
      map.addSource('imagery', {
        type: 'raster',
        tiles: [ESRI_IMAGERY],
        tileSize: 256,
        maxzoom: 19,
        attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics',
      });
      map.addLayer({ id: 'imagery', type: 'raster', source: 'imagery', layout: { visibility: 'none' } }, firstRoad);

      map.addSource('route', { type: 'geojson', data: EMPTY });
      map.addSource('travelled', { type: 'geojson', data: EMPTY });
      const width = (base) => ['interpolate', ['exponential', 1.5], ['zoom'], 8, base * 0.5, 13, base, 18, base * 2.6];
      map.addLayer(
        {
          id: 'route-casing',
          type: 'line',
          source: 'route',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': '#1558b0', 'line-width': width(9) },
        },
        firstSymbol
      );
      map.addLayer(
        {
          id: 'route-line',
          type: 'line',
          source: 'route',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': ['get', 'color'], 'line-width': width(6) },
        },
        firstSymbol
      );
      map.addLayer(
        {
          id: 'route-travelled',
          type: 'line',
          source: 'travelled',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': '#a8adb3', 'line-width': width(6) },
        },
        firstSymbol
      );
      addPlaceLayers(map, firstSymbol);
      setReady(true);
    });

    map.on('error', (e) => {
      // A missing tile now and then is normal; the style or a whole source failing is not
      if (!map.isStyleLoaded() || e?.sourceId === 'openmaptiles') setTileError(true);
    });
    const userMoved = (e) => {
      if (e.originalEvent) setFollow(false);
    };
    map.on('dragstart', userMoved);
    map.on('click', (e) => {
      if (map.getLayer('places-dot') && map.queryRenderedFeatures(e.point, { layers: ['places-dot'] }).length) return;
      liveRef.current.onMapClick?.([e.lngLat.lat, e.lngLat.lng]);
    });
    // A finger or mouse on the map: hold the camera still, else following the moving car
    // re-centres it every frame and cancels the drag before it starts
    const box = map.getCanvasContainer();
    const touchDown = () => {
      touchingRef.current = true;
    };
    const touchUp = (e) => {
      if (!e.touches?.length) touchingRef.current = false;
    };
    box.addEventListener('touchstart', touchDown, { passive: true });
    box.addEventListener('touchend', touchUp);
    box.addEventListener('touchcancel', touchUp);
    box.addEventListener('mousedown', touchDown);
    window.addEventListener('mouseup', touchUp);
    let lastBearing = 0;
    map.on('rotate', () => {
      const b = map.getBearing();
      if (Math.abs(b - lastBearing) > 2) {
        lastBearing = b;
        setBearing(b);
      }
    });
    map.on('pitchend', () => setTilted(map.getPitch() > 5));

    const resizeObserver = new ResizeObserver(() => map.resize());
    resizeObserver.observe(boxRef.current);

    return () => {
      resizeObserver.disconnect();
      window.removeEventListener('mouseup', touchUp);
      map.remove();
      mapRef.current = null;
      markersRef.current = { vehicles: new Map(), signals: new Map(), hazards: new Map(), sos: new Map(), hospitals: new Map(), ends: [], eta: null };
      animRef.current = new Map();
    };
  }, []);

  // Places: a white dot ringed in the kind's colour with its icon, and the name from street level
  function addPlaceLayers(map, beforeId) {
    // The style's own POI labels would draw these places a second time
    for (const id of ['poi_r1', 'poi_r7', 'poi_r20']) {
      if (map.getLayer(id)) map.setFilter(id, ['all', map.getFilter(id), ['==', PLACE_KIND, '']]);
    }
    const common = { source: 'openmaptiles', 'source-layer': 'poi', minzoom: PLACES_MIN_ZOOM, filter: placesFilter(null) };
    map.addLayer(
      {
        ...common,
        id: 'places-dot',
        type: 'circle',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], PLACES_MIN_ZOOM, 7, 17, 11],
          'circle-color': '#ffffff',
          'circle-stroke-color': byKind('color', '#5f6368'),
          'circle-stroke-width': 2.5,
        },
      },
      beforeId
    );
    map.addLayer({
      ...common,
      id: 'places-icon',
      type: 'symbol',
      layout: {
        'icon-image': byKind('icon', 'fuel_11'),
        'icon-size': ['interpolate', ['linear'], ['zoom'], PLACES_MIN_ZOOM, 0.75, 17, 1],
        'icon-allow-overlap': true,
        'text-field': ['step', ['zoom'], '', 15.5, POI_NAME],
        'text-font': ['Noto Sans Regular'],
        'text-size': 12,
        'text-anchor': 'top',
        'text-offset': [0, 1],
        'text-max-width': 9,
        'text-optional': true,
      },
      paint: {
        'text-color': byKind('color', '#5f6368'),
        'text-halo-color': '#ffffff',
        'text-halo-width': 1.4,
      },
    });

    const openPlace = (e) => {
      const f = e.features?.[0];
      if (!f) return;
      const [lng, lat] = f.geometry.coordinates;
      const kind = placeKindOf(f.properties);
      const name = f.properties.name_en || f.properties.name || PLACE_KINDS[kind]?.label || 'Place';
      const box = document.createElement('div');
      box.className = 'gm-place-popup';
      const title = document.createElement('div');
      title.className = 'gm-place-name';
      title.textContent = name; // map data: plain text, never HTML
      const sub = document.createElement('div');
      sub.className = 'gm-place-kind';
      sub.textContent = PLACE_KINDS[kind]?.label || '';
      sub.style.color = PLACE_KINDS[kind]?.color || '';
      const go = document.createElement('button');
      go.type = 'button';
      go.className = 'gm-place-go';
      go.textContent = 'Directions';
      box.append(title, sub, go);
      const popup = new maplibregl.Popup({ offset: 14, closeButton: true, maxWidth: '240px' })
        .setLngLat([lng, lat])
        .setDOMContent(box)
        .addTo(map);
      go.onclick = () => {
        popup.remove();
        liveRef.current.onPlaceDirections?.({ name, kind, latLng: [lat, lng] });
      };
    };
    // The dot sits under the icon, so it alone takes the tap (else two popups open)
    map.on('click', 'places-dot', openPlace);
    map.on('mouseenter', 'places-dot', () => {
      map.getCanvas().style.cursor = 'pointer';
    });
    map.on('mouseleave', 'places-dot', () => {
      map.getCanvas().style.cursor = '';
    });
  }

  // Category chips: only the picked kinds of place, zoomed in close enough for them to show
  const placeKey = placeFilter.join(',');
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    map.setFilter('places-dot', placesFilter(placeFilter));
    map.setFilter('places-icon', placesFilter(placeFilter));
    if (placeFilter.length && map.getZoom() < PLACES_MIN_ZOOM + 0.5) {
      setFollow(false);
      const centre = gpsPosition || primaryPosition();
      map.easeTo({ center: centre ? ll(centre) : map.getCenter(), zoom: 15, duration: 900 });
    }
  }, [ready, placeKey]);

  useEffect(() => {
    onBearingChange?.(bearing);
  }, [bearing]);

  useEffect(() => {
    onFollowChange?.(follow);
  }, [follow]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    map.setLayoutProperty('imagery', 'visibility', mapMode === 'satellite' ? 'visible' : 'none');
  }, [ready, mapMode]);

  // ---------------- Road shape ----------------
  useEffect(() => {
    let cancelled = false;
    fetchRouteGeometry(activeRoute, waypoints).then((geom) => {
      if (!cancelled) setRoad(geom ? { key: routeKey, geom } : null);
    });
    return () => {
      cancelled = true;
    };
  }, [routeKey]);

  useEffect(() => {
    onRoadGeometry?.(roadGeom);
  }, [roadGeom]);

  // ---------------- Camera ----------------
  function routeBounds() {
    const pts = roadGeom ? roadGeom.coords : waypoints.map((w) => w.latLng);
    if (pts.length < 2) return null;
    const b = new maplibregl.LngLatBounds();
    pts.forEach((p) => b.extend(ll(p)));
    return b;
  }

  function showWholeRoute(animate = true) {
    const map = mapRef.current;
    const bounds = routeBounds();
    if (!map || !bounds) return;
    const box = map.getContainer();
    const bottom = Math.min(liveRef.current.fitBottomPx, box.clientHeight * 0.6);
    map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
    map.fitBounds(bounds, {
      padding: { top: navMode ? 170 : 120, bottom: bottom + 30, left: 40, right: 70 },
      bearing: 0,
      pitch: 0,
      maxZoom: 15.5,
      duration: animate ? 800 : 0,
    });
  }

  function primaryPosition() {
    const primary = vehicles.find((v) => v.isPrimary);
    if (!primary) return null;
    const shown = animRef.current.get(primary.id)?.shown;
    if (shown) return shown;
    return roadGeom ? pointAtFraction(roadGeom, primary.progress) : primary.position?.latLng;
  }

  /** Zoom onto the car and keep it there: tilted and heading-up while navigating. */
  function startFollowing() {
    const map = mapRef.current;
    const pos = primaryPosition();
    if (!map || !pos) return;
    const { navMode: nav, headingUp: up, fitBottomPx: bottomPx, routeLenM: lenM } = liveRef.current;
    const h = map.getContainer().clientHeight;
    const padding = nav
      ? { top: Math.round(h * 0.45), bottom: 110, left: 0, right: 0 } // car low on screen, road ahead in view
      : { top: 0, bottom: Math.min(bottomPx, h * 0.6), left: 0, right: 0 };
    cameraBusyUntilRef.current = performance.now() + 1100;
    map.easeTo({
      center: ll(pos),
      zoom: nav ? (lenM <= 10000 ? 17.3 : 16.4) : Math.max(map.getZoom(), 15),
      pitch: nav && up ? NAV_PITCH : 0,
      bearing: nav && up ? headingRef.current : 0,
      padding,
      duration: 1000,
    });
    setFollow(true);
  }

  // Start / Resume: wait a moment for the road shape so the car starts on the road
  useEffect(() => {
    if (!navigateToken || !ready) return undefined;
    const timer = setTimeout(startFollowing, roadGeom ? 50 : 1200);
    return () => clearTimeout(timer);
  }, [navigateToken, ready]);

  useEffect(() => {
    if (recentreToken && ready) startFollowing();
  }, [recentreToken]);

  // North-up ↔ heading-up while driving
  useEffect(() => {
    if (ready && follow && navMode) startFollowing();
  }, [headingUp]);

  useEffect(() => {
    if (!ready || !overviewToken) return;
    const asked = overviewToken !== lastOverviewRef.current;
    lastOverviewRef.current = overviewToken;
    if (!asked && follow) return; // the road shape arriving never pulls the view off the car
    setFollow(false);
    showWholeRoute();
  }, [ready, overviewToken, roadGeom]);

  // ---------------- Route line, ends and ETA bubble ----------------
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const refs = markersRef.current;
    if (hideRoute) {
      map.getSource('route').setData(EMPTY);
      refs.ends.forEach((m) => m.remove());
      refs.ends = [];
      fittedRef.current = null; // frame the route when one is planned
      return;
    }
    const features = [];
    for (let i = 0; i < waypoints.length - 1; i++) {
      const a = waypoints[i];
      const b = waypoints[i + 1];
      const path = roadGeom
        ? sliceByFraction(roadGeom, Math.min(1, a.distanceM / routeLenM), Math.min(1, b.distanceM / routeLenM))
        : [a.latLng, b.latLng];
      features.push(lineFeature(path, { color: ROUTE_HEX[a.traffic] || ROUTE_HEX.clear }));
    }
    map.getSource('route').setData({ type: 'FeatureCollection', features });

    refs.ends.forEach((m) => m.remove());
    const start = roadGeom ? roadGeom.coords[0] : waypoints[0]?.latLng;
    const end = roadGeom ? roadGeom.coords[roadGeom.coords.length - 1] : waypoints[waypoints.length - 1]?.latLng;
    refs.ends = [];
    if (start) {
      const el = document.createElement('div');
      el.className = 'gm-start';
      el.title = activeRoute?.from || 'Start';
      refs.ends.push(new maplibregl.Marker({ element: el }).setLngLat(ll(start)).addTo(map));
    }
    if (end) {
      const el = document.createElement('div');
      el.className = 'gm-pin';
      el.innerHTML = PIN_SVG;
      el.title = activeRoute?.to || 'Destination';
      refs.ends.push(new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(ll(end)).addTo(map));
    }

    // Frame a new route once (and again when its real road shape arrives)
    const fitKey = `${routeKey}|${roadGeom ? 'road' : 'line'}`;
    if (fittedRef.current !== fitKey && !liveRef.current.follow) {
      const first = fittedRef.current === null;
      fittedRef.current = fitKey;
      showWholeRoute(!first);
    }
  }, [ready, routeKey, roadGeom, hideRoute]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const refs = markersRef.current;
    refs.eta?.remove();
    refs.eta = null;
    if (!etaLabel) return;
    const spot = roadGeom ? pointAtFraction(roadGeom, 0.45) : waypoints[Math.floor(waypoints.length / 2)]?.latLng;
    if (!spot) return;
    const el = document.createElement('div');
    el.className = 'gm-eta';
    el.textContent = etaLabel;
    refs.eta = new maplibregl.Marker({ element: el, anchor: 'bottom-left' }).setLngLat(ll(spot)).addTo(map);
  }, [ready, etaLabel, routeKey, roadGeom]);

  // ---------------- Vehicles: set targets; the loop below glides them ----------------
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const refs = markersRef.current;
    const anim = animRef.current;
    const now = performance.now();
    const live = new Set();

    vehicles.forEach((v) => {
      live.add(v.id);
      const kind = v.isPrimary ? (navMode ? 'car' : 'me') : v.isEmergency ? 'sos' : 'other';
      let entry = refs.vehicles.get(v.id);
      if (!entry || entry.kind !== kind) {
        entry?.marker.remove();
        const el = document.createElement('div');
        el.className = `gm-veh gm-${kind}`;
        el.innerHTML =
          kind === 'car' ? CAR_SVG : kind === 'me' ? '<span class="gm-beam"></span><span class="gm-dot"></span>' : '<span class="gm-small"></span>';
        const onMap = v.isPrimary ? 'map' : 'viewport';
        const marker = new maplibregl.Marker({ element: el, rotationAlignment: onMap, pitchAlignment: onMap });
        const start = anim.get(v.id)?.shown || (roadGeom ? pointAtFraction(roadGeom, v.progress) : v.position?.latLng);
        if (start) marker.setLngLat(ll(start));
        else marker.setLngLat([0, 0]);
        marker.addTo(map);
        entry = { marker, el, kind, primary: v.isPrimary };
        refs.vehicles.set(v.id, entry);
      }
      entry.el.title = `${v.callsign || v.id} • ${v.waitingAtSignal ? 'stopped' : `${v.speedKmh} km/h`}`;
      if (v.isPrimary) {
        const badge = entry.el.querySelector('.gm-medical-badge:not(.gm-vip-badge)');
        if (medicalMode && !badge) entry.el.insertAdjacentHTML('beforeend', MEDICAL_BADGE);
        if (!medicalMode && badge) badge.remove();
        const vipBadge = entry.el.querySelector('.gm-vip-badge');
        if (vipMode && !vipBadge) entry.el.insertAdjacentHTML('beforeend', VIP_BADGE);
        if (!vipMode && vipBadge) vipBadge.remove();
      }

      const prev = anim.get(v.id);
      let from = v.progress;
      if (prev && roadGeom) {
        const t = Math.min(1, (now - prev.start) / ANIM_MS);
        from = prev.from + (prev.to - prev.from) * t;
        if (Math.abs(v.progress - from) > 0.25) from = v.progress; // a jump (new route, demo shortcut)
      }
      const offRoad = v.isPrimary && gpsPosition;
      anim.set(v.id, {
        from,
        to: v.progress,
        start: now,
        dir: (v.direction ?? 1) >= 0 ? 1 : -1,
        fromLatLng: prev?.shown || v.position?.latLng,
        toLatLng: offRoad ? gpsPosition : v.position?.latLng,
        raw: Boolean(offRoad),
        shown: prev?.shown,
      });

      // Road behind the car turns grey
      if (v.isPrimary) {
        const forward = (v.direction ?? 1) >= 0;
        map.getSource('travelled').setData(
          roadGeom && v.progress > 0 && v.progress < 1
            ? lineFeature(sliceByFraction(roadGeom, forward ? 0 : v.progress, forward ? v.progress : 1))
            : EMPTY
        );
      }
    });
    for (const [id, entry] of refs.vehicles) {
      if (!live.has(id)) {
        entry.marker.remove();
        refs.vehicles.delete(id);
        anim.delete(id);
      }
    }
  }, [ready, vehicles, roadGeom, navMode, gpsKey, medicalMode, vipMode]);

  // 60 fps: move cars smoothly along the road and keep the camera on yours
  useEffect(() => {
    if (!ready) return undefined;
    let raf;
    const tick = (now) => {
      raf = requestAnimationFrame(tick);
      const map = mapRef.current;
      if (!map) return;
      const { roadGeom: geom, follow: following, navMode: nav, headingUp: up } = liveRef.current;
      let primaryPos = null;

      for (const [id, a] of animRef.current) {
        const entry = markersRef.current.vehicles.get(id);
        if (!entry) continue;
        const t = Math.min(1, (now - a.start) / ANIM_MS);
        let pos = null;
        let heading = null;
        if (geom && !a.raw) {
          const p = a.from + (a.to - a.from) * t;
          pos = pointAtFraction(geom, p);
          const ahead = pointAtFraction(geom, p + a.dir * (25 / geom.lengthM));
          if (ahead[0] !== pos[0] || ahead[1] !== pos[1]) heading = bearingDeg(pos, ahead);
        } else if (a.toLatLng) {
          const f = a.fromLatLng || a.toLatLng;
          pos = [f[0] + (a.toLatLng[0] - f[0]) * t, f[1] + (a.toLatLng[1] - f[1]) * t];
          if (f[0] !== a.toLatLng[0] || f[1] !== a.toLatLng[1]) heading = bearingDeg(f, a.toLatLng);
        }
        if (!pos) continue;
        if (!a.shown || a.shown[0] !== pos[0] || a.shown[1] !== pos[1]) entry.marker.setLngLat(ll(pos));
        a.shown = pos;
        if (entry.primary) {
          if (heading !== null) headingRef.current = easeAngle(headingRef.current, heading, 0.18);
          entry.marker.setRotation(headingRef.current);
          primaryPos = pos;
        }
      }

      if (following && primaryPos && now > cameraBusyUntilRef.current && !touchingRef.current && !map.isMoving()) {
        const targetBearing = nav && up ? headingRef.current : 0;
        const c = map.getCenter();
        const moved = Math.abs(c.lng - primaryPos[1]) + Math.abs(c.lat - primaryPos[0]) > 1e-7;
        if (moved || Math.abs(((map.getBearing() - targetBearing + 540) % 360) - 180) > 0.3) {
          map.jumpTo({ center: ll(primaryPos), bearing: targetBearing });
        }
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [ready]);

  // ---------------- Signals and hazards ----------------
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const store = markersRef.current.signals;
    const live = new Set();
    signals.forEach((s) => {
      const latLng = roadGeom ? pointAtFraction(roadGeom, Math.min(1, s.distanceM / routeLenM)) : s.latLng;
      if (!latLng) return;
      live.add(s.junctionId);
      const isNext = s.junctionId === nextSignalId;
      const focused = s.junctionId === focusedId;
      // Green wave: each labelled signal shows its distance and speed ("1.2 km · 42 km/h");
      // otherwise the next one shows its countdown
      const tag = s.label !== undefined ? s.label : isNext || focused ? `${s.remainingSec}s` : '';
      const html = `<span class="gm-lamp"></span>${tag ? `<span class="gm-sig-t">${escapeHtml(tag)}</span>` : ''}${
        focused ? `<span class="gm-sig-name">${escapeHtml(s.name)}</span>` : ''
      }`;
      let entry = store.get(s.junctionId);
      if (!entry) {
        // MapLibre puts its own classes on the marker element, so styling goes on a child
        const holder = document.createElement('div');
        const el = document.createElement('div');
        holder.appendChild(el);
        entry = { el, marker: new maplibregl.Marker({ element: holder }).setLngLat(ll(latLng)).addTo(map), html: '' };
        store.set(s.junctionId, entry);
      } else {
        entry.marker.setLngLat(ll(latLng));
      }
      entry.el.className = `gm-signal c-${s.color}${isNext ? ' next' : ''}${focused ? ' focused' : ''}`;
      if (entry.html !== html) {
        entry.el.innerHTML = html;
        entry.html = html;
      }
      entry.el.title = s.label !== undefined ? `${s.name}: ${s.label || "passed"}` : `${s.name}: ${s.color} for ${s.remainingSec}s`;
    });
    for (const [id, entry] of store) {
      if (!live.has(id)) {
        entry.marker.remove();
        store.delete(id);
      }
    }
  }, [ready, signals, nextSignalId, roadGeom, focusedId]);

  // A signal picked in the navigation list: look at it and its surroundings, top-down
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !focusSignal) return undefined;
    const s = signals.find((sig) => sig.junctionId === focusSignal.id);
    const latLng = s && (roadGeom ? pointAtFraction(roadGeom, Math.min(1, s.distanceM / routeLenM)) : s.latLng);
    if (!latLng) return undefined;
    setFollow(false); // the car drives on; Re-centre brings the camera back
    cameraBusyUntilRef.current = performance.now() + 1200;
    const h = map.getContainer().clientHeight;
    map.easeTo({
      center: ll(latLng),
      zoom: 17,
      pitch: 0,
      bearing: 0,
      padding: { top: Math.min(190, h * 0.3), bottom: 120, left: 0, right: 0 },
      duration: 1000,
    });
    setFocusedId(s.junctionId);
    const timer = setTimeout(() => setFocusedId(null), 10000);
    return () => clearTimeout(timer);
  }, [ready, focusSignal?.token]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const store = markersRef.current.hazards;
    const live = new Set();
    hazardAlerts.forEach((h) => {
      if (!h.latLng) return;
      live.add(h.hazardId);
      if (store.has(h.hazardId)) return;
      const el = document.createElement('div');
      el.className = 'gm-hazard';
      el.innerHTML = HAZARD_SVG;
      el.title = `${h.place}: ${h.message} (from ${h.from})`; // plain text, never HTML
      store.set(h.hazardId, { marker: new maplibregl.Marker({ element: el }).setLngLat(ll(h.latLng)).addTo(map) });
    });
    for (const [id, entry] of store) {
      if (!live.has(id)) {
        entry.marker.remove();
        store.delete(id);
      }
    }
  }, [ready, hazardAlerts]);

  // Medical emergency on: the nearest hospitals as red pins; tap one, then Go to drive there
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const store = markersRef.current.hospitals;
    const live = new Set();
    hospitals.forEach((h, i) => {
      if (!h.latLng) return;
      live.add(h.id);
      const current = headingToHospital === h.name;
      let entry = store.get(h.id);
      if (!entry) {
        const el = document.createElement('div');
        el.className = 'gm-hospital';
        el.innerHTML = `<span class="gm-hospital-pin">${CROSS_SVG}</span>`;
        const box = document.createElement('div');
        box.className = 'gm-place-popup';
        const title = document.createElement('div');
        title.className = 'gm-place-name';
        const sub = document.createElement('div');
        sub.className = 'gm-place-kind';
        const go = document.createElement('button');
        go.type = 'button';
        go.className = 'gm-place-go gm-hospital-go';
        const note = document.createElement('div');
        note.className = 'gm-hospital-note';
        box.append(title, sub, go, note);
        const popup = new maplibregl.Popup({ offset: 18, closeButton: true, maxWidth: '240px' }).setDOMContent(box);
        const marker = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(ll(h.latLng)).setPopup(popup).addTo(map);
        entry = { el, marker, popup, title, sub, go, note };
        go.onclick = async () => {
          go.disabled = true;
          go.textContent = 'Planning route…';
          note.textContent = '';
          try {
            const res = await liveRef.current.onHospitalGo?.(entry.id);
            if (res?.ok === false) note.textContent = res.message || 'Could not plan a route there.';
            else popup.remove();
          } catch {
            note.textContent = 'Going there needs the live server connection.';
          } finally {
            go.disabled = false;
            go.textContent = entry.goLabel;
          }
        };
        store.set(h.id, entry);
      }
      entry.id = h.id;
      // Map data: plain text, never HTML
      entry.title.textContent = h.name;
      const tag = current ? ' • driving here' : i === 0 && !headingToHospital ? ' • nearest' : '';
      entry.sub.textContent = `${h.distanceKm} km away${h.area ? ` • ${h.area}` : ''}${tag}`;
      entry.goLabel = 'Go — fastest route';
      if (!entry.go.disabled) entry.go.textContent = entry.goLabel; // not mid-request (polls run every 500 ms)
      entry.go.hidden = current;
      entry.el.classList.toggle('current', current);
      entry.el.classList.toggle('nearest', i === 0);
      entry.el.title = h.name;
    });
    for (const [id, entry] of store) {
      if (!live.has(id)) {
        entry.marker.remove();
        store.delete(id);
      }
    }
  }, [ready, hospitals, headingToHospital]);

  // Other drivers who pressed SOS: a pulsing red pin; tap it for who, why and how far.
  // Cars rushing a patient to hospital: a pulsing hospital cross that moves with them.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const store = markersRef.current.sos;
    const live = new Set();
    emergencies.forEach((e) => {
      if (!e.latLng) return;
      live.add(e.id);
      const away = e.distanceKm != null ? ` • ${formatAway(e.distanceKm)}` : '';
      const medical = e.kind === 'medical';
      const vip = e.kind === 'vip';
      let entry = store.get(e.id);
      if (!entry) {
        const holder = document.createElement('div');
        const el = document.createElement('div');
        el.className = medical ? 'gm-sos gm-medical' : vip ? 'gm-sos gm-vip' : 'gm-sos';
        el.innerHTML = `<span class="gm-sos-ring"></span><span class="gm-sos-dot">${medical ? CROSS_SVG : vip ? 'VIP' : 'SOS'}</span>`;
        holder.appendChild(el);
        const popupText = document.createElement('div');
        popupText.className = 'gm-sos-popup';
        const popup = new maplibregl.Popup({ offset: 22, closeButton: false }).setDOMContent(popupText);
        entry = {
          el,
          popupText,
          marker: new maplibregl.Marker({ element: holder }).setLngLat(ll(e.latLng)).setPopup(popup).addTo(map),
        };
        store.set(e.id, entry);
      } else {
        entry.marker.setLngLat(ll(e.latLng));
      }
      // Driver-supplied text: set as plain text, never HTML
      const lines = vip
        ? [`VIP movement${away}`, `An important person is travelling with ${e.from}`, 'Expect the road to be cleared']
        : medical
        ? [`Medical emergency${away}`, `${e.from} is taking a patient to ${e.hospital || 'hospital'}`, 'Please give way']
        : e.mine
          ? ['Your SOS — drivers nearby can see this', `“${e.reason}”`]
          : [`SOS: ${e.from} needs help${away}`, `“${e.reason}”`];
      if (e.responding) lines.push('You are on the way');
      const text = lines.join('\n');
      if (entry.popupText.textContent !== text) entry.popupText.textContent = text;
      entry.el.title = text;
    });
    for (const [id, entry] of store) {
      if (!live.has(id)) {
        entry.marker.remove();
        store.delete(id);
      }
    }
  }, [ready, emergencies]);

  // ---------------- Controls ----------------
  function resetNorth() {
    const map = mapRef.current;
    if (!map) return;
    setFollow(false);
    map.easeTo({ bearing: 0, pitch: 0, duration: 500 });
  }

  if (failed) {
    return (
      <div className="gm-failed">
        <p>This device can't draw the 3D map.</p>
        <button type="button" className="btn btn-primary" onClick={() => onMapMode('offline')}>
          Use offline map
        </button>
      </div>
    );
  }

  return (
    <div className="gm-wrap">
      <div ref={boxRef} className="gm-map" />

      {!navMode && (
        <div className="map-fabs">
          <button
            type="button"
            className={`map-fab ${layersOpen ? 'active' : ''}`}
            onClick={() => setLayersOpen((o) => !o)}
            aria-label="Map type"
            title="Map type"
          >
            <Layers size={20} />
          </button>
          {layersOpen && (
            <div className="map-layers-menu">
              {MAP_MODES.map(({ id, label, Icon }) => (
                <button
                  key={id}
                  type="button"
                  className={`seg-btn ${mapMode === id ? 'active' : ''}`}
                  onClick={() => {
                    onMapMode(id);
                    setLayersOpen(false);
                  }}
                >
                  <Icon size={13} />
                  {label}
                </button>
              ))}
            </div>
          )}
          {(Math.abs(bearing) > 2 || tilted) && (
            <button type="button" className="map-fab" onClick={resetNorth} aria-label="Point north" title="Point north">
              <CompassNeedle bearing={bearing} />
            </button>
          )}
          <button
            type="button"
            className={`map-fab gm-locate ${follow ? 'active' : ''}`}
            onClick={startFollowing}
            aria-label="Show my car"
            title="Show my car"
          >
            <LocateFixed size={22} />
          </button>
        </div>
      )}

      {tileError && (
        <div className="banner amber map-tile-warning">
          <span>Online map unreachable — the offline map works without internet.</span>
          <button type="button" className="btn btn-sm" onClick={() => onMapMode('offline')}>
            Use offline map
          </button>
        </div>
      )}
    </div>
  );
}
