// Real-road shape and length for a route, from the public OSRM demo server
// (OpenStreetMap data, no API key). Shared by the server, the offline browser
// simulation and the map, so all three agree on the same road distance.
// The map places vehicles and signals at their progress fraction along the road.

import { readLookup, writeLookup } from './lookupCache.js';

const OSRM_URL = 'https://router.project-osrm.org/route/v1/driving/';
const CACHE_PREFIX = 'vegatha-road-v3:'; // v3 adds turn-by-turn steps
const memoryCache = new Map();
const MAX_DETOUR_RATIO = 1.5;

function toRadians(deg) {
  return (deg * Math.PI) / 180;
}

function metersBetween(a, b) {
  const R = 6371000;
  const dLat = toRadians(b[0] - a[0]);
  const dLng = toRadians(b[1] - a[1]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(a[0])) * Math.cos(toRadians(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function buildGeometry(coords, distanceM, steps = []) {
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + metersBetween(coords[i - 1], coords[i]));
  return { coords, cum, lengthM: cum[cum.length - 1], roadDistanceM: distanceM, steps };
}

// "Continue straight" / road-name changes say nothing a driver needs; a highway would
// otherwise announce every new stretch name
const SILENT_STEP_TYPES = new Set(['new name', 'continue', 'notification', 'use lane']);

/**
 * Turn-by-turn steps for a route: [{ fraction, type, modifier, name, exit, heading }] in driving
 * order, where fraction (0..1) is how far along the road the manoeuvre happens.
 * Via points split a route into legs; their in-between arrive/depart steps are dropped.
 */
function extractSteps(route) {
  const legs = route.legs || [];
  const total = route.distance || 1;
  const steps = [];
  let alongM = 0;
  legs.forEach((leg, legIdx) => {
    for (const step of leg.steps || []) {
      const { type, modifier, exit, bearing_after: heading } = step.maneuver || {};
      const isLegEnd = type === 'arrive' && legIdx < legs.length - 1;
      const isLegStart = type === 'depart' && legIdx > 0;
      const silent = SILENT_STEP_TYPES.has(type) && (!modifier || modifier === 'straight');
      if (type && !isLegEnd && !isLegStart && !silent) {
        steps.push({
          fraction: Math.min(1, alongM / total),
          type,
          modifier: modifier || null,
          name: step.name || step.ref || '',
          exit: exit || null,
          heading: type === 'depart' ? heading ?? null : null,
        });
      }
      alongM += step.distance || 0;
    }
  });
  return steps;
}

/**
 * Which points to route through. Preset and corridor waypoints are real places, so we
 * pass through all of them; generated routes only have straight-line filler between the
 * two cities, which would force detours, so we route just start → end.
 */
export function roadRouteRequestPoints(activeRoute, waypoints) {
  if (!waypoints?.length) return [];
  const isGenerated = String(activeRoute?.id || '').startsWith('custom-');
  const pts = isGenerated ? [waypoints[0], waypoints[waypoints.length - 1]] : waypoints;
  const latLngs = pts.map((w) => w.latLng);
  // A detour's via points are what keeps it off the blocked road
  if (activeRoute?.viaPoints?.length) latLngs.splice(1, latLngs.length - 2, ...activeRoute.viaPoints);
  return latLngs;
}

/** Road geometry for a route (its own waypoints unless given), via points included. */
export function fetchRouteGeometry(route, waypoints = route?.waypoints) {
  return fetchRoadGeometry(roadRouteRequestPoints(route, waypoints), {
    exact: Boolean(route?.viaPoints?.length),
  });
}

async function requestRoutes(points, signal, alternatives = false, steps = false) {
  const path = points.map((p) => `${p[1]},${p[0]}`).join(';');
  const query = `overview=full&geometries=geojson${alternatives ? '&alternatives=3' : ''}${steps ? '&steps=true' : ''}`;
  const res = await fetch(`${OSRM_URL}${path}?${query}`, { signal });
  const data = await res.json();
  if (data?.code !== 'Ok') return [];
  return (data.routes || []).filter((r) => r?.geometry?.coordinates?.length);
}

async function requestRoute(points, signal) {
  return (await requestRoutes(points, signal, false, true))[0] || null;
}

/**
 * Fetches (or reads cached) road geometry. Resolves to null when routing is unavailable.
 * `exact` routes strictly through every point — needed for detours, which must never
 * fall back to the shorter road they exist to avoid.
 */
export async function fetchRoadGeometry(points, { exact = false } = {}) {
  if (!points || points.length < 2) return null;
  const key = (exact ? 'exact:' : '') + points.map((p) => `${p[0].toFixed(4)},${p[1].toFixed(4)}`).join(';');
  if (memoryCache.has(key)) return memoryCache.get(key);

  const stored = readLookup(CACHE_PREFIX + key);
  if (stored?.coords?.length) {
    const geom = buildGeometry(stored.coords, stored.distanceM, stored.steps || []);
    memoryCache.set(key, geom);
    return geom;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    let route = await requestRoute(points, controller.signal);

    // Waypoints that sit off drivable roads make OSRM loop back to reach them. If the
    // road comes out far longer than the straight path, route start → end instead.
    let straightM = 0;
    for (let i = 1; i < points.length; i++) straightM += metersBetween(points[i - 1], points[i]);
    if (route && !exact && points.length > 2 && route.distance > straightM * MAX_DETOUR_RATIO) {
      route = (await requestRoute([points[0], points[points.length - 1]], controller.signal)) || route;
    }
    if (!route) return null;

    const coords = route.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
    const steps = extractSteps(route);
    const geom = buildGeometry(coords, route.distance, steps);
    memoryCache.set(key, geom);
    writeLookup(CACHE_PREFIX + key, { coords, distanceM: route.distance, steps });
    return geom;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Point at a fraction (0..1) of the road length. */
export function pointAtFraction(geom, fraction) {
  const f = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0));
  const target = f * geom.lengthM;
  const { coords, cum } = geom;
  let lo = 0;
  let hi = cum.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= target) lo = mid;
    else hi = mid;
  }
  const span = cum[hi] - cum[lo] || 1;
  const t = (target - cum[lo]) / span;
  return [
    coords[lo][0] + (coords[hi][0] - coords[lo][0]) * t,
    coords[lo][1] + (coords[hi][1] - coords[lo][1]) * t,
  ];
}

