// Turns any place name the driver types into coordinates, using OpenStreetMap's public
// Nominatim service (no API key). Known cities and presets never need it; anything else
// ("Koramangala", "Ukkadam Bus Stand", "Technopark Trivandrum") is looked up once and cached.

import { readLookup, writeLookup } from './lookupCache.js';
import { buildRouteDefinition, isKnownPlace } from './simulation.js';

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const CACHE_PREFIX = 'vegatha-place-v1:';
const memoryCache = new Map();

/** { latLng: [lat, lng], label } for a place name, or null when it can't be found. */
export async function geocodePlace(query) {
  const q = String(query || '').trim();
  if (!q) return null;
  const key = q.toLowerCase();
  if (memoryCache.has(key)) return memoryCache.get(key);
  const stored = readLookup(CACHE_PREFIX + key);
  if (stored?.latLng) {
    memoryCache.set(key, stored);
    return stored;
  }

  const headers = {};
  // Nominatim's usage policy requires an identifying User-Agent; browsers send their own
  if (typeof window === 'undefined') headers['User-Agent'] = 'Vegatha-iBox/1.0 (route planner)';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    // Vegatha drives Indian roads, so Indian matches win ("Salem" is Tamil Nadu, not Oregon)
    const params = new URLSearchParams({ q, format: 'jsonv2', limit: '1', countrycodes: 'in' });
    const res = await fetch(`${NOMINATIM_URL}?${params}`, { headers, signal: controller.signal });
    const hit = res.ok ? (await res.json())?.[0] : null;
    if (!hit) return null;
    const place = { latLng: [Number(hit.lat), Number(hit.lon)], label: hit.display_name };
    memoryCache.set(key, place);
    writeLookup(CACHE_PREFIX + key, place);
    return place;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const PHOTON_URL = 'https://photon.komoot.io/api/';
const INDIA_BBOX = '68,6,98,36';

function metersApart(a, b) {
  const rad = Math.PI / 180;
  const x = (b[1] - a[1]) * rad * Math.cos(((a[0] + b[0]) / 2) * rad);
  const y = (b[0] - a[0]) * rad;
  return Math.hypot(x, y) * 6371000;
}

/** "Ukkadam Bus Stand" + "South Ukkadam, Podanur, Tamil Nadu" for a Photon result. */
function describePhoton(p) {
  const name = p.name || [p.housenumber, p.street].filter(Boolean).join(' ') || p.city || p.state;
  // "Ward 85" is a municipal number nobody searches by
  const parts = [p.street, p.district, p.city, p.county, p.state].filter(
    (v, i, all) => v && v !== name && !/\bward\s*\d+/i.test(v) && all.indexOf(v) === i
  );
  const area = [p.city, p.county, p.state].find((v) => v && v !== name) || '';
  return { name, detail: parts.slice(0, 3).join(', '), area };
}

/**
 * Type-ahead suggestions while the driver types, nearest first when `near` ([lat, lng]) is
 * known — partial words work ("ukka" → Ukkadam). Photon (OpenStreetMap, no API key) is built
 * for this; Nominatim is not. Resolves to [{ name, detail, area, latLng, kind }], or [] on failure.
 */
export async function suggestPlaces(query, { near, limit = 6, signal } = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  // Ask for a few extra: duplicates and transit lines are dropped below
  const params = new URLSearchParams({ q, limit: String(limit + 4), lang: 'en', bbox: INDIA_BBOX });
  const at = validLatLng(near);
  if (at) {
    params.set('lat', String(at[0]));
    params.set('lon', String(at[1]));
  }
  try {
    const res = await fetch(`${PHOTON_URL}?${params}`, { signal });
    if (!res.ok) return [];
    const kept = [];
    for (const f of (await res.json())?.features || []) {
      const p = f.properties || {};
      // Bus/metro lines and planned works are not places you can drive to
      if (p.osm_key === 'route' || p.osm_value === 'proposed' || p.osm_value === 'construction') continue;
      // The box around India also covers Sri Lanka, Nepal and Bangladesh
      if (p.countrycode && p.countrycode !== 'IN') continue;
      const s = {
        ...describePhoton(p),
        latLng: [f.geometry.coordinates[1], f.geometry.coordinates[0]],
        kind: p.osm_value || '',
      };
      // OpenStreetMap often maps one place twice (a point and an outline, or a road in pieces)
      const twin = kept.some(
        (k) =>
          k.name.toLowerCase() === s.name.toLowerCase() &&
          (k.detail === s.detail || metersApart(k.latLng, s.latLng) < 500)
      );
      if (s.name && !twin) kept.push(s);
    }
    return kept.slice(0, limit);
  } catch {
    return [];
  }
}

/** [lat, lng] as numbers when `value` is a real position on Earth, else null. */
export function validLatLng(value) {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [lat, lng] = value.map(Number);
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [lat, lng] : null;
}

/**
 * buildRouteDefinition for any From → To: places it doesn't know are geocoded first.
 * Lookups run one after the other, as Nominatim allows one request per second.
 * A place that can't be found falls back to the planner's default position.
 */
export async function buildRouteDefinitionAnywhere(from, to, { fromLatLng, toLatLng } = {}) {
  const places = {};
  // "My location" from the phone's GPS, or a picked suggestion: the coordinates are already exact
  const exactStart = validLatLng(fromLatLng);
  if (exactStart) places.from = { latLng: exactStart, label: from };
  else if (!isKnownPlace(from)) places.from = await geocodePlace(from);
  const exactEnd = validLatLng(toLatLng);
  if (exactEnd) places.to = { latLng: exactEnd, label: to };
  else if (!isKnownPlace(to)) places.to = await geocodePlace(to);
  return buildRouteDefinition(from, to, places);
}
