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

const GEOAPIFY_URL = 'https://api.geoapify.com/v1/geocode/autocomplete';
const PHOTON_TIMEOUT_MS = 3500;
const PHOTON_PATIENCE_MS = 1200; // no answer by then: ask Nominatim instead of waiting on
const PHOTON_RETRY_MS = 2 * 60 * 1000; // after Photon fails, use Nominatim for a while
let photonDownUntil = 0;
const suggestCache = new Map(); // "query|near" → suggestions, for this session

/** fetch() that gives up after `ms`, or when the caller's own signal aborts. */
async function fetchWithin(url, ms, signal, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  const stop = () => controller.abort();
  signal?.addEventListener('abort', stop);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

/** Keeps distinct places only: OpenStreetMap often maps one place twice. */
function addUnlessTwin(kept, s) {
  // (a long road comes back once per stretch: one entry is enough)
  const twin = kept.some(
    (k) =>
      k.name.toLowerCase() === s.name.toLowerCase() &&
      (k.detail === s.detail || metersApart(k.latLng, s.latLng) < 500 || (k.kind === 'street' && s.kind === 'street'))
  );
  if (s.name && !twin) kept.push(s);
}

async function suggestFromPhoton(q, at, limit, signal) {
  // Ask for a few extra: duplicates and transit lines are dropped below
  const params = new URLSearchParams({ q, limit: String(limit + 4), lang: 'en', bbox: INDIA_BBOX });
  if (at) {
    params.set('lat', String(at[0]));
    params.set('lon', String(at[1]));
  }
  const res = await fetchWithin(`${PHOTON_URL}?${params}`, PHOTON_TIMEOUT_MS, signal);
  if (!res.ok) throw new Error(`Photon ${res.status}`);
  const kept = [];
  for (const f of (await res.json())?.features || []) {
    const p = f.properties || {};
    // Bus/metro lines and planned works are not places you can drive to
    if (p.osm_key === 'route' || p.osm_value === 'proposed' || p.osm_value === 'construction') continue;
    // The box around India also covers Sri Lanka, Nepal and Bangladesh
    if (p.countrycode && p.countrycode !== 'IN') continue;
    addUnlessTwin(kept, {
      ...describePhoton(p),
      latLng: [f.geometry.coordinates[1], f.geometry.coordinates[0]],
      kind: p.osm_value || '',
    });
  }
  return kept.slice(0, limit);
}

/** The same suggestions from Nominatim, when Photon is down. Whole words match best there. */
async function suggestFromNominatim(q, at, limit, signal) {
  const params = new URLSearchParams({ q, format: 'jsonv2', addressdetails: '1', limit: String(limit + 2), countrycodes: 'in' });
  if (at) {
    // Prefer places around the driver (about 100 km either way), without excluding the rest
    params.set('viewbox', [at[1] - 1, at[0] + 1, at[1] + 1, at[0] - 1].join(','));
  }
  const headers = {};
  if (typeof window === 'undefined') headers['User-Agent'] = 'Vegatha-iBox/1.0 (route planner)';
  const res = await fetchWithin(`${NOMINATIM_URL}?${params}`, 8000, signal, { headers });
  if (!res.ok) return [];
  const kept = [];
  for (const hit of (await res.json()) || []) {
    const a = hit.address || {};
    const city = a.city || a.town || a.village || a.county || '';
    const name = hit.name || String(hit.display_name || '').split(',')[0];
    const parts = [a.road, a.suburb || a.neighbourhood, city, a.state].filter(
      (v, i, all) => v && v !== name && all.indexOf(v) === i
    );
    addUnlessTwin(kept, {
      name,
      detail: parts.slice(0, 3).join(', '),
      area: [city, a.state].find((v) => v && v !== name) || '',
      latLng: [Number(hit.lat), Number(hit.lon)],
      kind: hit.type || '',
    });
  }
  return kept.slice(0, limit);
}

/** Geoapify's autocomplete (needs an API key): Google-style, half-typed words work. */
async function suggestFromGeoapify(q, at, limit, key, signal) {
  const params = new URLSearchParams({ text: q, filter: 'countrycode:in', limit: String(limit + 4), lang: 'en', format: 'json', apiKey: key });
  if (at) params.set('bias', `proximity:${at[1]},${at[0]}`);
  const res = await fetchWithin(`${GEOAPIFY_URL}?${params}`, 4000, signal);
  if (!res.ok) throw new Error(`Geoapify ${res.status}`);
  const kept = [];
  for (const r of (await res.json())?.results || []) {
    const name = r.name || r.address_line1 || r.city || r.state;
    addUnlessTwin(kept, {
      name: name || '',
      detail: String(r.address_line2 || '').replace(/,\s*India$/, ''),
      area: [r.city, r.county, r.state].find((v) => v && v !== name) || '',
      latLng: [Number(r.lat), Number(r.lon)],
      kind: String(r.category || '').split('.').pop() || r.result_type || '',
    });
  }
  return kept.slice(0, limit);
}

/**
 * Type-ahead suggestions while the driver types, nearest first when `near` ([lat, lng]) is
 * known — partial words work ("ukka" → Ukkadam). With a `geoapifyKey` (the server has one)
 * Geoapify answers first; otherwise, or when it fails, Photon (OpenStreetMap, no key), and
 * when Photon is down or slow, Nominatim (whole words work best there).
 * Resolves to [{ name, detail, area, latLng, kind }], or [] on failure.
 */
export async function suggestPlaces(query, { near, limit = 6, signal, geoapifyKey } = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  const at = validLatLng(near);
  const key = `${q.toLowerCase()}|${at ? at.map((v) => v.toFixed(1)).join(',') : ''}`;
  if (suggestCache.has(key)) return suggestCache.get(key);
  let found = null;
  if (geoapifyKey) {
    try {
      found = await suggestFromGeoapify(q, at, limit, geoapifyKey, signal);
    } catch {
      if (signal?.aborted) return [];
    }
  }
  if (!found && Date.now() >= photonDownUntil) {
    // Not tied to the caller's signal: a Photon that never answers must get noticed even
    // when the driver keeps typing, so later searches skip it
    const photon = suggestFromPhoton(q, at, limit).catch(() => {
      photonDownUntil = Date.now() + PHOTON_RETRY_MS;
      return null;
    });
    found = await Promise.race([photon, new Promise((resolve) => setTimeout(() => resolve(null), PHOTON_PATIENCE_MS))]);
    if (signal?.aborted) return [];
  }
  if (!found) {
    try {
      found = await suggestFromNominatim(q, at, limit, signal);
    } catch {
      return [];
    }
  }
  suggestCache.set(key, found);
  return found;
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