/** The stretch of road between two fractions, for colouring traffic segments. */
export function sliceByFraction(geom, from, to) {
  const start = Math.min(from, to) * geom.lengthM;
  const end = Math.max(from, to) * geom.lengthM;
  const out = [pointAtFraction(geom, from)];
  for (let i = 0; i < geom.coords.length; i++) {
    if (geom.cum[i] > start && geom.cum[i] < end) out.push(geom.coords[i]);
  }
  out.push(pointAtFraction(geom, to));
  return out;
}

/** Real driving distance (m) for a route definition, or null if routing is unavailable. */
export async function measureRoadDistance(route) {
  const geom = await fetchRouteGeometry(route);
  return geom?.roadDistanceM || null;
}

// --- Real traffic signal positions from OpenStreetMap (Overpass API, no key) ---
// OSM maps where signals are (highway=traffic_signals), not their timings.

// Main instance first, then a mirror — the public servers are often busy (HTTP 429/502/504)
const OVERPASS_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
const SIGNALS_CACHE_PREFIX = 'vegatha-signals-v2:'; // v2: per road, either direction, gaps kept
const signalsCache = new Map();
const signalsInFlight = new Map();
const gapRetriedAt = new Map(); // road key -> when its missing stretches were last asked for
const GAP_RETRY_MS = 10 * 60 * 1000;
const SIMPLIFY_TOLERANCE_M = 12; // query line hugs the road within this
const SIGNAL_SNAP_M = 35; // a signal node must sit this close to the road
const SIGNAL_MERGE_M = 120; // one junction's several signal nodes count as one signal
const SIGNAL_FIT_M = 80; // a saved signal fits a road this close (the other carriageway too)
const QUERY_PIECE_M = 30000; // road length per Overpass query
const OVERPASS_BACKOFF_MS = [0, 3000, 6000, 12000];
const ROAD_CLASS_RANK = { motorway: 5, trunk: 4, primary: 3, secondary: 2, tertiary: 1 };

