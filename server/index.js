import cors from 'cors';
import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CORRIDOR_INFO,
  INITIAL_ADMIN_CONTROLS,
  JUNCTIONS,
  LOCKED_LOCATIONS,
  ROUTE_WAYPOINTS,
  VEHICLE_TYPES,
} from '../shared/lockedData.js';
import {
  advanceSimulationTick,
  applyRealSignals,
  applyRoadDistance,
  applyTravelMode,
  attemptVehicleLock,
  buildRouteDefinition,
  clamp,
  computePreTravelPlan,
  createDefaultActiveRoute,
  createInitialSimulationState,
  enrichVehicle,
  getSignalState,
  haversineKm,
  interpolateAlongRoute,
  validateLicenceNo,
  wantsRealSignals,
} from '../shared/simulation.js';
import {
  buildGeometry,
  fetchRoadSignals,
  fetchNearbyHospitals,
  fetchRouteGeometry,
  findDetour,
  measureRoadDistance,
  pointAtFraction,
  projectOntoRoad,
} from '../shared/roadRoute.js';
import { buildRouteDefinitionAnywhere, geocodePlace, suggestPlaces, validLatLng } from '../shared/geocode.js';
import { useLookupStore } from '../shared/lookupCache.js';
import { openDatabase } from './db.js';
import { createFileStore } from './fileStore.js';
import { preloadMainRoutes } from './mainRoutes.js';
import {
  authenticateDriver,
  createDriverRegistry,
  licenceKey,
  publicProfile,
  registerDriver,
  updateDriverPhoto,
} from '../shared/auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Private settings (API keys) from the project's .env file, when there is one
try {
  process.loadEnvFile(path.resolve(__dirname, '../.env'));
} catch {
  // no .env: everything has a fallback
}

/**
 * Opens the Postgres database when DATABASE_URL is set and loads what it keeps, so
 * createApp can stay synchronous. Returns null (JSON files in server/data/) otherwise.
 */
export async function openStorage() {
  if (!process.env.DATABASE_URL) return null;
  const db = await openDatabase(process.env.DATABASE_URL);
  const [drivers, sessions, lookupStore] = await Promise.all([
    db.loadDrivers(),
    db.loadSessions(),
    db.openLookupStore(),
  ]);
  return { db, drivers, sessions, lookupStore };
}

