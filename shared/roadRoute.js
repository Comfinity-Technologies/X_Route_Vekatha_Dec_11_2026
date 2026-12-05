// Real-road shape and length for a route, from the public OSRM demo server
// (OpenStreetMap data, no API key). Shared by the server, the offline browser
// simulation and the map, so all three agree on the same road distance.
// The map places vehicles and signals at their progress fraction along the road.

const OSRM_URL = 'https://router.project-osrm.org/route/v1/driving/';
const CACHE_PREFIX = 'vegatha-road-v2:';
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

function buildGeometry(coords, distanceM) {
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + metersBetween(coords[i - 1], coords[i]));
  return { coords, cum, lengthM: cum[cum.length - 1], roadDistanceM: distanceM };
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
  return pts.map((w) => w.latLng);
}

async function requestRoute(points, signal) {
  const path = points.map((p) => `${p[1]},${p[0]}`).join(';');
  const res = await fetch(`${OSRM_URL}${path}?overview=full&geometries=geojson`, { signal });
  const data = await res.json();
  const route = data?.routes?.[0];
  return data?.code === 'Ok' && route?.geometry?.coordinates?.length ? route : null;
}

/** Fetches (or reads cached) road geometry. Resolves to null when routing is unavailable. */
export async function fetchRoadGeometry(points) {
  if (!points || points.length < 2) return null;
  const key = points.map((p) => `${p[0].toFixed(4)},${p[1].toFixed(4)}`).join(';');
  if (memoryCache.has(key)) return memoryCache.get(key);

  try {
    const stored = globalThis.localStorage?.getItem(CACHE_PREFIX + key);
    if (stored) {
      const { coords, distanceM } = JSON.parse(stored);
      const geom = buildGeometry(coords, distanceM);
      memoryCache.set(key, geom);
      return geom;
    }
  } catch {
    // storage unavailable — fall through to the network
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    let route = await requestRoute(points, controller.signal);

    // Waypoints that sit off drivable roads make OSRM loop back to reach them. If the
    // road comes out far longer than the straight path, route start → end instead.
    let straightM = 0;
    for (let i = 1; i < points.length; i++) straightM += metersBetween(points[i - 1], points[i]);
    if (route && points.length > 2 && route.distance > straightM * MAX_DETOUR_RATIO) {
      route = (await requestRoute([points[0], points[points.length - 1]], controller.signal)) || route;
    }
    if (!route) return null;

    const coords = route.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
    const geom = buildGeometry(coords, route.distance);
    memoryCache.set(key, geom);
    try {
      globalThis.localStorage?.setItem(CACHE_PREFIX + key, JSON.stringify({ coords, distanceM: route.distance }));
    } catch {
      // quota exceeded — the memory cache still covers this session
    }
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
  const geom = await fetchRoadGeometry(roadRouteRequestPoints(route, route?.waypoints));
  return geom?.roadDistanceM || null;
}