// Local flat projection (metres) — accurate enough over a few hundred metres
function toXY(p, ref) {
  const kx = 111320 * Math.cos(toRadians(ref[0]));
  return [(p[1] - ref[1]) * kx, (p[0] - ref[0]) * 110540];
}

function pointToSegment(p, a, b) {
  const P = toXY(p, a);
  const B = toXY(b, a);
  const len2 = B[0] ** 2 + B[1] ** 2;
  const t = len2 ? Math.min(1, Math.max(0, (P[0] * B[0] + P[1] * B[1]) / len2)) : 0;
  return { t, offM: Math.hypot(P[0] - B[0] * t, P[1] - B[1] * t) };
}

/** Douglas–Peucker: fewest points whose line stays within `tolM` of the road. */
function simplify(coords, tolM) {
  const keep = new Uint8Array(coords.length);
  keep[0] = keep[coords.length - 1] = 1;
  const stack = [[0, coords.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    let maxD = 0;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = pointToSegment(coords[i], coords[s], coords[e]).offM;
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (idx > 0 && maxD > tolM) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return coords.filter((_, i) => keep[i]);
}

/** Where a point sits along the road: metres from the start and metres off the road. */
export function projectOntoRoad(geom, p) {
  let best = { alongM: 0, offM: Infinity };
  for (let i = 1; i < geom.coords.length; i++) {
    const { t, offM } = pointToSegment(p, geom.coords[i - 1], geom.coords[i]);
    if (offM < best.offM) {
      best = { alongM: geom.cum[i - 1] + (geom.cum[i] - geom.cum[i - 1]) * t, offM };
    }
  }
  return best;
}

/** Cuts a line into consecutive pieces of about `pieceM` metres that share their end points. */
function splitLine(line, pieceM) {
  const pieces = [];
  let piece = [line[0]];
  let lenM = 0;
  for (let i = 1; i < line.length; i++) {
    piece.push(line[i]);
    lenM += metersBetween(line[i - 1], line[i]);
    if (lenM >= pieceM && i < line.length - 1) {
      pieces.push(piece);
      piece = [line[i]];
      lenM = 0;
    }
  }
  pieces.push(piece);
  return pieces;
}

async function querySignals(line) {
  const around = line.map((p) => `${p[0].toFixed(5)},${p[1].toFixed(5)}`).join(',');
  const query =
    `[out:json][timeout:50];` +
    `node(around:${SIGNAL_SNAP_M},${around})[highway=traffic_signals]->.s;` +
    `.s out;way(bn.s)[highway];out body;`;
  return runOverpass(query, { purpose: 'traffic signal simulation' });
}

/** Runs an Overpass query: its elements, or null when every server is busy or down. */
async function runOverpass(query, { purpose, timeoutMs = 55000, backoffMs = OVERPASS_BACKOFF_MS } = {}) {
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  // overpass-api.de refuses requests without a descriptive User-Agent (HTTP 406).
  // Browsers send their own and forbid setting it, so only the server adds one.
  if (typeof window === 'undefined') headers['User-Agent'] = `Vegatha-iBox/1.0 (${purpose})`;

  // The public servers often answer "at capacity"; they ask for exponential backoff
  for (const waitMs of backoffMs) {
    if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
    for (const url of OVERPASS_URLS) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers,
          body: `data=${encodeURIComponent(query)}`,
          signal: controller.signal,
        });
        const data = res.ok ? await res.json() : null;
        // A query that runs out of time still answers 200, with partial elements and a remark
        if (Array.isArray(data?.elements) && !data.remark) return data.elements;
      } catch {
        // timeout, network or non-JSON error page — try the next server
      } finally {
        clearTimeout(timer);
      }
    }
  }
  return null;
}