export function createApp({ storage = null } = {}) {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '512kb' })); // room for a profile photo

  // Every laptop/tab is its own car with its own driver, route and fleet; the browser
  // names its car in the X-Vegatha-Car header. Requests without one (smoke test, curl)
  // share the 'default' car, which is how the server behaved before cars existed.
  const cars = new Map();
  // System switches the admin sets for every car (new cars and demo resets included)
  const fleetControls = {};
  const CAR_IDLE_MS = 2 * 60 * 60 * 1000;
  function carFor(carId) {
    const id = /^[\w-]{1,64}$/.test(carId || '') ? carId : 'default';
    let car = cars.get(id);
    if (!car) {
      car = { id, sim: createInitialSimulationState(), lastSeenMs: Date.now() };
      Object.assign(car.sim.adminControls, fleetControls);
      cars.set(id, car);
      upgradeToRoadDistance(car.sim);
      restoreSession(car);
    }
    car.lastSeenMs = Date.now();
    return car;
  }
  app.use('/api', (req, _res, next) => {
    // The admin console watches every car; it isn't one itself
    if (req.path.startsWith('/admin/')) return next();
    req.car = carFor(req.get('X-Vegatha-Car'));
    next();
  });

  // Registered drivers persist across restarts (and demo resets): in Postgres when
  // DATABASE_URL is set (see openStorage), otherwise in a JSON file.
  // DRIVERS_FILE=off keeps them in memory only (used by the smoke test).
  const db = storage?.db || null;
  const driversFile =
    db || process.env.DRIVERS_FILE === 'off'
      ? null
      : process.env.DRIVERS_FILE || path.resolve(__dirname, 'data/drivers.json');
  let drivers = createDriverRegistry();
  if (db) {
    // The demo driver is added on first run, so it can always sign in
    for (const account of drivers) {
      if (!storage.drivers.some((a) => licenceKey(a.licenceNo) === licenceKey(account.licenceNo))) {
        db.saveDriver(licenceKey(account.licenceNo), account);
      }
    }
    drivers = [
      ...drivers.filter((d) => !storage.drivers.some((a) => licenceKey(a.licenceNo) === licenceKey(d.licenceNo))),
      ...storage.drivers,
    ];
  } else if (driversFile && fs.existsSync(driversFile)) {
    try {
      drivers = JSON.parse(fs.readFileSync(driversFile, 'utf8'));
    } catch (err) {
      console.warn(`Could not read ${driversFile}; starting with the demo driver only.`, err.message);
    }
  }
  /** Saves after a sign-up or profile change; account is the one that changed. */
  function saveDrivers(account) {
    if (db) return db.saveDriver(licenceKey(account.licenceNo), account);
    if (!driversFile) return;
    try {
      fs.mkdirSync(path.dirname(driversFile), { recursive: true });
      fs.writeFileSync(driversFile, JSON.stringify(drivers, null, 2));
    } catch (err) {
      console.warn(`Could not save drivers to ${driversFile}:`, err.message);
    }
  }

  // Who is signed in on which car, kept in the database or on disk: a server restart (or a
  // car idling out) must not throw a driver back to the login screen. Only logout or a demo
  // reset ends it.
  const sessionsFile = driversFile && path.resolve(path.dirname(driversFile), 'sessions.json');
  let sessions = db ? { ...storage.sessions } : {};
  if (sessionsFile && fs.existsSync(sessionsFile)) {
    try {
      sessions = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
    } catch (err) {
      console.warn(`Could not read ${sessionsFile}; drivers will need to sign in again.`, err.message);
    }
  }
  function saveSessions(carId) {
    if (db) return db.saveSession(carId, sessions[carId] || null);
    if (!sessionsFile) return;
    try {
      fs.mkdirSync(path.dirname(sessionsFile), { recursive: true });
      fs.writeFileSync(sessionsFile, JSON.stringify(sessions, null, 2));
    } catch (err) {
      console.warn(`Could not save sessions to ${sessionsFile}:`, err.message);
    }
  }
  function rememberSession(car) {
    const user = car.sim.user;
    if (car.id === 'default') return; // the shared smoke-test / curl car
    if (user?.authenticated) {
      sessions[car.id] = { licenceNo: user.licenceNo, verificationMethods: user.verificationMethods, verified: Boolean(user.verified) };
    } else {
      delete sessions[car.id];
    }
    saveSessions(car.id);
  }
  function restoreSession(car) {
    const saved = sessions[car.id];
    const account = saved && drivers.find((a) => licenceKey(a.licenceNo) === licenceKey(saved.licenceNo));
    if (!account) return;
    const user = signInDriver(car.sim, account);
    user.verified = Boolean(saved.verified);
    if (saved.verificationMethods) user.verificationMethods = { ...saved.verificationMethods };
  }

  // Start a session for an account: profile from the account, verification still pending
  function signInDriver(sim, account) {
    sim.user = {
      ...publicProfile(account),
      authenticated: true,
      verified: false,
      verificationMethods: { otp: false, fingerprint: false, face: false, qr: false },
    };
    const primary = getPrimaryVehicle(sim);
    if (primary) {
      primary.driverName = account.name;
      primary.plate = account.vehiclePlate;
      if (VEHICLE_TYPES[account.vehicleType]) primary.vehicleType = account.vehicleType;
    }
    return sim.user;
  }

  // Road shapes, real signals and place lookups are slow to fetch (minutes for a long
  // highway), so keep them in the database or on disk: a route looked up once is instant
  // from then on. LOOKUP_CACHE_FILE=off keeps them in memory only (used by the smoke test).
  if (storage?.lookupStore) {
    useLookupStore(storage.lookupStore);
  } else if (process.env.LOOKUP_CACHE_FILE !== 'off') {
    useLookupStore(
      createFileStore(process.env.LOOKUP_CACHE_FILE || path.resolve(__dirname, 'data/lookup-cache.json'))
    );
  }

  // Swap the route's estimated length for its real driving distance once OSRM answers.
  // Runs in the background: the route is usable immediately and upgrades in place.
  function upgradeToRoadDistance(sim) {
    const route = sim.activeRoute;
    if (!route || route.distanceSource === 'road' || process.env.ROAD_DISTANCE === 'off') return;
    measureRoadDistance(route).then((roadM) => {
      if (sim.activeRoute !== route || !applyRoadDistance(route, roadM)) return;
      pushNotification(sim, 
        'green',
        'Route Planner',
        `${route.from} → ${route.to} measured on real roads: ${(roadM / 1000).toFixed(1)} km.`
      );
      upgradeToRealSignals(sim, route);
    }).catch((err) => console.warn('Road distance lookup failed:', err.message));
  }

  // Then move the signals to where OpenStreetMap says the real traffic lights are
  function upgradeToRealSignals(sim, route) {
    if (!wantsRealSignals(route)) return;
    route.signalLookup = 'pending';
    fetchRoadSignals(route).then((found) => {
      route.signalLookup = found ? 'done' : 'failed';
      if (sim.activeRoute !== route) return;
      if (applyRealSignals(route, found)) {
        const note = route.signalSource === 'mixed' ? ' (a few stretches estimated)' : '';
        pushNotification(sim, 'green', 'Route Planner', `${route.junctions.length} traffic signals on this road${note}.`);
      } else if (found) {
        pushNotification(sim, 'amber', 'Route Planner', 'No mapped traffic signals on this road — keeping simulated ones.');
      }
    }).catch((err) => {
      route.signalLookup = 'failed';
      console.warn('Signal lookup failed:', err.message);
    });
  }
  function nowTimeStr() {
    return new Date().toTimeString().slice(0, 8);
  }

  function pushNotification(sim, level, moduleName, text) {
    sim.notifications.unshift({
      id: `N-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      level,
      module: moduleName,
      text,
      timestamp: nowTimeStr(),
    });
    if (sim.notifications.length > 35) sim.notifications.length = 35;
  }

  function getPrimaryVehicle(sim) {
    return sim.fleet.find((v) => v.isPrimary) || sim.fleet[0];
  }

  // Background simulation loop (500ms tick for smooth km & meter countdown)
  // Express 4 doesn't catch rejected async handlers; an unhandled rejection would stop Node
  const safe = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

  const tickHandle = setInterval(() => {
    const now = Date.now();
    for (const car of cars.values()) {
      // A closed laptop's car stops costing anything after a while
      if (car.id !== 'default' && now - car.lastSeenMs > CAR_IDLE_MS) {
        cars.delete(car.id);
        clearEmergency(car.id);
        endMedical(car, 'gone');
        endVip(car, 'gone');
        continue;
      }
      advanceSimulationTick(car.sim, 0.5);
      checkMedicalArrival(car);
    }
  }, 500);
  if (typeof tickHandle.unref === 'function') tickHandle.unref();

  // --- V2V hazard hub: alerts travel between cars (laptops) ---
  // A hazard is a message pinned to a spot. It reaches every other car whose route passes
  // that spot still ahead of it, including cars that plan such a route later.
  const hazards = [];
  const HAZARD_TTL_MS = 60 * 60 * 1000;
  const HAZARD_ON_ROUTE_M = 400; // how close to the road a hazard must be to block it
  const CAR_ONLINE_MS = 30 * 1000;

  function activeHazards() {
    const now = Date.now();
    for (let i = hazards.length - 1; i >= 0; i--) {
      if (now - hazards[i].createdAtMs > HAZARD_TTL_MS) hazards.splice(i, 1);
    }
    return hazards;
  }

  // Real road shape when online; the waypoint line otherwise (offline smoke tests)
  async function routeGeometryFor(route) {
    const geom = process.env.ROAD_DISTANCE === 'off' ? null : await fetchRouteGeometry(route);
    return geom || buildGeometry(route.waypoints.map((w) => w.latLng), route.totalLengthM);
  }

  function driverLabel(sim) {
    const primary = getPrimaryVehicle(sim);
    return `${sim.user?.name || 'Driver'} (${primary?.plate || primary?.id || 'iBox'})`;
  }

  /** Delivers a hazard to a car if its route passes the spot ahead of it. */
  async function offerHazard(car, hazard) {
    const sim = car.sim;
    const route = sim.activeRoute;
    const primary = getPrimaryVehicle(sim);
    if (!route || !primary || car.id === hazard.fromCarId) return false;
    if (sim.hazardAlerts?.some((a) => a.hazardId === hazard.id)) return false;

    const geom = await routeGeometryFor(route);
    if (car.sim !== sim || sim.activeRoute !== route) return false; // re-planned meanwhile
    if (sim.hazardAlerts?.some((a) => a.hazardId === hazard.id)) return false;
    const { alongM, offM } = projectOntoRoad(geom, hazard.latLng);
    if (offM > HAZARD_ON_ROUTE_M) return false;
    const aheadFraction = (alongM / geom.lengthM - primary.progress) * (primary.direction >= 0 ? 1 : -1);
    if (aheadFraction <= 0) return false; // already driven past it

    const aheadM = Math.round(aheadFraction * route.totalLengthM);
    sim.hazardAlerts = sim.hazardAlerts || [];
    sim.hazardAlerts.unshift({
      hazardId: hazard.id,
      from: hazard.from,
      message: hazard.message,
      place: hazard.place,
      latLng: hazard.latLng,
      aheadM,
      status: 'new', // 'new' | 'rerouted' | 'dismissed'
      receivedAt: nowTimeStr(),
    });
    sim.v2vLog.unshift({
      id: `V2V-HZ-${hazard.id}`,
      from: hazard.from,
      to: 'Your route',
      level: 'red',
      message: `${hazard.message} (${hazard.place}, ${(aheadM / 1000).toFixed(1)} km ahead)`,
      timestamp: nowTimeStr(),
    });
    pushNotification(sim, 'red', 'V2V Hazard', `${hazard.place} ahead: ${hazard.message}`);
    return true;
  }

  /** After a car changes route, hand it any live hazard on the new road. */
  function offerActiveHazards(car) {
    for (const hazard of activeHazards()) {
      offerHazard(car, hazard).catch((err) => console.warn('Hazard check failed:', err.message));
    }
  }

  /** Where the hazard is: the sender's own position, given coordinates, or a place name. */
  async function locateHazard(sim, { place, latLng, atMyPosition }) {
    if (atMyPosition) {
      const route = sim.activeRoute;
      const primary = getPrimaryVehicle(sim);
      if (!route || !primary) return null;
      const geom = await routeGeometryFor(route);
      return {
        latLng: pointAtFraction(geom, primary.progress),
        place: place || `${route.from} → ${route.to} road`,
      };
    }
    if (Array.isArray(latLng) && latLng.length === 2 && latLng.every(Number.isFinite)) {
      return { latLng, place: place || `${latLng[0].toFixed(4)}, ${latLng[1].toFixed(4)}` };
    }
    if (place && process.env.ROAD_DISTANCE !== 'off') {
      const found = await geocodePlace(place);
      if (found) return { latLng: found.latLng, place };
    }
    return null;
  }

  // --- SOS hub: a driver's emergency shows on every other car's map ---
  // One live SOS per car, pinned where that car stopped, until its driver clears it.
  // Other drivers see the pin, how far away it is, and can head there to help.
  const emergencies = new Map(); // carId -> emergency

  /** Where a car is along its route, from the waypoint line (cheap enough for every poll). */
  function approxPosition(sim) {
    const route = sim.activeRoute;
    const primary = getPrimaryVehicle(sim);
    if (!route || !primary) return null;
    return interpolateAlongRoute(primary.progress, route.waypoints, route.totalLengthM).latLng;
  }

  function formatKmAway(km) {
    return km < 1 ? `${Math.round(km * 1000)} m away` : `${km.toFixed(1)} km away`;
  }

  /** Other cars' live emergencies, nearest first, as this car sees them. */
  function emergenciesFor(car) {
    const me = approxPosition(car.sim);
    return [...emergencies.values()]
      .filter((e) => e.fromCarId !== car.id)
      .map((e) => ({
        id: e.id,
        from: e.from,
        phone: e.phone,
        reason: e.reason,
        place: e.place,
        latLng: e.latLng,
        triggeredAt: e.triggeredAt,
        distanceKm: me ? Number(haversineKm(me, e.latLng).toFixed(2)) : null,
        responders: e.responders.length,
        responding: e.responders.some((r) => r.carId === car.id),
      }))
      .sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
  }

  /** A driver who plans some other trip is no longer on the way to help. */
  function dropResponder(carId) {
    for (const e of emergencies.values()) {
      e.responders = e.responders.filter((r) => r.carId !== carId);
    }
  }

  /** Ends a car's SOS (cleared, signed out, reset or gone) and tells the drivers coming to help. */
  function clearEmergency(carId, why = 'SOS cleared') {
    dropResponder(carId);
    const emergency = emergencies.get(carId);
    if (!emergency) return;
    emergencies.delete(carId);
    for (const r of emergency.responders) {
      const helper = cars.get(r.carId);
      if (helper) pushNotification(helper.sim, 'green', 'SOS', `${why}: ${emergency.from} no longer needs help.`);
    }
  }

  // --- Medical emergency: a car rushing a patient to hospital itself ---
  // Unlike SOS the car keeps driving: a hospital symbol rides on it, and every car within
  // 30 km sees it move on their map (and is told to make way) until it reaches the hospital.
  const medicalRuns = new Map(); // carId -> run
  const MEDICAL_RADIUS_KM = 30;
  const MEDICAL_POSITION_MS = 1000; // how often the moving car's spot is worked out again

  function medicalView(run) {
    if (!run) return { active: false };
    return {
      active: true,
      id: run.id,
      startedAt: run.startedAt,
      latLng: run.latLng,
      hospital: run.hospital,
      hospitals: run.hospitals,
      hospitalsLoading: run.hospitalsLoading,
    };
  }

  /** The medical car's own polls keep its spot current: where it is on the road now. */
  async function refreshMedicalPosition(car, run, runs = medicalRuns) {
    if (Date.now() - run.positionAtMs < MEDICAL_POSITION_MS) return;
    run.positionAtMs = Date.now();
    const at = await currentPosition(car.sim, null).catch(() => null);
    if (at && runs.get(car.id) === run) run.latLng = at;
  }

  /** Nearby hospitals from where the car is now (kept on the run for its own screens). */
  async function loadHospitals(car, run) {
    if (process.env.ROAD_DISTANCE === 'off' || !run.latLng) {
      run.hospitalsLoading = false;
      return;
    }
    run.hospitalsLoading = true;
    const found = await fetchNearbyHospitals(run.latLng, { geoapifyKey: process.env.GEOAPIFY_KEY }).catch(() => null);
    if (medicalRuns.get(car.id) !== run) return;
    run.hospitalsLoading = false;
    if (found) run.hospitals = found;
  }

  /** Medical cars within 30 km of this car, nearest first; one just come in range is announced. */
  function medicalFor(car) {
    return movingRunsNear(car, medicalRuns, {
      level: 'red',
      module: 'Medical emergency',
      announce: (run, away) => `Medical emergency vehicle${away}: ${run.from} is taking a patient to hospital. Please give way.`,
    });
  }

  /**
   * Cars on the move that drivers within 30 km must know about (a medical emergency, a VIP
   * movement), nearest first; one that has just come in range is announced once.
   */
  function movingRunsNear(car, runs, { level, module, announce }) {
    const me = approxPosition(car.sim);
    const list = [];
    for (const run of runs.values()) {
      if (run.fromCarId === car.id || !run.latLng) continue;
      const km = me ? haversineKm(me, run.latLng) : null;
      if (km != null && km > MEDICAL_RADIUS_KM) {
        run.seenBy.delete(car.id);
        continue;
      }
      const seen = run.seenBy.get(car.id);
      if (!seen) {
        const text = announce(run, km != null ? ` ${formatKmAway(km)}` : ' nearby');
        car.sim.v2vLog.unshift({
          id: `V2V-${run.id}-${car.id}-${Date.now()}`,
          from: run.from,
          to: 'All drivers within 30 km',
          level,
          message: text,
          timestamp: nowTimeStr(),
        });
        pushNotification(car.sim, level, module, text);
      }
      // Closing in on you or moving away; only a real change (30 m+) counts
      const moved = km != null && seen?.km != null && Math.abs(km - seen.km) >= 0.03;
      const approaching = moved ? km < seen.km : seen?.approaching ?? null;
      run.seenBy.set(car.id, { km: moved || seen?.km == null ? km : seen.km, approaching });
      list.push({
        id: run.id,
        from: run.from,
        phone: run.phone,
        latLng: run.latLng,
        startedAt: run.startedAt,
        hospital: run.hospital?.name || null,
        distanceKm: km != null ? Number(km.toFixed(2)) : null,
        approaching,
      });
    }
    return list.sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
  }

  // --- VIP movement: an important person's car, shown to drivers within 30 km ---
  // A purple dot rides on the car (it keeps driving) until its driver turns it off.
  const vipRuns = new Map(); // carId -> run

  function vipFor(car) {
    return movingRunsNear(car, vipRuns, {
      level: 'amber',
      module: 'VIP movement',
      announce: (run, away) => `VIP movement${away}: an important person is travelling this way with ${run.from}. Expect the road to be cleared.`,
    });
  }

  function endVip(car, why = 'ended') {
    const run = vipRuns.get(car.id);
    if (!run) return;
    vipRuns.delete(car.id);
    if (why === 'ended') pushNotification(car.sim, 'green', 'VIP movement', 'VIP movement turned off.');
    for (const viewerId of run.seenBy.keys()) {
      const viewer = cars.get(viewerId);
      if (viewer) pushNotification(viewer.sim, 'green', 'VIP movement', `${run.from}: VIP movement is over.`);
    }
  }

  function vipView(run) {
    return run ? { active: true, id: run.id, startedAt: run.startedAt, latLng: run.latLng } : { active: false };
  }

  /** Ends a car's medical emergency: reached the hospital, turned off, reset or gone. */
  function endMedical(car, why = 'ended') {
    const run = medicalRuns.get(car.id);
    if (!run) return;
    medicalRuns.delete(car.id);
    const sim = car.sim;
    // Green signals stay on only while an SOS still needs them
    if (!sim.sosState?.active) sim.adminControls.ambulancePriorityMode = false;
    const where = run.hospital?.name || 'the hospital';
    if (why === 'arrived') {
      pushNotification(sim, 'green', 'Medical emergency', `Reached ${where}. Medical emergency turned off.`);
    } else if (why === 'ended') {
      pushNotification(sim, 'green', 'Medical emergency', 'Medical emergency turned off.');
    }
    for (const viewerId of run.seenBy.keys()) {
      const viewer = cars.get(viewerId);
      const what = why === 'arrived' ? `reached ${where}` : 'is no longer a medical emergency';
      if (viewer) pushNotification(viewer.sim, 'green', 'Medical emergency', `${run.from} ${what}.`);
    }
  }

  /** The drive to the chosen hospital is over: the patient is there. */
  function checkMedicalArrival(car) {
    const run = medicalRuns.get(car.id);
    if (!run?.routeId) return;
    const primary = getPrimaryVehicle(car.sim);
    if (car.sim.activeRoute?.id !== run.routeId || !primary) return;
    if (primary.direction >= 0 ? primary.progress >= 0.999 : primary.progress <= 0.001) endMedical(car, 'arrived');
  }

  // --- Health ---
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'Exroute Vegatha iBox Simulation API',
      mode: 'SIMULATED_DATA',
      demoDate: '2026-12-18',
      serverTimeMs: Date.now(),
      uptimeSec: Math.round(process.uptime()),
    });
  });

  // --- Place suggestions while typing: the API key stays here, never in the app ---
  app.get('/api/places/suggest', safe(async (req, res) => {
    const q = String(req.query.q || '').slice(0, 120);
    const near = validLatLng([req.query.lat, req.query.lon]);
    const results = await suggestPlaces(q, { near, geoapifyKey: process.env.GEOAPIFY_KEY });
    res.json({ ok: true, results });
  }));

  // --- Modules 1 & 2: Auth & Mock Verification ---
  app.get('/api/auth/session', (req, res) => {
    const sim = req.car.sim;
    res.json({ ok: true, simulated: true, user: sim.user });
  });

  app.post('/api/auth/login', (req, res) => {
    const sim = req.car.sim;
    const { licenceNo, password } = req.body || {};
    const result = authenticateDriver(drivers, licenceNo, password);
    if (!result.ok) {
      return res.status(result.status).json({ ok: false, message: result.message });
    }
    const user = signInDriver(sim, result.account);
    rememberSession(req.car);
    pushNotification(sim, 'green', 'Auth', `Licensed driver ${user.name} (${user.licenceNo}) signed in.`);
    res.json({ ok: true, simulated: true, user });
  });

  app.post('/api/auth/register', (req, res) => {
    const sim = req.car.sim;
    const result = registerDriver(drivers, req.body || {});
    if (!result.ok) {
      return res.status(result.status).json({ ok: false, message: result.message });
    }
    saveDrivers(result.account);
    const user = signInDriver(sim, result.account);
    rememberSession(req.car);
    pushNotification(sim, 'green', 'Auth', `New licensed driver registered: ${user.name} (${user.licenceNo}).`);
    res.json({ ok: true, simulated: true, user });
  });

  app.post('/api/auth/photo', (req, res) => {
    const sim = req.car.sim;
    if (!sim.user.authenticated) {
      return res.status(401).json({ ok: false, message: 'Please log in first.' });
    }
    const result = updateDriverPhoto(drivers, sim.user.licenceNo, req.body?.photo);
    if (!result.ok) return res.status(result.status).json({ ok: false, message: result.message });
    saveDrivers(result.account);
    sim.user.photo = result.account.photo;
    res.json({ ok: true, simulated: true, user: sim.user });
  });

  app.post('/api/auth/verify', (req, res) => {
    const sim = req.car.sim;
    if (!sim.user.authenticated) {
      return res.status(401).json({ ok: false, message: 'Please log in or sign up first.' });
    }
    const { method = 'otp', code } = req.body || {};
    if (method === 'otp' && String(code || '').trim() !== '1234') {
      return res.status(400).json({ ok: false, message: 'Demo OTP is 1234.' });
    }
    if (sim.user.verificationMethods && method in sim.user.verificationMethods) {
      sim.user.verificationMethods[method] = true;
    }
    sim.user.verified = true;
    rememberSession(req.car);
    pushNotification(sim, 'green', 'Verification', `Mock ${method.toUpperCase()} verification completed.`);
    res.json({ ok: true, simulated: true, method, user: sim.user });
  });

  app.post('/api/auth/logout', (req, res) => {
    const sim = req.car.sim;
    sim.user.authenticated = false;
    sim.user.verified = false;
    sim.user.verificationMethods = { otp: false, fingerprint: false, face: false, qr: false };
    rememberSession(req.car);
    pushNotification(sim, 'amber', 'Auth', `Driver ${sim.user.name} signed out.`);
    res.json({ ok: true, simulated: true, user: sim.user });
  });

  // --- Module 3 & 7: Locked Corridor & From/To Route Planner ---
  app.get('/api/corridor', (req, res) => {
    const sim = req.car.sim;
    const activeRoute = sim.activeRoute || createDefaultActiveRoute();
    const preTravelPlan = computePreTravelPlan(
      activeRoute,
      activeRoute.cruiseSpeedKmh || 50,
      Date.now(),
      sim.adminControls.ambulancePriorityMode,
      { greenWave: sim.adminControls.greenWave !== false }
    );
    res.json({
      simulated: true,
      corridor: CORRIDOR_INFO,
      activeRoute,
      preTravelPlan,
      lockedLocations: LOCKED_LOCATIONS,
      waypoints: activeRoute.waypoints,
      vehicleTypes: VEHICLE_TYPES,
    });
  });

  /** Makes `routeDef` the car's trip from its start line; returns the pre-travel plan. */
  function startRoute(car, routeDef, { cruiseSpeedKmh = 50, startDrive, travelMode } = {}) {
    const sim = car.sim;
    const primary = getPrimaryVehicle(sim);
    routeDef.cruiseSpeedKmh = clamp(Number(cruiseSpeedKmh) || 50, 20, 80);
    applyTravelMode(routeDef, primary, travelMode);
    sim.activeRoute = routeDef;
    sim.tollPassed = false;
    upgradeToRoadDistance(sim);
    offerActiveHazards(car);

    if (primary) {
      primary.progress = 0;
      primary.direction = 1;
      if (startDrive !== undefined) {
        primary.liveLocation = Boolean(startDrive);
        // Starting a drive sets off at the chosen cruise speed from the start line
        if (startDrive && !primary.locked) {
          primary.speedKmh = routeDef.cruiseSpeedKmh;
          delete primary.waitingAtSignal;
          delete primary.cruiseKmh;
          delete primary.greenWaveCruise; // a new speed from the driver; the green wave eases from it
          delete primary.manualSpeed;
        }
      }
    }

    const plan = computePreTravelPlan(
      routeDef,
      routeDef.cruiseSpeedKmh,
      Date.now(),
      sim.adminControls.ambulancePriorityMode,
      { greenWave: sim.adminControls.greenWave !== false }
    );
    pushNotification(sim, 
      'green',
      'Route Planner',
      `Planned ${routeDef.from} → ${routeDef.to} (${plan.totalDistanceLabel}, ${plan.totalSignals} simulated signals).`
    );

    return plan;
  }

  app.post('/api/route/plan', safe(async (req, res) => {
    const { from = 'Coimbatore', to = 'Chennai', cruiseSpeedKmh = 50, startDrive, fromLatLng, toLatLng, travelMode } =
      req.body || {};
    // Offline smoke tests never reach the geocoder, so unknown places keep their default position
    const routeDef =
      process.env.ROAD_DISTANCE === 'off'
        ? buildRouteDefinition(from, to)
        : await buildRouteDefinitionAnywhere(from, to, { fromLatLng, toLatLng });
    dropResponder(req.car.id);
    const plan = startRoute(req.car, routeDef, { cruiseSpeedKmh, startDrive, travelMode });

    res.json({
      ok: true,
      simulated: true,
      activeRoute: routeDef,
      plan,
    });
  }));

  // Re-plan from where the car is now to its destination, around a hazard's spot
  app.post('/api/route/avoid', safe(async (req, res) => {
    const car = req.car;
    const sim = car.sim;
    const alert = (sim.hazardAlerts || []).find((a) => a.hazardId === req.body?.hazardId);
    const route = sim.activeRoute;
    const primary = getPrimaryVehicle(sim);
    if (!alert || !route || !primary) {
      return res.status(404).json({ ok: false, message: 'Hazard alert not found' });
    }

    const geom = await routeGeometryFor(route);
    const start = pointAtFraction(geom, primary.progress);
    const heading = primary.direction >= 0;
    const end = (heading ? route.waypoints[route.waypoints.length - 1] : route.waypoints[0]).latLng;
    const destName = heading ? route.to : route.from;
    const detour =
      process.env.ROAD_DISTANCE === 'off' ? null : await findDetour(start, end, alert.latLng);
    if (!detour) {
      return res.status(409).json({
        ok: false,
        simulated: true,
        message: `No alternate road found around ${alert.place}. Slow down and follow police diversions.`,
      });
    }
    if (car.sim !== sim || sim.activeRoute !== route) {
      return res.status(409).json({ ok: false, message: 'Route changed while finding a detour — try again.' });
    }

    const next = buildRouteDefinition('Current position', destName, {
      from: { latLng: start },
      to: { latLng: end },
    });
    next.id = `custom-detour-${Date.now()}`;
    next.title = `Detour to ${destName} avoiding ${alert.place}`;
    next.viaPoints = detour.via;
    next.avoiding = { hazardId: alert.hazardId, place: alert.place };
    next.cruiseSpeedKmh = route.cruiseSpeedKmh;
    sim.activeRoute = next;
    sim.tollPassed = false;
    primary.progress = 0;
    primary.direction = 1;
    delete primary.waitingAtSignal;
    alert.status = 'rerouted';
    upgradeToRoadDistance(sim);
    offerActiveHazards(car);

    const extraKm = (detour.distanceM - detour.directM) / 1000;
    pushNotification(
      sim,
      'green',
      'Route Planner',
      `Rerouted around ${alert.place}: ${(detour.distanceM / 1000).toFixed(1)} km to ${destName}` +
        (extraKm > 0.5 ? ` (+${extraKm.toFixed(1)} km).` : '.')
    );
    // Let the driver who raised the alert see it worked
    const hazard = hazards.find((h) => h.id === alert.hazardId);
    const sender = hazard && cars.get(hazard.fromCarId);
    if (sender) {
      sender.sim.v2vLog.unshift({
        id: `V2V-ACK-${Date.now()}`,
        from: driverLabel(sim),
        to: 'You',
        level: 'green',
        message: `Took an alternate route around ${alert.place} — thanks for the alert.`,
        timestamp: nowTimeStr(),
      });
      pushNotification(sender.sim, 'green', 'V2V Mesh', `${driverLabel(sim)} rerouted around ${alert.place}.`);
    }

    res.json({ ok: true, simulated: true, activeRoute: next, detour });
  }));

  // --- Module 6: Traffic Signal Simulation ---
  app.get('/api/signals', (req, res) => {
    const sim = req.car.sim;
    const nowMs = Date.now();
    const activeRoute = sim.activeRoute || createDefaultActiveRoute();
    const junctions = activeRoute.junctions || JUNCTIONS;
    const signals = junctions.map((j) =>
      getSignalState(j, nowMs, sim.adminControls.ambulancePriorityMode)
    );
    res.json({
      simulated: true,
      serverTimeMs: nowMs,
      ambulancePriorityMode: sim.adminControls.ambulancePriorityMode,
      signals,
    });
  });

  app.get('/api/signals/:id', (req, res) => {
    const sim = req.car.sim;
    const activeRoute = sim.activeRoute || createDefaultActiveRoute();
    const junctions = activeRoute.junctions || JUNCTIONS;
    const j = junctions.find((item) => item.id === req.params.id);
    if (!j) return res.status(404).json({ ok: false, message: 'Junction not found' });
    res.json({
      simulated: true,
      signal: getSignalState(j, Date.now(), sim.adminControls.ambulancePriorityMode),
    });
  });

  // --- Module 3, 4, 7, 8: Vehicles & Telemetry ---
  app.get('/api/vehicles', (req, res) => {
    const sim = req.car.sim;
    const nowMs = Date.now();
    const activeRoute = sim.activeRoute || createDefaultActiveRoute();
    const vehicles = sim.fleet.map((v) =>
      enrichVehicle(v, nowMs, sim.adminControls, activeRoute)
    );
    res.json({
      simulated: true,
      serverTimeMs: nowMs,
      simPace: sim.simPace || '1x',
      controls: sim.adminControls,
      vehicles,
    });
  });

  /** Applies a telemetry change (the phone's GPS or the admin's sensor simulator) to a car. */
  function applyTelemetry(sim, body = {}) {
    const primary = getPrimaryVehicle(sim);
    if (!primary) return null;
    const activeRoute = sim.activeRoute || createDefaultActiveRoute();
    const routeLenM = activeRoute.totalLengthM || CORRIDOR_INFO.totalLengthM;

    if (body.simPace && ['auto', '1x', '10x', '50x'].includes(body.simPace)) {
      sim.simPace = body.simPace;
    }
    if (body.vehicleType && VEHICLE_TYPES[body.vehicleType]) primary.vehicleType = body.vehicleType;
    if (body.speedKmh !== undefined) {
      primary.speedKmh = clamp(Number(body.speedKmh) || 0, 0, 120);
      // A manual speed change overrides any red-light wait
      delete primary.waitingAtSignal;
      delete primary.cruiseKmh;
      delete primary.greenWaveCruise; // a new speed from the driver; the green wave eases from it
      // Changed mid-drive (not setting off): held as the driver's own speed, see speedAdvisory
      if (body.liveLocation === undefined && primary.speedKmh > 0) primary.manualSpeed = true;
      else delete primary.manualSpeed;
    }
    if (body.seatBelt !== undefined) primary.seatBelt = Boolean(body.seatBelt);
    if (body.doorOpen !== undefined) primary.doorOpen = Boolean(body.doorOpen);
    if (body.tyrePsi !== undefined) primary.tyrePsi = clamp(Number(body.tyrePsi) || 0, 10, 45);
    if (body.fuelPct !== undefined) primary.fuelPct = clamp(Number(body.fuelPct) || 0, 0, 100);
    if (body.slopeDeg !== undefined) primary.slopeDeg = clamp(Number(body.slopeDeg) || 0, 0, 35);
    if (body.loadPct !== undefined) primary.loadPct = clamp(Number(body.loadPct) || 0, 0, 150);
    if (body.liveLocation !== undefined) primary.liveLocation = Boolean(body.liveLocation);
    // Navigation cancelled or finished: the trip is over (no Resume, not even after signing in
    // again). The car stays where it is; planning a route starts a fresh trip.
    if (body.endTrip) {
      if (sim.activeRoute) sim.activeRoute.ended = true;
      primary.liveLocation = false;
      primary.speedKmh = 0;
      delete primary.waitingAtSignal;
      delete primary.cruiseKmh;
      delete primary.greenWaveCruise; // a new speed from the driver; the green wave eases from it
      delete primary.manualSpeed;
    }
    if (body.gpsMode !== undefined) {
      primary.gpsMode = Boolean(body.gpsMode);
      delete primary.greenBands; // worked out at the demo's pace, not for real driving
      if (primary.gpsMode) primary.direction = 1; // GPS fixes are placed along the planned direction
    }

    if (body.activeLoc && LOCKED_LOCATIONS[body.activeLoc]) {
      primary.activeLoc = body.activeLoc;
      if (!primary.liveLocation || body.snapToLoc) {
        primary.progress = LOCKED_LOCATIONS[body.activeLoc].progress;
        primary.direction = body.activeLoc === 'LOC-2' ? -1 : 1;
      }
    }

    if (body.progress !== undefined) {
      primary.progress = clamp(Number(body.progress) || 0, 0, 1);
    }

    if (body.jumpBeforeNextSignalM !== undefined) {
      const targetGapM = Math.max(100, Number(body.jumpBeforeNextSignalM) || 1500);
      const curDistM = primary.progress * routeLenM;
      const junctions = activeRoute.junctions || [];
      let nextJ = null;
      let minDelta = Infinity;
      for (const j of junctions) {
        const delta = primary.direction >= 0 ? j.distanceM - curDistM : curDistM - j.distanceM;
        if (delta > 0 && delta < minDelta) {
          minDelta = delta;
          nextJ = j;
        }
      }
      if (nextJ) {
        const newDistM =
          primary.direction >= 0
            ? clamp(nextJ.distanceM - targetGapM, 0, routeLenM)
            : clamp(nextJ.distanceM + targetGapM, 0, routeLenM);
        primary.progress = Number((newDistM / routeLenM).toFixed(6));
      }
    }

    // Unlock automatically if speed changes? No, keep lock state unless unlocked. If locked, prevent speed > 0!
    if (primary.locked && primary.speedKmh > 0) {
      primary.speedKmh = 0;
    }

    const enriched = enrichVehicle(primary, Date.now(), sim.adminControls, activeRoute);
    if (enriched.safety.overallLevel === 'red') {
      const topAlert = enriched.safety.alerts[0];
      if (topAlert) pushNotification(sim, 'red', 'Safety', `${primary.plate}: ${topAlert.title}`);
    }

    return enriched;
  }

  app.patch('/api/vehicle/telemetry', (req, res) => {
    const vehicle = applyTelemetry(req.car.sim, req.body || {});
    if (!vehicle) return res.status(404).json({ ok: false, message: 'Primary vehicle missing' });
    res.json({ ok: true, simulated: true, vehicle });
  });

  // --- Module 5: Safety Lock Interlock ---
  app.post('/api/vehicle/lock', (req, res) => {
    const sim = req.car.sim;
    const primary = getPrimaryVehicle(sim);
    if (!primary) return res.status(404).json({ ok: false, message: 'Primary vehicle missing' });

    const wantLocked = req.body?.locked !== undefined ? Boolean(req.body.locked) : !primary.locked;
    const result = attemptVehicleLock(primary, wantLocked);

    if (!result.ok) {
      pushNotification(sim, 'red', 'Lock Interlock', result.reason);
      return res.status(409).json({
        ...result,
        simulated: true,
        vehicle: enrichVehicle(primary, Date.now(), sim.adminControls, sim.activeRoute),
      });
    }

    primary.locked = result.locked;
    if (primary.locked) primary.speedKmh = 0;
    pushNotification(sim, 'green', 'Lock Interlock', result.reason);

    res.json({
      ...result,
      simulated: true,
      vehicle: enrichVehicle(primary, Date.now(), sim.adminControls, sim.activeRoute),
    });
  });

  // --- Module 8: V2V Messaging ---
  app.get('/api/v2v', (req, res) => {
    const sim = req.car.sim;
    const live = new Set(activeHazards().map((h) => h.id));
    const now = Date.now();
    res.json({
      simulated: true,
      enabled: sim.adminControls.v2vBroadcast,
      messages: sim.v2vLog,
      hazardAlerts: (sim.hazardAlerts || []).filter((a) => live.has(a.hazardId)),
      emergencies: emergenciesFor(req.car),
      medicalCars: medicalFor(req.car),
      vipCars: vipFor(req.car),
      carsOnline: [...cars.values()].filter((c) => now - c.lastSeenMs < CAR_ONLINE_MS).length,
    });
  });

  // A broadcast reaches every other car. With a place (or the sender's position) it is
  // a road hazard and only reaches cars whose route passes that spot ahead of them.
  app.post('/api/v2v/ping', safe(async (req, res) => {
    const car = req.car;
    const sim = car.sim;
    if (!sim.adminControls.v2vBroadcast) {
      return res.status(409).json({
        ok: false,
        simulated: true,
        message: 'V2V Mesh is muted by admin — broadcast not sent.',
        messages: sim.v2vLog,
      });
    }
    const { level = 'amber', latLng, atMyPosition } = req.body || {};
    const place = String(req.body?.place || '').trim();
    const message =
      String(req.body?.message || '').trim() || 'Hazard braking alert broadcasted to nearby vehicles.';
    const from = driverLabel(sim);
    const isHazard = Boolean(place || latLng || atMyPosition);

    let delivered = 0;
    let to = 'All connected vehicles';
    if (isHazard) {
      const spot = await locateHazard(sim, { place, latLng, atMyPosition });
      if (!spot) {
        return res.status(400).json({
          ok: false,
          simulated: true,
          message: `Couldn't find "${place}" on the map — try a nearby town or landmark.`,
        });
      }
      const hazard = {
        id: `HZ-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        fromCarId: car.id,
        from,
        message,
        place: spot.place,
        latLng: spot.latLng,
        createdAtMs: Date.now(),
      };
      hazards.push(hazard);
      const results = await Promise.all([...cars.values()].map((c) => offerHazard(c, hazard)));
      delivered = results.filter(Boolean).length;
      to = `Vehicles heading through ${spot.place}`;
    } else {
      for (const other of cars.values()) {
        if (other === car) continue;
        other.sim.v2vLog.unshift({
          id: `V2V-${Date.now()}-${other.id}`,
          from,
          to: 'You',
          level,
          message,
          timestamp: nowTimeStr(),
        });
        pushNotification(other.sim, level, 'V2V Mesh', `${from}: ${message}`);
        delivered++;
      }
    }

    const entry = {
      id: `V2V-${Date.now()}`,
      from: 'You',
      to,
      level: isHazard ? 'red' : level,
      message: `${message} — reached ${delivered} vehicle${delivered === 1 ? '' : 's'}`,
      timestamp: nowTimeStr(),
    };
    sim.v2vLog.unshift(entry);
    pushNotification(sim, entry.level, 'V2V Mesh', `Sent to ${to}: ${message} (${delivered} reached)`);
    res.json({ ok: true, simulated: true, entry, delivered, messages: sim.v2vLog });
  }));

  app.post('/api/v2v/hazard/dismiss', (req, res) => {
    const sim = req.car.sim;
    const alert = (sim.hazardAlerts || []).find((a) => a.hazardId === req.body?.hazardId);
    if (!alert) return res.status(404).json({ ok: false, message: 'Hazard alert not found' });
    alert.status = 'dismissed';
    res.json({ ok: true, simulated: true, alert });
  });

  // --- Module 9: SOS & Emergency ---
  app.get('/api/sos', (req, res) => {
    const sim = req.car.sim;
    const mine = emergencies.get(req.car.id);
    // In the background: a slow road lookup must never hold up the poll
    const medical = medicalRuns.get(req.car.id);
    if (medical) refreshMedicalPosition(req.car, medical).catch(() => {});
    const vip = vipRuns.get(req.car.id);
    if (vip) refreshMedicalPosition(req.car, vip, vipRuns).catch(() => {});
    res.json({
      simulated: true,
      sosState: {
        ...sim.sosState,
        latLng: mine?.latLng || null,
        responders: (mine?.responders || []).map(({ name, at }) => ({ name, at })),
      },
      emergencyContact: {
        name: sim.user.emergencyContactName,
        phone: sim.user.emergencyContactPhone,
      },
      emergencyServices: sim.emergencyServices,
      medical: medicalView(medicalRuns.get(req.car.id)),
      vip: vipView(vipRuns.get(req.car.id)),
    });
  });

  // Pressing SOS again while it is active re-sends it from where the car is now
  app.post('/api/sos/trigger', safe(async (req, res) => {
    const car = req.car;
    const sim = car.sim;
    const { reason = 'Driver pressed SOS panic button', ambulancePriority = true } = req.body || {};
    const primary = getPrimaryVehicle(sim);
    if (primary) primary.speedKmh = 0;

    sim.sosState = {
      active: true,
      triggeredAt: sim.sosState?.active ? sim.sosState.triggeredAt : nowTimeStr(),
      message: reason,
      contactNotified: true,
      ambulancePriorityActive: Boolean(ambulancePriority),
    };
    if (ambulancePriority) {
      sim.adminControls.ambulancePriorityMode = true;
    }

    // The phone's own GPS fix when it sent one, else where the car is on its route
    const gpsLatLng = validLatLng(req.body?.latLng);
    const onRoad = gpsLatLng ? null : await locateHazard(sim, { atMyPosition: true });
    const latLng = gpsLatLng || onRoad?.latLng || approxPosition(sim);
    const previous = emergencies.get(car.id);
    const emergency = {
      id: previous?.id || `SOS-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      fromCarId: car.id,
      from: driverLabel(sim),
      phone: sim.user?.phone || null,
      reason,
      place: onRoad?.place || 'Live GPS position',
      latLng,
      triggeredAt: sim.sosState.triggeredAt,
      responders: previous?.responders || [],
    };
    let reached = 0;
    if (latLng) {
      emergencies.set(car.id, emergency);
      for (const other of cars.values()) {
        if (other === car) continue;
        const theirs = approxPosition(other.sim);
        const away = theirs ? ` (${formatKmAway(haversineKm(theirs, latLng))})` : '';
        other.sim.v2vLog.unshift({
          id: `V2V-SOS-${emergency.id}-${Date.now()}-${other.id}`,
          from: emergency.from,
          to: 'All drivers nearby',
          level: 'red',
          message: `SOS — needs help${away}: ${reason}`,
          timestamp: nowTimeStr(),
        });
        pushNotification(other.sim, 'red', 'SOS nearby', `${emergency.from} needs help${away}: ${reason}`);
        reached++;
      }
    }

    sim.v2vLog.unshift({
      id: `V2V-SOS-${Date.now()}`,
      from: `${primary?.id || 'IBOX-01'} EMERGENCY`,
      to: 'ALL CORRIDOR UNITS + 108 AMBULANCE',
      level: 'red',
      message: `SOS & Ambulance Priority Alert — your location is on ${reached} other driver${reached === 1 ? "'s" : "s'"} map`,
      timestamp: nowTimeStr(),
    });
    pushNotification(sim, 'red', 'SOS', `SOS ACTIVE: ${reason}. Contact ${sim.user.emergencyContactName} notified.`);

    res.json({ ok: true, simulated: true, sosState: sim.sosState, reached });
  }));

  app.post('/api/sos/resolve', (req, res) => {
    const sim = req.car.sim;
    sim.sosState = {
      active: false,
      triggeredAt: null,
      message: null,
      contactNotified: false,
      ambulancePriorityActive: false,
    };
    sim.adminControls.ambulancePriorityMode = medicalRuns.has(req.car.id); // still green for a medical run
    clearEmergency(req.car.id);
    pushNotification(sim, 'green', 'SOS', 'SOS alert cleared and corridor signals restored.');
    res.json({ ok: true, simulated: true, sosState: sim.sosState });
  });

  // Another driver's SOS: drive there now, and let them know help is coming
  app.post('/api/sos/respond', safe(async (req, res) => {
    const car = req.car;
    const sim = car.sim;
    const found = [...emergencies.values()].find((e) => e.id === req.body?.emergencyId);
    if (!found || found.fromCarId === car.id) {
      return res.status(404).json({ ok: false, message: 'That SOS has already been cleared.' });
    }
    const start = await currentPosition(sim, req.body?.fromLatLng);
    if (!start) return res.status(409).json({ ok: false, message: 'Your position is unknown.' });
    // Looked up again: it may have been cleared (or re-sent) while finding our position
    const emergency = emergencies.get(found.fromCarId);
    if (emergency?.id !== found.id) {
      return res.status(404).json({ ok: false, message: 'That SOS has already been cleared.' });
    }

    const routeDef = buildRouteDefinition('My location', `SOS: ${emergency.from}`, {
      from: { latLng: start },
      to: { latLng: emergency.latLng },
    });
    dropResponder(car.id);
    const plan = startRoute(car, routeDef, { startDrive: true });
    const name = driverLabel(sim);
    emergency.responders.push({ carId: car.id, name, at: nowTimeStr() });

    const away = formatKmAway(haversineKm(start, emergency.latLng));
    const sender = cars.get(emergency.fromCarId);
    if (sender) pushNotification(sender.sim, 'green', 'SOS', `${name} is on the way to help (${away}).`);
    pushNotification(sim, 'amber', 'SOS', `Heading to help ${emergency.from} (${away}).`);

    res.json({ ok: true, simulated: true, activeRoute: routeDef, plan });
  }));

  // Medical emergency from the SOS menu: no waiting for an ambulance. The car carries a
  // hospital symbol that drivers within 30 km see moving, signals turn green for it, and
  // the nearest hospitals are listed so the driver can head straight to one.
  app.post('/api/medical/start', safe(async (req, res) => {
    const car = req.car;
    const sim = car.sim;
    const start = await currentPosition(sim, req.body?.latLng);
    let run = medicalRuns.get(car.id);
    if (!run) {
      run = {
        id: `MED-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        fromCarId: car.id,
        from: driverLabel(sim),
        phone: sim.user?.phone || null,
        startedAt: nowTimeStr(),
        latLng: start,
        positionAtMs: Date.now(),
        hospital: null,
        routeId: null,
        hospitals: [],
        hospitalsLoading: true,
        seenBy: new Map(), // carId -> { km, approaching }: cars within 30 km already told
      };
      medicalRuns.set(car.id, run);
      sim.adminControls.ambulancePriorityMode = true;
      pushNotification(sim, 'red', 'Medical emergency', 'Medical emergency on: drivers within 30 km see your car and make way.');
    } else if (start) {
      run.latLng = start;
    }
    await loadHospitals(car, run);
    const now = Date.now();
    const reached = [...cars.values()].filter((c) => {
      if (c === car || now - c.lastSeenMs > CAR_ONLINE_MS) return false;
      const theirs = approxPosition(c.sim);
      return !theirs || !run.latLng || haversineKm(theirs, run.latLng) <= MEDICAL_RADIUS_KM;
    }).length;
    res.json({ ok: true, simulated: true, medical: medicalView(run), reached });
  }));

  // Look for hospitals again from where the car is now
  app.post('/api/medical/hospitals', safe(async (req, res) => {
    const run = medicalRuns.get(req.car.id);
    if (!run) return res.status(409).json({ ok: false, message: 'Medical emergency is not on.' });
    run.latLng = (await currentPosition(req.car.sim, req.body?.latLng)) || run.latLng;
    await loadHospitals(req.car, run);
    res.json({ ok: true, simulated: true, medical: medicalView(run) });
  }));

  // Drive to the chosen hospital now; the emergency ends by itself on arrival
  app.post('/api/medical/hospital', safe(async (req, res) => {
    const car = req.car;
    const run = medicalRuns.get(car.id);
    if (!run) return res.status(409).json({ ok: false, message: 'Medical emergency is not on.' });
    const picked = run.hospitals.find((h) => h.id === req.body?.hospitalId);
    if (!picked) return res.status(404).json({ ok: false, message: 'That hospital is not in the list any more.' });
    const start = await currentPosition(car.sim, req.body?.fromLatLng);
    if (!start) return res.status(409).json({ ok: false, message: 'Your position is unknown.' });
    if (medicalRuns.get(car.id) !== run) {
      return res.status(409).json({ ok: false, message: 'Medical emergency was turned off.' });
    }

    const routeDef = buildRouteDefinition('My location', picked.name, {
      from: { latLng: start },
      to: { latLng: picked.latLng },
    });
    dropResponder(car.id);
    const plan = startRoute(car, routeDef, { startDrive: true });
    run.hospital = { name: picked.name, latLng: picked.latLng };
    run.routeId = routeDef.id;
    run.latLng = start;
    const away = formatKmAway(haversineKm(start, picked.latLng));
    pushNotification(car.sim, 'red', 'Medical emergency', `Heading to ${picked.name} (${away}). Signals ahead turn green.`);
    res.json({ ok: true, simulated: true, activeRoute: routeDef, plan, medical: medicalView(run) });
  }));

  app.post('/api/medical/end', (req, res) => {
    endMedical(req.car, 'ended');
    res.json({ ok: true, simulated: true, medical: medicalView(null) });
  });

  // VIP movement (SOS menu → More): the car keeps driving with a purple dot on it that
  // every driver within 30 km sees, until its driver turns it off
  app.post('/api/vip/start', safe(async (req, res) => {
    const car = req.car;
    const sim = car.sim;
    const at = await currentPosition(sim, req.body?.latLng);
    let run = vipRuns.get(car.id);
    if (!run) {
      run = {
        id: `VIP-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        fromCarId: car.id,
        from: driverLabel(sim),
        phone: sim.user?.phone || null,
        startedAt: nowTimeStr(),
        latLng: at,
        positionAtMs: Date.now(),
        seenBy: new Map(), // carId -> { km, approaching }: cars within 30 km already told
      };
      vipRuns.set(car.id, run);
      pushNotification(sim, 'amber', 'VIP movement', 'VIP movement on: drivers within 30 km see your car in purple.');
    } else if (at) {
      run.latLng = at;
    }
    const now = Date.now();
    const reached = [...cars.values()].filter((c) => {
      if (c === car || now - c.lastSeenMs > CAR_ONLINE_MS) return false;
      const theirs = approxPosition(c.sim);
      return !theirs || !run.latLng || haversineKm(theirs, run.latLng) <= MEDICAL_RADIUS_KM;
    }).length;
    res.json({ ok: true, simulated: true, vip: vipView(run), reached });
  }));

  app.post('/api/vip/end', (req, res) => {
    endVip(req.car, 'ended');
    res.json({ ok: true, simulated: true, vip: vipView(null) });
  });

  /** Where the car is now: the phone's GPS fix when sent, else its spot on the route. */
  async function currentPosition(sim, fromLatLng) {
    return (
      validLatLng(fromLatLng) || (await locateHazard(sim, { atMyPosition: true }))?.latLng || approxPosition(sim)
    );
  }

  // Directions from where the car is now to a spot on the map (a chat message, a sighting)
  app.post('/api/route/to', safe(async (req, res) => {
    const car = req.car;
    const to = validLatLng(req.body?.latLng);
    if (!to) return res.status(400).json({ ok: false, message: 'Where to?' });
    const start = await currentPosition(car.sim, req.body?.fromLatLng);
    if (!start) return res.status(409).json({ ok: false, message: 'Your position is unknown.' });
    const label = String(req.body?.label || 'Shared location').slice(0, 60);
    const routeDef = buildRouteDefinition('My location', label, { from: { latLng: start }, to: { latLng: to } });
    dropResponder(car.id);
    const plan = startRoute(car, routeDef, { startDrive: false });
    res.json({ ok: true, simulated: true, activeRoute: routeDef, plan });
  }));

  // --- Nearby chat: drivers share what they see on the road ---
  // Each message is pinned where it was sent and reaches drivers within 30 km. Typing and
  // photos only while stopped; road news goes stale, so messages expire.
  const chat = []; // oldest first
  const CHAT_RADIUS_KM = 30;
  const CHAT_TTL_MS = { update: 3 * 60 * 60 * 1000, lookingfor: 24 * 60 * 60 * 1000, seen: 24 * 60 * 60 * 1000 };
  const CHAT_MAX = 2000;
  const CHAT_TEXT_MAX = 280;
  const CHAT_IMAGE_MAX_BYTES = 350 * 1024;
  const CHAT_GAP_MS = 4000; // between one driver's messages, against flooding
  const CHAT_HIDE_AFTER_REPORTS = 3;
  const chatBlocked = new Set(); // licence keys the admin blocked from posting

  function liveChat() {
    const now = Date.now();
    for (let i = chat.length - 1; i >= 0; i--) {
      if (now - chat[i].createdAtMs > CHAT_TTL_MS[chat[i].kind]) chat.splice(i, 1);
    }
    return chat;
  }

  function parseChatImage(dataUrl) {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!m) return null;
    const data = Buffer.from(m[2], 'base64');
    return data.length && data.length <= CHAT_IMAGE_MAX_BYTES ? { mime: m[1], data } : null;
  }

  function chatView(msg, car, me, nowMs) {
    const parent = msg.replyTo && chat.find((m) => m.id === msg.replyTo);
    return {
      id: msg.id,
      kind: msg.kind,
      from: msg.from,
      mine: msg.fromCarId === car.id,
      text: msg.text,
      hasImage: Boolean(msg.image),
      latLng: msg.latLng,
      distanceKm: me ? Number(haversineKm(me, msg.latLng).toFixed(1)) : null,
      ageSec: Math.round((nowMs - msg.createdAtMs) / 1000),
      replyTo: parent ? { id: parent.id, from: parent.from, text: parent.text, mine: parent.fromCarId === car.id } : null,
      seenCount: msg.kind === 'lookingfor' ? chat.filter((m) => m.kind === 'seen' && m.replyTo === msg.id).length : 0,
      seenByMe: msg.kind === 'lookingfor' && chat.some((m) => m.kind === 'seen' && m.replyTo === msg.id && m.fromCarId === car.id),
      reportedByMe: msg.reports.has(car.id),
    };
  }

  app.get('/api/chat', (req, res) => {
    const car = req.car;
    const nowMs = Date.now();
    const me = validLatLng([req.query.lat, req.query.lng]) || approxPosition(car.sim);
    const mineIds = new Set(chat.filter((m) => m.fromCarId === car.id).map((m) => m.id));
    const visible = liveChat().filter(
      (m) =>
        !m.hidden &&
        (m.fromCarId === car.id ||
          (m.replyTo && mineIds.has(m.replyTo)) || // someone saw what you are looking for
          (me && haversineKm(me, m.latLng) <= CHAT_RADIUS_KM))
    );
    res.json({
      ok: true,
      radiusKm: CHAT_RADIUS_KM,
      messages: visible.slice(-100).map((m) => chatView(m, car, me, nowMs)),
    });
  });

  app.get('/api/chat/:id/image', (req, res) => {
    const msg = chat.find((m) => m.id === req.params.id);
    // A hidden (reported) photo is still shown to the admin judging it
    const adminExpires = adminTokens.get(String(req.query.admin || ''));
    const isAdmin = Boolean(adminExpires && adminExpires > Date.now());
    if (!msg?.image || (msg.hidden && !isAdmin)) return res.status(404).end();
    res.set('Content-Type', msg.image.mime);
    res.set('Cache-Control', 'private, max-age=86400');
    res.send(msg.image.data);
  });

  app.post('/api/chat', safe(async (req, res) => {
    const car = req.car;
    const sim = car.sim;
    const user = sim.user || {};
    if (!user.authenticated || !user.verified) {
      return res.status(401).json({ ok: false, message: 'Sign in to chat.' });
    }
    if (chatBlocked.has(licenceKey(user.licenceNo))) {
      return res.status(403).json({ ok: false, message: 'You can’t post in the chat right now.' });
    }
    const body = req.body || {};
    const kind = ['update', 'lookingfor', 'seen'].includes(body.kind) ? body.kind : 'update';
    const parent = kind === 'seen' ? liveChat().find((m) => m.id === body.replyTo && m.kind === 'lookingfor' && !m.hidden) : null;
    if (kind === 'seen' && !parent) {
      return res.status(404).json({ ok: false, message: 'That post has ended.' });
    }
    // "I've seen this" is one tap, so it works while driving; typing and photos don't,
    // unless the phone's user said they're a passenger
    const primary = getPrimaryVehicle(sim);
    if (kind !== 'seen' && !body.passenger && primary?.speedKmh > 0) {
      return res.status(409).json({ ok: false, code: 'moving', message: 'Pull over to type. You can read and listen while driving.' });
    }
    const text = String(body.text || '').trim().slice(0, CHAT_TEXT_MAX);
    const image = body.image ? parseChatImage(body.image) : null;
    if (body.image && !image) {
      return res.status(400).json({ ok: false, message: 'That photo is too large or not a JPEG/PNG.' });
    }
    if (kind !== 'seen' && !text && !image) {
      return res.status(400).json({ ok: false, message: 'Write something or add a photo.' });
    }
    const nowMs = Date.now();
    if (nowMs - (car.lastChatMs || 0) < CHAT_GAP_MS) {
      return res.status(429).json({ ok: false, message: 'Wait a few seconds before the next message.' });
    }
    const latLng = await currentPosition(sim, body.latLng);
    if (!latLng) return res.status(409).json({ ok: false, message: 'Your position is unknown.' });

    car.lastChatMs = nowMs;
    const msg = {
      id: `CHAT-${nowMs}-${Math.floor(Math.random() * 10000)}`,
      kind,
      fromCarId: car.id,
      from: driverLabel(sim),
      licenceKey: licenceKey(user.licenceNo),
      text: kind === 'seen' ? text || 'I’ve seen this here' : text,
      image,
      latLng,
      replyTo: parent?.id || null,
      createdAtMs: nowMs,
      reports: new Set(),
    };
    chat.push(msg);
    if (chat.length > CHAT_MAX) chat.splice(0, chat.length - CHAT_MAX);

    if (parent) {
      const poster = cars.get(parent.fromCarId);
      if (poster) {
        const theirs = approxPosition(poster.sim);
        const away = theirs ? ` (${formatKmAway(haversineKm(theirs, latLng))})` : '';
        pushNotification(poster.sim, 'green', 'Chat', `${msg.from} has seen what you’re looking for${away}.`);
      }
    }
    res.json({ ok: true, message: chatView(msg, car, latLng, nowMs) });
  }));

  // Three reports from different drivers hide a message until the admin looks at it
  app.post('/api/chat/:id/report', (req, res) => {
    const msg = chat.find((m) => m.id === req.params.id);
    if (!msg) return res.status(404).json({ ok: false, message: 'Message not found.' });
    if (msg.fromCarId !== req.car.id) msg.reports.add(req.car.id);
    if (msg.reports.size >= CHAT_HIDE_AFTER_REPORTS) msg.hidden = true;
    res.json({ ok: true });
  });

  app.post('/api/chat/:id/delete', (req, res) => {
    const i = chat.findIndex((m) => m.id === req.params.id && m.fromCarId === req.car.id);
    if (i < 0) return res.status(404).json({ ok: false, message: 'Message not found.' });
    chat.splice(i, 1);
    res.json({ ok: true });
  });

  // --- Module 10: Parking & Fuel ---
  app.get('/api/facilities', (req, res) => {
    const sim = req.car.sim;
    res.json({ simulated: true, facilities: sim.facilities });
  });

  // --- Module 11: Payments & Toll ---
  app.get('/api/payments', (req, res) => {
    const sim = req.car.sim;
    const totalPending = sim.bills
      .filter((b) => b.status === 'pending')
      .reduce((acc, b) => acc + b.amountInr, 0);
    res.json({ simulated: true, bills: sim.bills, totalPendingInr: totalPending });
  });

  app.post('/api/payments/pay', (req, res) => {
    const sim = req.car.sim;
    const { billId } = req.body || {};
    const bill = sim.bills.find((b) => b.id === billId);
    if (!bill) return res.status(404).json({ ok: false, message: 'Bill not found' });
    bill.status = 'paid';
    bill.paidVia = 'Simulated QR UPI';
    bill.paidAt = nowTimeStr();
    pushNotification(sim, 'green', 'Payments', `Paid ₹${bill.amountInr} for ${bill.title} via QR.`);
    res.json({ ok: true, simulated: true, bill, bills: sim.bills });
  });

  app.post('/api/payments/toll', (req, res) => {
    const sim = req.car.sim;
    const bill = {
      id: `BILL-${Math.floor(100 + Math.random() * 899)}`,
      title: 'Manual Express Toll Deduction',
      category: 'toll',
      amountInr: CORRIDOR_INFO.tollFeeInr,
      status: 'paid',
      timestamp: nowTimeStr(),
      details: 'Exroute Smart Toll Plaza (Simulated Instant Pass)',
    };
    sim.bills.unshift(bill);
    pushNotification(sim, 'green', 'Payments', `Toll ₹${bill.amountInr} deducted.`);
    res.json({ ok: true, simulated: true, bill, bills: sim.bills });
  });

  // --- Module 12: Loading & Transport ---
  app.get('/api/loading', (req, res) => {
    const sim = req.car.sim;
    const primary = getPrimaryVehicle(sim);
    const typeMeta = VEHICLE_TYPES[primary?.vehicleType || 'car'];
    res.json({
      simulated: true,
      vehicleType: typeMeta,
      loadPct: primary?.loadPct ?? 0,
      bills: sim.bills.filter((b) => b.category === 'transport' || b.category === 'penalty'),
    });
  });

  app.post('/api/loading/bill', (req, res) => {
    const sim = req.car.sim;
    const { cargoName = 'Commercial Freight', weightKg = 4500, distanceKm = 18 } = req.body || {};
    const primary = getPrimaryVehicle(sim);
    const typeMeta = VEHICLE_TYPES[primary?.vehicleType || 'truck'];
    const loadPct = Math.round((Number(weightKg) / typeMeta.maxLoadKg) * 100);
    if (primary) primary.loadPct = clamp(loadPct, 0, 150);

    const isHeavy = typeMeta.id === 'truck' || typeMeta.id === 'bus';
    const overloaded = isHeavy && loadPct > 100;
    const baseAmount = Math.round(Number(weightKg) * 0.12 + Number(distanceKm) * 28);
    const penalty = overloaded ? 500 : 0;

    const bill = {
      id: `LOAD-${Math.floor(100 + Math.random() * 899)}`,
      title: `Transport Waybill: ${cargoName}`,
      category: overloaded ? 'penalty' : 'transport',
      amountInr: baseAmount + penalty,
      status: 'pending',
      timestamp: nowTimeStr(),
      details: `${weightKg} kg (${loadPct}% of ${typeMeta.maxLoadKg} kg limit) • ${distanceKm} km${
        overloaded ? ' • Includes ₹500 overload surcharge' : ''
      }`,
      overloaded,
      loadPct,
    };

    sim.bills.unshift(bill);
    pushNotification(sim, 
      overloaded ? 'red' : 'green',
      'Loading',
      overloaded
        ? `OVERLOAD (${loadPct}%): Waybill ${bill.id} generated with penalty.`
        : `Waybill ${bill.id} generated (${loadPct}% load).`
    );

    res.json({ ok: true, simulated: true, bill, overloaded, loadPct });
  });

  // --- Admin console (/admin): every car on the app, and the system switches ---
  // Signed in with ADMIN_PASSWORD; drivers never see any of this.
  const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'vegatha-admin';
  if (!process.env.ADMIN_PASSWORD && process.env.DRIVERS_FILE !== 'off') {
    console.warn('ADMIN_PASSWORD is not set; the admin console uses the default password "vegatha-admin".');
  }
  const ADMIN_SESSION_MS = 12 * 60 * 60 * 1000;
  const adminTokens = new Map(); // token -> expiry time

  function safeEqual(a, b) {
    const x = Buffer.from(String(a));
    const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  }

  app.post('/api/admin/login', (req, res) => {
    if (!safeEqual(req.body?.password || '', ADMIN_PASSWORD)) {
      return res.status(401).json({ ok: false, message: 'Wrong admin password.' });
    }
    const token = crypto.randomBytes(24).toString('hex');
    adminTokens.set(token, Date.now() + ADMIN_SESSION_MS);
    res.json({ ok: true, token });
  });

  // Everything else under /api/admin needs a signed-in admin
  app.use('/api/admin', (req, res, next) => {
    const token = req.get('X-Vegatha-Admin') || '';
    const expires = adminTokens.get(token);
    if (!expires || expires < Date.now()) {
      adminTokens.delete(token);
      return res.status(401).json({ ok: false, message: 'Admin sign-in needed.' });
    }
    req.adminToken = token;
    next();
  });

  app.post('/api/admin/logout', (req, res) => {
    adminTokens.delete(req.adminToken);
    res.json({ ok: true });
  });

  function resetCar(car) {
    car.sim = createInitialSimulationState();
    Object.assign(car.sim.adminControls, fleetControls);
    upgradeToRoadDistance(car.sim);
    clearEmergency(car.id, 'SOS ended');
    endMedical(car, 'reset');
    endVip(car, 'reset');
    rememberSession(car); // a reset signs the driver out
  }

  function adminCarView(car, nowMs) {
    const sim = car.sim;
    const primary = getPrimaryVehicle(sim);
    const route = sim.activeRoute || createDefaultActiveRoute();
    const user = sim.user || {};
    return {
      carId: car.id,
      online: nowMs - car.lastSeenMs < CAR_ONLINE_MS,
      lastSeenSec: Math.round((nowMs - car.lastSeenMs) / 1000),
      driver: {
        name: user.name,
        licenceNo: user.licenceNo,
        phone: user.phone,
        photo: user.photo,
        signedIn: Boolean(user.authenticated && user.verified),
      },
      vehicle: primary ? enrichVehicle(primary, nowMs, sim.adminControls, route) : null,
      latLng: approxPosition(sim),
      route: { from: route.from, to: route.to, travelMode: route.travelMode || 'car', totalLengthM: route.totalLengthM },
      simPace: sim.simPace,
      sosState: sim.sosState,
      hazardAlerts: (sim.hazardAlerts || []).filter((a) => a.status === 'new').length,
      notifications: sim.notifications.slice(0, 15),
    };
  }

  app.get('/api/admin/fleet', (_req, res) => {
    const nowMs = Date.now();
    const list = [...cars.values()]
      .filter((c) => c.id !== 'default') // the smoke-test / curl car
      .map((c) => adminCarView(c, nowMs))
      .sort((a, b) => Number(b.sosState?.active) - Number(a.sosState?.active) || a.lastSeenSec - b.lastSeenSec);
    res.json({
      ok: true,
      serverTimeMs: nowMs,
      cars: list,
      controls: { ...INITIAL_ADMIN_CONTROLS, ...fleetControls },
      emergencies: [...emergencies.values()].map(({ fromCarId, from, reason, latLng, triggeredAt, responders }) => ({
        carId: fromCarId,
        from,
        reason,
        latLng,
        triggeredAt,
        responders: responders.map((r) => r.name),
      })),
      hazards: activeHazards().map(({ id, from, message, place, latLng }) => ({ id, from, message, place, latLng })),
    });
  });

  // A system switch for every car at once
  app.patch('/api/admin/controls', (req, res) => {
    const { key, value } = req.body || {};
    if (!key || !(key in INITIAL_ADMIN_CONTROLS)) {
      return res.status(400).json({ ok: false, message: 'Unknown admin control key' });
    }
    const current = { ...INITIAL_ADMIN_CONTROLS, ...fleetControls }[key];
    const nextVal = value !== undefined ? Boolean(value) : !current;
    fleetControls[key] = nextVal;
    for (const car of cars.values()) {
      car.sim.adminControls[key] = nextVal;
      pushNotification(car.sim, nextVal ? 'green' : 'amber', 'Admin', `'${key}' switched ${nextVal ? 'ON' : 'OFF'}.`);
    }
    res.json({ ok: true, controls: { ...INITIAL_ADMIN_CONTROLS, ...fleetControls } });
  });

  function adminCar(req, res) {
    const car = cars.get(req.params.carId);
    if (!car) res.status(404).json({ ok: false, message: 'That car is no longer on the app.' });
    return car;
  }

  // The sensor simulator: speed, tyres, fuel, seat belt and so on show up live on the driver's phone
  app.patch('/api/admin/cars/:carId/telemetry', (req, res) => {
    const car = adminCar(req, res);
    if (!car) return;
    const vehicle = applyTelemetry(car.sim, req.body || {});
    if (!vehicle) return res.status(404).json({ ok: false, message: 'Primary vehicle missing' });
    res.json({ ok: true, vehicle });
  });

  app.post('/api/admin/cars/:carId/sos/resolve', (req, res) => {
    const car = adminCar(req, res);
    if (!car) return;
    const sim = car.sim;
    sim.sosState = { active: false, triggeredAt: null, message: null, contactNotified: false, ambulancePriorityActive: false };
    sim.adminControls.ambulancePriorityMode = Boolean(fleetControls.ambulancePriorityMode);
    clearEmergency(car.id);
    pushNotification(sim, 'green', 'SOS', 'Your SOS was closed by the control room.');
    res.json({ ok: true });
  });

  app.get('/api/admin/chat', (_req, res) => {
    const nowMs = Date.now();
    res.json({
      ok: true,
      messages: liveChat()
        .slice(-300)
        .reverse()
        .map((m) => ({
          id: m.id,
          kind: m.kind,
          from: m.from,
          licenceKey: m.licenceKey,
          text: m.text,
          hasImage: Boolean(m.image),
          latLng: m.latLng,
          ageSec: Math.round((nowMs - m.createdAtMs) / 1000),
          reports: m.reports.size,
          hidden: Boolean(m.hidden),
          blocked: chatBlocked.has(m.licenceKey),
        })),
      blocked: [...chatBlocked],
    });
  });

  app.post('/api/admin/chat/:id/delete', (req, res) => {
    const i = chat.findIndex((m) => m.id === req.params.id);
    if (i < 0) return res.status(404).json({ ok: false, message: 'Message not found.' });
    chat.splice(i, 1);
    res.json({ ok: true });
  });

  app.post('/api/admin/chat/:id/restore', (req, res) => {
    const msg = chat.find((m) => m.id === req.params.id);
    if (!msg) return res.status(404).json({ ok: false, message: 'Message not found.' });
    msg.hidden = false;
    msg.reports.clear();
    res.json({ ok: true });
  });

  // Blocking stops a driver posting; their messages so far go too
  app.post('/api/admin/chat/block', (req, res) => {
    const key = licenceKey(req.body?.licenceKey || '');
    if (!key) return res.status(400).json({ ok: false, message: 'Which driver?' });
    if (req.body?.blocked === false) {
      chatBlocked.delete(key);
    } else {
      chatBlocked.add(key);
      for (let i = chat.length - 1; i >= 0; i--) if (chat[i].licenceKey === key) chat.splice(i, 1);
    }
    res.json({ ok: true, blocked: [...chatBlocked] });
  });

  app.post('/api/admin/cars/:carId/reset', (req, res) => {
    const car = adminCar(req, res);
    if (!car) return;
    resetCar(car);
    res.json({ ok: true });
  });

  // --- Demo Reset ---
  app.post('/api/demo/reset', (req, res) => {
    resetCar(req.car);
    res.json({ ok: true, simulated: true, message: 'Simulation state reset to demo baseline.' });
  });

  // --- Serve built React client in production if available ---
  const clientDistPath = path.resolve(__dirname, '../client/dist');
  if (fs.existsSync(clientDistPath)) {
    app.use(express.static(clientDistPath));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      res.sendFile(path.join(clientDistPath, 'index.html'));
    });
  }

  return app;
}

// Start listening when invoked directly
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const PORT = Number(process.env.PORT) || 4000;
  const storage = await openStorage().catch((err) => {
    console.warn('Could not open the database; using the JSON files in server/data/ instead.', err.message);
    return null;
  });
  if (storage) console.log('Drivers, sessions and the lookup cache are stored in Postgres.');
  const app = createApp({ storage });
  app.listen(PORT, () => {
    console.log(`Exroute Vegatha iBox Simulation API running at http://localhost:${PORT}`);
  });

  // Look up the main routes' real signals in the background, so drivers on them never wait.
  // Saved routes are quick; PRELOAD_ROUTES=off skips it.
  if (process.env.PRELOAD_ROUTES !== 'off' && process.env.ROAD_DISTANCE !== 'off') {
    preloadMainRoutes({
      log: (r) =>
        console.log(
          `Signals preload: ${r.route} — ${r.signals == null ? 'not available yet' : `${r.signals} signals`}` +
            `${r.missingStretches ? ` (${r.missingStretches} stretch(es) to retry)` : ''}`
        ),
    }).catch((err) => console.warn('Signals preload stopped:', err.message));
  }
}