// Saved per road, not per trip: the key is the two ends of the road (either order), and
// each signal is kept as a map position, fitted onto whichever road shape asks for it. So
// Kanyakumari → Chennai reuses what Chennai → Kanyakumari found. A stretch the public
// servers didn't answer is saved as a gap and filled in later, in the background.
// Record: { signals: [{ osmId, latLng, name, roadClass }], gaps: [[latLngA, latLngB]] }

function roadKey(geom) {
  const ends = [geom.coords[0], geom.coords[geom.coords.length - 1]]
    .map((p) => `${p[0].toFixed(3)},${p[1].toFixed(3)}`)
    .sort();
  return ends.join('|');
}

function readSignalRecord(key) {
  if (signalsCache.has(key)) return signalsCache.get(key);
  const stored = readLookup(SIGNALS_CACHE_PREFIX + key);
  if (stored && Array.isArray(stored.signals)) {
    signalsCache.set(key, stored);
    return stored;
  }
  return null;
}

function saveSignalRecord(key, record) {
  signalsCache.set(key, record);
  writeLookup(SIGNALS_CACHE_PREFIX + key, record);
}

/** A saved record placed on this road: signals in driving order, plus `.gaps` fractions. */
function fitToRoad(geom, record) {
  const signals = record.signals
    .map((sig) => ({ sig, ...projectOntoRoad(geom, sig.latLng) }))
    .filter((x) => x.offM <= SIGNAL_FIT_M)
    .sort((a, b) => a.alongM - b.alongM)
    .map(({ sig, alongM }) => ({ ...sig, fraction: alongM / geom.lengthM }));
  const gaps = (record.gaps || []).map(([a, b]) => {
    const fa = projectOntoRoad(geom, a).alongM / geom.lengthM;
    const fb = projectOntoRoad(geom, b).alongM / geom.lengthM;
    return [Math.min(fa, fb), Math.max(fa, fb)];
  });
  if (gaps.length) signals.gaps = gaps;
  return signals;
}

function toRecord(geom, found, previous = null) {
  const signals = [...(previous?.signals || [])];
  for (const s of found.signals) {
    // The same junction from an earlier lookup (same node, or its other approach)
    const known = signals.some((k) => k.osmId === s.osmId || metersBetween(k.latLng, s.latLng) <= SIGNAL_MERGE_M);
    if (!known) signals.push({ osmId: s.osmId, latLng: s.latLng, name: s.name, roadClass: s.roadClass });
  }
  return {
    signals,
    gaps: found.gaps.map(([a, b]) => [pointAtFraction(geom, a), pointAtFraction(geom, b)]),
    updatedAt: Date.now(),
  };
}

/**
 * Real traffic signals along a route, in driving order:
 * [{ osmId, fraction, latLng, name, roadClass }], with `.gaps` ([fromFraction, toFraction])
 * where the lookup is still missing a stretch. Resolves to null when either the road or
 * OpenStreetMap is unavailable, and to [] when the road has no mapped signals.
 * A saved road answers at once; `waitForGaps` (used when preloading) also waits for its
 * missing stretches to be looked up, instead of leaving that to the background.
 */
export async function fetchRoadSignals(route, { waitForGaps = false } = {}) {
  const geom = await fetchRouteGeometry(route);
  if (!geom) return null;
  const key = roadKey(geom);

  const saved = readSignalRecord(key);
  if (saved) {
    if (saved.gaps?.length) {
      const filling = fillSignalGaps(geom, key, { force: waitForGaps });
      if (waitForGaps) await filling;
    }
    return fitToRoad(geom, readSignalRecord(key));
  }

  // A long road takes minutes to look up; callers asking meanwhile share the one lookup
  if (!signalsInFlight.has(key)) {
    const lookup = lookUpRoadSignals(geom, [[0, 1]])
      .then((found) => {
        // Saved even when a stretch is missing: the next driver gets it at once
        if (found) saveSignalRecord(key, toRecord(geom, found));
        return found;
      })
      .finally(() => signalsInFlight.delete(key));
    signalsInFlight.set(key, lookup);
  }
  const found = await signalsInFlight.get(key);
  if (!found) return null;
  if (waitForGaps && found.gaps.length) return fetchRoadSignals(route, { waitForGaps });
  return fitToRoad(geom, readSignalRecord(key));
}

/** Looks up only the stretches a saved road is missing, and saves what comes back. */
function fillSignalGaps(geom, key, { force = false } = {}) {
  const fillKey = `fill:${key}`;
  // A busy public server isn't asked about the same stretch on every trip plan
  const recently = Date.now() - (gapRetriedAt.get(key) || 0) < GAP_RETRY_MS;
  if (!signalsInFlight.has(fillKey) && (force || !recently)) {
    gapRetriedAt.set(key, Date.now());
    const record = readSignalRecord(key);
    const ranges = fitToRoad(geom, record).gaps || [];
    const filling = lookUpRoadSignals(geom, ranges)
      .then((found) => {
        // Nothing answered this time: keep the gaps for the next try
        if (found) saveSignalRecord(key, toRecord(geom, found, readSignalRecord(key)));
      })
      .catch((err) => console.warn('Signal gap lookup failed:', err.message))
      .finally(() => signalsInFlight.delete(fillKey));
    signalsInFlight.set(fillKey, filling);
  }
  return signalsInFlight.get(fillKey);
}

/**
 * Asks OpenStreetMap for the signals on the given stretches of road ([fromFraction,
 * toFraction] each), piece by piece, since one query along a whole highway times out.
 * Resolves to { signals, gaps } where gaps are the stretches no server answered, or to
 * null when none did.
 */
async function lookUpRoadSignals(geom, ranges) {
  const byId = new Map();
  const gaps = [];
  let answered = 0;
  for (const [from, to] of ranges) {
    const line = simplify(sliceByFraction(geom, from, to), SIMPLIFY_TOLERANCE_M);
    for (const piece of splitLine(line, QUERY_PIECE_M)) {
      const part = await querySignals(piece);
      if (!part) {
        const a = projectOntoRoad(geom, piece[0]).alongM / geom.lengthM;
        const b = projectOntoRoad(geom, piece[piece.length - 1]).alongM / geom.lengthM;
        gaps.push([Math.min(a, b), Math.max(a, b)]);
        continue;
      }
      answered++;
      for (const el of part) byId.set(`${el.type}/${el.id}`, el);
    }
  }
  if (!answered) return null;
  const elements = [...byId.values()];
  // Road names and class of every way passing through each signal node
  const roadsAt = new Map();
  for (const el of elements) {
    if (el.type !== 'way') continue;
    for (const nodeId of el.nodes || []) {
      if (!roadsAt.has(nodeId)) roadsAt.set(nodeId, []);
      roadsAt.get(nodeId).push(el.tags || {});
    }
  }

  const found = elements
    .filter((el) => el.type === 'node')
    .map((el) => ({ el, ...projectOntoRoad(geom, [el.lat, el.lon]) }))
    .filter((s) => s.offM <= SIGNAL_SNAP_M)
    .sort((a, b) => a.alongM - b.alongM);

  // A junction is usually mapped as one node per approach; fold them into one signal
  const groups = [];
  for (const s of found) {
    const last = groups[groups.length - 1];
    if (last && s.alongM - last[0].alongM <= SIGNAL_MERGE_M) last.push(s);
    else groups.push([s]);
  }

  const signals = groups.map((group) => {
    const head = group[0];
    const roads = group.flatMap((s) => roadsAt.get(s.el.id) || []);
    const names = [...new Set(roads.map((r) => r.name).filter(Boolean))].slice(0, 2);
    const roadClass = roads
      .map((r) => String(r.highway || '').replace(/_link$/, ''))
      .sort((a, b) => (ROAD_CLASS_RANK[b] || 0) - (ROAD_CLASS_RANK[a] || 0))[0];
    return {
      osmId: head.el.id,
      fraction: head.alongM / geom.lengthM,
      latLng: [head.el.lat, head.el.lon],
      name: head.el.tags?.name || names.join(' / ') || null,
      roadClass: roadClass || null,
    };
  });

  return { signals, gaps };
}

// --- Detours around a blocked spot (V2V hazard alerts) ---

const DETOUR_CLEARANCE_M = 1500; // a detour must stay this far from the blocked spot
const DETOUR_MAX_RATIO = 3; // ...and be at most this many times the direct road
const DETOUR_OFFSETS_KM = [6, 15, 30, 50];

function minDistanceTo(coords, point) {
  let best = Infinity;
  for (let i = 1; i < coords.length; i++) {
    best = Math.min(best, pointToSegment(point, coords[i - 1], coords[i]).offM);
  }
  return best;
}

/** A point `km` from `origin` along compass bearing `deg`. */
function offsetPoint(origin, deg, km) {
  const rad = toRadians(deg);
  const dLat = (km * Math.cos(rad)) / 110.54;
  const dLng = (km * Math.sin(rad)) / (111.32 * Math.cos(toRadians(origin[0])));
  return [origin[0] + dLat, origin[1] + dLng];
}

/**
 * Finds a road route from `start` to `end` that keeps clear of `avoid`.
 * First asks OSRM for its own alternatives; failing that, tries going through points
 * further and further out on either side of the blocked spot.
 * Resolves to { via: [[lat, lng]...], distanceM, directM } or null when nothing works.
 */
export async function findDetour(start, end, avoid) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 40000);
  const clear = (r) => minDistanceTo(r.geometry.coordinates.map(([lng, lat]) => [lat, lng]), avoid) >= DETOUR_CLEARANCE_M;
  try {
    const options = await requestRoutes([start, end], controller.signal, true);
    const directM = options[0]?.distance;
    if (!directM) return null;
    const alternative = options.find(clear);
    if (alternative) {
      // Pin the alternative's midpoint so re-routing later reproduces the same road
      const coords = alternative.geometry.coordinates;
      const [lng, lat] = coords[Math.floor(coords.length / 2)];
      return { via: [[lat, lng]], distanceM: alternative.distance, directM };
    }

    // Sideways from the road at the blocked spot, nearest first, alternating sides
    const bearing = (Math.atan2(end[1] - start[1], end[0] - start[0]) * 180) / Math.PI;
    for (const km of DETOUR_OFFSETS_KM) {
      for (const side of [90, -90]) {
        const via = offsetPoint(avoid, bearing + side, km);
        const [route] = await requestRoutes([start, via, end], controller.signal);
        if (route && route.distance <= directM * DETOUR_MAX_RATIO && clear(route)) {
          return { via: [via], distanceM: route.distance, directM };
        }
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// --- Hospitals near a car, for a medical emergency ---
// Geoapify's Places API first when the server has its key (fullest list, with phone
// numbers, ~2 s); then Photon (OpenStreetMap search, no key, ~1 s); Overpass is complete
// but often takes half a minute when busy, so it is only the last resort.
const GEOAPIFY_PLACES_URL = 'https://api.geoapify.com/v2/places';
const PHOTON_URL = 'https://photon.komoot.io/api/';

async function hospitalsFromGeoapify(latLng, radiusM, key) {
  const at = `${latLng[1]},${latLng[0]}`; // Geoapify wants lon,lat
  const params = new URLSearchParams({
    categories: 'healthcare.hospital',
    filter: `circle:${at},${Math.round(radiusM)}`,
    bias: `proximity:${at}`,
    limit: '40',
    lang: 'en',
    apiKey: key,
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(`${GEOAPIFY_PLACES_URL}?${params}`, { signal: controller.signal });
    const data = res.ok ? await res.json() : null;
    if (!Array.isArray(data?.features)) return null;
    return data.features.map((f) => {
      const p = f.properties || {};
      return {
        id: `geo/${p.place_id}`,
        name: p.name,
        area: [p.suburb, p.district, p.city].find((a) => a && !/^ward\b/i.test(a)) || '',
        latLng: [Number(p.lat), Number(p.lon)],
        emergency: (p.categories || []).some((c) => c.startsWith('emergency')),
        phone: p.contact?.phone || null,
      };
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
const hospitalsCache = new Map(); // ~2 km grid cell -> { atMs, list }
const HOSPITALS_TTL_MS = 30 * 60 * 1000;

async function hospitalsFromPhoton(latLng) {
  const params = new URLSearchParams({
    q: 'hospital',
    lat: String(latLng[0]),
    lon: String(latLng[1]),
    osm_tag: 'amenity:hospital',
    limit: '40',
    location_bias_scale: '0.1',
    zoom: '12',
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(`${PHOTON_URL}?${params}`, { signal: controller.signal });
    const data = res.ok ? await res.json() : null;
    if (!Array.isArray(data?.features)) return null;
    return data.features.map((f) => {
      const p = f.properties || {};
      const [lng, lat] = f.geometry?.coordinates || [];
      return {
        id: `${p.osm_type || 'X'}/${p.osm_id}`,
        name: p.name,
        // "Ward 51" is a municipal number nobody knows a place by
        area: [p.district, p.city, p.county].find((a) => a && !/^ward\b/i.test(a)) || '',
        latLng: [lat, lng],
        emergency: false,
        phone: null,
      };
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function hospitalsFromOverpass(latLng, radiusM) {
  const query =
    `[out:json][timeout:25];` +
    `nwr["amenity"="hospital"](around:${Math.round(radiusM)},${latLng[0].toFixed(5)},${latLng[1].toFixed(5)});` +
    `out center tags 80;`;
  const elements = await runOverpass(query, { purpose: 'medical emergency hospital search', timeoutMs: 30000, backoffMs: [0] });
  return elements?.map((el) => {
    const tags = el.tags || {};
    return {
      id: `${el.type}/${el.id}`,
      name: tags.name || tags['name:en'],
      area: tags['addr:city'] || tags['addr:district'] || '',
      latLng: el.type === 'node' ? [el.lat, el.lon] : el.center && [el.center.lat, el.center.lon],
      emergency: tags.emergency === 'yes',
      phone: tags.phone || tags['contact:phone'] || null,
    };
  }) || null;
}

const SPECIALIST_RE = /\b(eye|eyes|dental|dent|ent|skin|derma\w*|diabet\w*|fertility|ivf|hair|cosmetic|physio\w*|ayurved\w*|homoeo\w*|homeo\w*|siddha)\b/i;

function specialistPenaltyKm(h) {
  return SPECIALIST_RE.test(h.name) ? 3 : 0;
}

/**
 * Hospitals within `radiusM` of `latLng`, nearest first (straight-line distance):
 * [{ id, name, area, latLng, distanceKm, emergency, phone }]. Null when nothing could be asked.
 */
export async function fetchNearbyHospitals(latLng, { radiusM = 20000, limit = 8, geoapifyKey } = {}) {
  const cell = latLng.map((v) => (Math.round(v * 50) / 50).toFixed(2)).join(',');
  const cached = hospitalsCache.get(cell);
  let list = cached && Date.now() - cached.atMs < HOSPITALS_TTL_MS ? cached.list : null;
  if (!list) {
    const found =
      (geoapifyKey && (await hospitalsFromGeoapify(latLng, radiusM, geoapifyKey))) ||
      (await hospitalsFromPhoton(latLng)) ||
      (await hospitalsFromOverpass(latLng, radiusM));
    if (!found) return null;
    // A bare "Hospital" with no name tells the driver nothing
    list = found.filter((h) => h.latLng?.every(Number.isFinite) && h.name && !/^hospital$/i.test(h.name.trim()));
    hospitalsCache.set(cell, { atMs: Date.now(), list });
  }
  return list
    .map((h) => ({ ...h, distanceKm: Number((metersBetween(latLng, h.latLng) / 1000).toFixed(1)) }))
    .filter((h) => h.distanceKm * 1000 <= radiusM)
    // An eye or dental clinic can't take a heart attack: those count as 3 km further away
    .sort((a, b) => a.distanceKm + specialistPenaltyKm(a) - (b.distanceKm + specialistPenaltyKm(b)))
    .slice(0, limit);
}
