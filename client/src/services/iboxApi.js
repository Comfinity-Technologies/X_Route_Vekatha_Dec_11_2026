import {
  CORRIDOR_INFO,
  JUNCTIONS,
  LOCKED_LOCATIONS,
  ROUTE_WAYPOINTS,
  VEHICLE_TYPES,
} from '@shared/lockedData.js';
import {
  advanceSimulationTick,
  applyRealSignals,
  applyRoadDistance,
  applyTravelMode,
  attemptVehicleLock,
  clamp,
  computePreTravelPlan,
  createDefaultActiveRoute,
  createInitialSimulationState,
  enrichVehicle,
  getSignalState as computeSignalState,
  wantsRealSignals,
} from '@shared/simulation.js';
import { fetchRoadSignals, measureRoadDistance } from '@shared/roadRoute.js';
import { buildRouteDefinitionAnywhere, suggestPlaces } from '@shared/geocode.js';
import {
  authenticateDriver,
  createDriverRegistry,
  publicProfile,
  registerDriver,
  updateDriverPhoto,
} from '@shared/auth.js';

const STORAGE_KEY = 'vegatha_ibox_offline_state_v1';
const MODE_KEY = 'vegatha_ibox_mode_v1';
const DRIVERS_KEY = 'vegatha_ibox_drivers_v1';
const CAR_KEY = 'vegatha_ibox_car_v1';

// Each browser tab is its own car on the server (own driver, route and fleet), so two
// laptops — or two tabs on one laptop — can message each other over V2V.
// sessionStorage keeps the car across reloads without sharing it with a second tab.
function loadCarId() {
  try {
    let id = sessionStorage.getItem(CAR_KEY);
    if (!id) {
      id = `car-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      sessionStorage.setItem(CAR_KEY, id);
    }
    return id;
  } catch {
    return 'default';
  }
}
const CAR_ID = loadCarId();

let offlineState = loadOfflineState();
let offlineDrivers = loadOfflineDrivers();
upgradeOfflineRoadDistance();
// The live server when it answers, the offline copy when it doesn't. A demo switch used
// to force one or the other; forget any choice it saved.
try {
  localStorage.removeItem(MODE_KEY);
} catch {
  // storage blocked: nothing saved to forget
}
let activeConnection = 'checking'; // 'api' | 'offline' | 'checking'
// A busy phone (map, voice, Wi-Fi) can miss a poll or two. Within this window after the
// server last answered, a failed poll keeps the last data instead of dropping to the
// offline engine — whose separate, signed-out driver would bounce you to the login page.
const API_GRACE_MS = 30000;
let lastApiOkMs = 0;
let lastApiUser = null; // the signed-in driver as the server last reported them
let lastTickMs = Date.now();

function loadOfflineState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.fleet)) return parsed;
    }
  } catch {
    // ignore corrupted storage
  }
  return createInitialSimulationState();
}

// Same as the server: swap the estimated route length for the real driving distance
// once OSRM answers (cached after the first lookup, so it also works offline later)
function upgradeOfflineRoadDistance() {
  const route = offlineState.activeRoute;
  if (!route) return;
  // A saved route may already be measured but still carry simulated signals
  if (route.distanceSource === 'road') {
    upgradeOfflineSignals(route);
    return;
  }
  measureRoadDistance(route).then((roadM) => {
    if (offlineState.activeRoute !== route || !applyRoadDistance(route, roadM)) return;
    pushOfflineNotification(
      'green',
      'Route Planner',
      `${route.from} → ${route.to} measured on real roads: ${(roadM / 1000).toFixed(1)} km.`
    );
    persistOfflineState();
    upgradeOfflineSignals(route);
  });
}

// Then move the signals to where OpenStreetMap says the real traffic lights are
function upgradeOfflineSignals(route) {
  if (!wantsRealSignals(route)) return;
  fetchRoadSignals(route).then((found) => {
    if (offlineState.activeRoute !== route) return;
    if (applyRealSignals(route, found)) {
      pushOfflineNotification(
        'green',
        'Route Planner',
        `${route.junctions.length} real traffic signals placed from OpenStreetMap (timings assigned).`
      );
      persistOfflineState();
    } else if (found) {
      pushOfflineNotification('amber', 'Route Planner', 'No mapped traffic signals on this road — keeping simulated ones.');
    }
  });
}

// Offline mode keeps its own driver accounts in this browser
function loadOfflineDrivers() {
  try {
    const parsed = JSON.parse(localStorage.getItem(DRIVERS_KEY) || 'null');
    if (Array.isArray(parsed) && parsed.length) return parsed;
  } catch {
    // corrupted storage — start from the demo driver
  }
  return createDriverRegistry();
}

function persistOfflineDrivers() {
  try {
    localStorage.setItem(DRIVERS_KEY, JSON.stringify(offlineDrivers));
  } catch {
    // ignore storage quota errors
  }
}

function signInOfflineDriver(account) {
  offlineState.user = {
    ...publicProfile(account),
    authenticated: true,
    verified: false,
    verificationMethods: { otp: false, fingerprint: false, face: false, qr: false },
  };
  const primary = offlineState.fleet.find((v) => v.isPrimary);
  if (primary) {
    primary.driverName = account.name;
    primary.plate = account.vehiclePlate;
    if (VEHICLE_TYPES[account.vehicleType]) primary.vehicleType = account.vehicleType;
  }
  persistOfflineState();
  return offlineState.user;
}

function persistOfflineState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(offlineState));
  } catch {
    // ignore storage quota errors
  }
}

function tickOfflineIfNeeded() {
  const now = Date.now();
  const deltaSec = (now - lastTickMs) / 1000;
  if (deltaSec >= 0.45) {
    advanceSimulationTick(offlineState, Math.min(deltaSec, 1.5));
    lastTickMs = now;
    persistOfflineState();
  }
}

function nowTimeStr() {
  return new Date().toTimeString().slice(0, 8);
}

function pushOfflineNotification(level, moduleName, text) {
  offlineState.notifications.unshift({
    id: `N-${Date.now()}-${Math.floor(Math.random() * 999)}`,
    level,
    module: moduleName,
    text,
    timestamp: nowTimeStr(),
  });
  if (offlineState.notifications.length > 35) offlineState.notifications.length = 35;
}

export function getActiveConnection() {
  return activeConnection;
}

async function apiFetch(path, options = {}) {
  // Polls fail fast so a dead server drops to offline quickly; calls that look up places
  // or roads online (route planning, hazards, detours) pass a longer timeoutMs
  const { timeoutMs = 4000, ...fetchOptions } = options;
  const isPoll = !fetchOptions.method || fetchOptions.method === 'GET';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(path, {
      ...fetchOptions,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'X-Vegatha-Car': CAR_ID,
        ...(fetchOptions.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    activeConnection = 'api';
    lastApiOkMs = Date.now();
    if (data?.user) lastApiUser = data.user;
    return { status: res.status, ok: res.ok, data };
  } catch (err) {
    // A missed poll while the server was answering moments ago: not an outage yet
    if (isPoll && Date.now() - lastApiOkMs < API_GRACE_MS) {
      err.transient = true;
      throw err;
    }
    activeConnection = 'offline';
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function withFallback(apiCall, offlineCall) {
  try {
    return await apiCall();
  } catch (err) {
    if (err?.transient) throw err;
    activeConnection = 'offline';
    tickOfflineIfNeeded();
    return offlineCall();
  }
}

export const iboxApi = {
  async checkHealth() {
    return withFallback(
      async () => {
        const res = await apiFetch('/api/health');
        return { ...res.data, connection: 'api' };
      },
      () => ({
        ok: true,
        service: 'Offline Local Simulation Engine',
        mode: 'SIMULATED_DATA',
        connection: 'offline',
        serverTimeMs: Date.now(),
      })
    );
  },

  async getCorridor() {
    return withFallback(
      async () => (await apiFetch('/api/corridor')).data,
      () => {
        const activeRoute = offlineState.activeRoute || createDefaultActiveRoute();
        const preTravelPlan = computePreTravelPlan(
          activeRoute,
          activeRoute.cruiseSpeedKmh || 50,
          Date.now(),
          offlineState.adminControls.ambulancePriorityMode,
          { greenWave: offlineState.adminControls.greenWave !== false }
        );
        return {
          simulated: true,
          corridor: CORRIDOR_INFO,
          activeRoute,
          preTravelPlan,
          lockedLocations: LOCKED_LOCATIONS,
          waypoints: activeRoute.waypoints || ROUTE_WAYPOINTS,
          vehicleTypes: VEHICLE_TYPES,
        };
      }
    );
  },

  async planRoute(payload) {
    return withFallback(
      async () =>
        (await apiFetch('/api/route/plan', { method: 'POST', body: JSON.stringify(payload), timeoutMs: 25000 }))
          .data,
      async () => {
        const { from = 'Coimbatore', to = 'Chennai', cruiseSpeedKmh = 50, startDrive } = payload || {};
        const routeDef = await buildRouteDefinitionAnywhere(from, to, {
          fromLatLng: payload?.fromLatLng,
          toLatLng: payload?.toLatLng,
        });
        const primary = offlineState.fleet.find((v) => v.isPrimary);
        routeDef.cruiseSpeedKmh = clamp(Number(cruiseSpeedKmh) || 50, 20, 80);
        applyTravelMode(routeDef, primary, payload?.travelMode);
        offlineState.activeRoute = routeDef;
        offlineState.tollPassed = false;
        upgradeOfflineRoadDistance();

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
          offlineState.adminControls.ambulancePriorityMode,
          { greenWave: offlineState.adminControls.greenWave !== false }
        );
        pushOfflineNotification(
          'green',
          'Route Planner',
          `Planned ${routeDef.from} → ${routeDef.to} (${plan.totalDistanceLabel}, ${plan.totalSignals} signals).`
        );
        persistOfflineState();
        return { ok: true, simulated: true, activeRoute: routeDef, plan };
      }
    );
  },

  async getSignalState(junctionId) {
    return withFallback(
      async () => (await apiFetch(`/api/signals/${junctionId}`)).data.signal,
      () => {
        const activeRoute = offlineState.activeRoute || createDefaultActiveRoute();
        const junctions = activeRoute.junctions || JUNCTIONS;
        const j = junctions.find((item) => item.id === junctionId) || junctions[0];
        return computeSignalState(j, Date.now(), offlineState.adminControls.ambulancePriorityMode);
      }
    );
  },

  async getSignals() {
    return withFallback(
      async () => (await apiFetch('/api/signals')).data,
      () => {
        const activeRoute = offlineState.activeRoute || createDefaultActiveRoute();
        const junctions = activeRoute.junctions || JUNCTIONS;
        return {
          simulated: true,
          serverTimeMs: Date.now(),
          ambulancePriorityMode: offlineState.adminControls.ambulancePriorityMode,
          signals: junctions.map((j) =>
            computeSignalState(j, Date.now(), offlineState.adminControls.ambulancePriorityMode)
          ),
        };
      }
    );
  },

  async getVehicles() {
    return withFallback(
      async () => (await apiFetch('/api/vehicles')).data,
      () => {
        const nowMs = Date.now();
        const activeRoute = offlineState.activeRoute || createDefaultActiveRoute();
        return {
          simulated: true,
          serverTimeMs: nowMs,
          simPace: offlineState.simPace || '1x',
          controls: offlineState.adminControls,
          vehicles: offlineState.fleet.map((v) =>
            enrichVehicle(v, nowMs, offlineState.adminControls, activeRoute)
          ),
        };
      }
    );
  },

  async getSession() {
    return withFallback(
      async () => (await apiFetch('/api/auth/session')).data,
      () => {
        // The server really is gone: carry its signed-in driver over to the offline engine
        // rather than signing them out
        if (!offlineState.user?.authenticated && lastApiUser?.authenticated) {
          offlineState.user = structuredClone(lastApiUser);
          persistOfflineState();
        }
        return { ok: true, simulated: true, user: offlineState.user };
      }
    );
  },

  async login(payload) {
    return withFallback(
      async () => (await apiFetch('/api/auth/login', { method: 'POST', body: JSON.stringify(payload) })).data,
      () => {
        const result = authenticateDriver(offlineDrivers, payload?.licenceNo, payload?.password);
        if (!result.ok) return { ok: false, message: result.message };
        const user = signInOfflineDriver(result.account);
        pushOfflineNotification(
          'green',
          'Auth',
          `Licensed driver ${user.name} (${user.licenceNo}) signed in (offline).`
        );
        return { ok: true, simulated: true, user };
      }
    );
  },

  async register(payload) {
    return withFallback(
      async () =>
        (await apiFetch('/api/auth/register', { method: 'POST', body: JSON.stringify(payload), timeoutMs: 8000 }))
          .data,
      () => {
        const result = registerDriver(offlineDrivers, payload);
        if (!result.ok) return { ok: false, message: result.message };
        persistOfflineDrivers();
        const user = signInOfflineDriver(result.account);
        pushOfflineNotification('green', 'Auth', `Licensed driver ${user.name} registered (offline).`);
        return { ok: true, simulated: true, user };
      }
    );
  },

  async updatePhoto(photo) {
    return withFallback(
      async () =>
        (await apiFetch('/api/auth/photo', { method: 'POST', body: JSON.stringify({ photo }), timeoutMs: 8000 }))
          .data,
      () => {
        if (!offlineState.user.authenticated) return { ok: false, message: 'Please log in first.' };
        const result = updateDriverPhoto(offlineDrivers, offlineState.user.licenceNo, photo);
        if (!result.ok) return { ok: false, message: result.message };
        persistOfflineDrivers();
        offlineState.user.photo = result.account.photo;
        persistOfflineState();
        return { ok: true, simulated: true, user: offlineState.user };
      }
    );
  },

  async verify(method, code) {
    return withFallback(
      async () => {
        const res = await apiFetch('/api/auth/verify', {
          method: 'POST',
          body: JSON.stringify({ method, code }),
        });
        return res.data;
      },
      () => {
        if (!offlineState.user.authenticated) {
          return { ok: false, message: 'Please log in or sign up first.' };
        }
        if (method === 'otp' && String(code || '').trim() !== '1234') {
          return { ok: false, message: 'Demo OTP is 1234.' };
        }
        if (offlineState.user.verificationMethods && method in offlineState.user.verificationMethods) {
          offlineState.user.verificationMethods[method] = true;
        }
        offlineState.user.verified = true;
        pushOfflineNotification('green', 'Verification', `Mock ${method.toUpperCase()} verified.`);
        persistOfflineState();
        return { ok: true, simulated: true, method, user: offlineState.user };
      }
    );
  },

  async logout() {
    return withFallback(
      async () => (await apiFetch('/api/auth/logout', { method: 'POST' })).data,
      () => {
        offlineState.user.authenticated = false;
        offlineState.user.verified = false;
        offlineState.user.verificationMethods = {
          otp: false,
          fingerprint: false,
          face: false,
          qr: false,
        };
        persistOfflineState();
        return { ok: true, simulated: true, user: offlineState.user };
      }
    );
  },

  async updateTelemetry(patch) {
    return withFallback(
      async () =>
        (await apiFetch('/api/vehicle/telemetry', { method: 'PATCH', body: JSON.stringify(patch) })).data,
      () => {
        const primary = offlineState.fleet.find((v) => v.isPrimary);
        const activeRoute = offlineState.activeRoute || createDefaultActiveRoute();
        const routeLenM = activeRoute.totalLengthM || CORRIDOR_INFO.totalLengthM;
        if (patch.endTrip && primary) {
          if (offlineState.activeRoute) offlineState.activeRoute.ended = true;
          primary.liveLocation = false;
          primary.speedKmh = 0;
          delete primary.waitingAtSignal;
        }

        if (patch.simPace && ['auto', '1x', '10x', '50x'].includes(patch.simPace)) {
          offlineState.simPace = patch.simPace;
        }
        if (primary) {
          if (patch.vehicleType && VEHICLE_TYPES[patch.vehicleType]) primary.vehicleType = patch.vehicleType;
          if (patch.speedKmh !== undefined) {
            primary.speedKmh = clamp(Number(patch.speedKmh) || 0, 0, 120);
            // A manual speed change overrides any red-light wait
            delete primary.waitingAtSignal;
            delete primary.cruiseKmh;
            delete primary.greenWaveCruise; // a new speed from the driver; the green wave eases from it
            // Changed mid-drive (not setting off): held as the driver's own speed, see speedAdvisory
            if (patch.liveLocation === undefined && primary.speedKmh > 0) primary.manualSpeed = true;
            else delete primary.manualSpeed;
          }
          if (patch.seatBelt !== undefined) primary.seatBelt = Boolean(patch.seatBelt);
          if (patch.doorOpen !== undefined) primary.doorOpen = Boolean(patch.doorOpen);
          if (patch.tyrePsi !== undefined) primary.tyrePsi = clamp(Number(patch.tyrePsi) || 0, 10, 45);
          if (patch.fuelPct !== undefined) primary.fuelPct = clamp(Number(patch.fuelPct) || 0, 0, 100);
          if (patch.slopeDeg !== undefined) primary.slopeDeg = clamp(Number(patch.slopeDeg) || 0, 0, 35);
          if (patch.loadPct !== undefined) primary.loadPct = clamp(Number(patch.loadPct) || 0, 0, 150);
          if (patch.liveLocation !== undefined) primary.liveLocation = Boolean(patch.liveLocation);
          if (patch.gpsMode !== undefined) {
            primary.gpsMode = Boolean(patch.gpsMode);
            delete primary.greenBands; // worked out at the demo's pace, not for real driving
            if (primary.gpsMode) primary.direction = 1;
          }
          if (patch.activeLoc && LOCKED_LOCATIONS[patch.activeLoc]) {
            primary.activeLoc = patch.activeLoc;
            if (!primary.liveLocation || patch.snapToLoc) {
              primary.progress = LOCKED_LOCATIONS[patch.activeLoc].progress;
              primary.direction = patch.activeLoc === 'LOC-2' ? -1 : 1;
            }
          }
          if (patch.progress !== undefined) primary.progress = clamp(Number(patch.progress) || 0, 0, 1);
          if (patch.jumpBeforeNextSignalM !== undefined) {
            const targetGapM = Math.max(100, Number(patch.jumpBeforeNextSignalM) || 1500);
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
          if (primary.locked && primary.speedKmh > 0) primary.speedKmh = 0;
        }
        persistOfflineState();
        return {
          ok: true,
          simulated: true,
          vehicle: enrichVehicle(
            primary,
            Date.now(),
            offlineState.adminControls,
            offlineState.activeRoute
          ),
        };
      }
    );
  },

  async requestLock(wantLocked) {
    return withFallback(
      async () => {
        const res = await apiFetch('/api/vehicle/lock', {
          method: 'POST',
          body: JSON.stringify({ locked: wantLocked }),
        });
        return res.data;
      },
      () => {
        const primary = offlineState.fleet.find((v) => v.isPrimary);
        const result = attemptVehicleLock(primary, wantLocked);
        if (result.ok) {
          primary.locked = result.locked;
          if (primary.locked) primary.speedKmh = 0;
          pushOfflineNotification('green', 'Lock Interlock', result.reason);
        } else {
          pushOfflineNotification('red', 'Lock Interlock', result.reason);
        }
        persistOfflineState();
        return {
          ...result,
          simulated: true,
          vehicle: enrichVehicle(
            primary,
            Date.now(),
            offlineState.adminControls,
            offlineState.activeRoute
          ),
        };
      }
    );
  },

  async getV2V() {
    return withFallback(
      async () => (await apiFetch('/api/v2v')).data,
      () => ({
        simulated: true,
        enabled: offlineState.adminControls.v2vBroadcast,
        messages: offlineState.v2vLog,
        hazardAlerts: [], // other cars are only reachable through the server
        emergencies: [],
        carsOnline: 1,
      })
    );
  },

  // `hazard` ({ place } or { atMyPosition: true }) pins the message to a spot on the road
  async pingV2V(message, level = 'amber', hazard = null) {
    return withFallback(
      async () =>
        (
          await apiFetch('/api/v2v/ping', {
            method: 'POST',
            body: JSON.stringify({ message, level, ...(hazard || {}) }),
            timeoutMs: 20000,
          })
        ).data,
      () => {
        if (!offlineState.adminControls.v2vBroadcast) {
          return {
            ok: false,
            simulated: true,
            message: 'V2V Mesh is muted by admin — broadcast not sent.',
            messages: offlineState.v2vLog,
          };
        }
        const primary = offlineState.fleet.find((v) => v.isPrimary);
        const entry = {
          id: `V2V-${Date.now()}`,
          from: `${primary.id} (${primary.callsign})`,
          to: 'Nearby Corridor Units',
          level,
          message: message || 'Hazard braking alert broadcasted to nearby vehicles.',
          timestamp: nowTimeStr(),
        };
        offlineState.v2vLog.unshift(entry);
        pushOfflineNotification(level, 'V2V Mesh', `${entry.from}: ${entry.message}`);
        persistOfflineState();
        return { ok: true, simulated: true, entry, delivered: 0, messages: offlineState.v2vLog };
      }
    );
  },

  // Hazard alerts come from other cars through the server, so these have no offline twin
  async avoidHazard(hazardId) {
    const res = await apiFetch('/api/route/avoid', {
      method: 'POST',
      body: JSON.stringify({ hazardId }),
      timeoutMs: 60000,
    });
    return res.data;
  },

  async dismissHazard(hazardId) {
    const res = await apiFetch('/api/v2v/hazard/dismiss', {
      method: 'POST',
      body: JSON.stringify({ hazardId }),
    });
    return res.data;
  },

  async getSOS() {
    return withFallback(
      async () => (await apiFetch('/api/sos')).data,
      () => ({
        simulated: true,
        sosState: offlineState.sosState,
        emergencyContact: {
          name: offlineState.user.emergencyContactName,
          phone: offlineState.user.emergencyContactPhone,
        },
        emergencyServices: offlineState.emergencyServices,
      })
    );
  },

  // `latLng` is the phone's GPS fix when it has one; other drivers see the SOS there
  async triggerSOS(reason, ambulancePriority = true, latLng = null) {
    return withFallback(
      async () =>
        (
          await apiFetch('/api/sos/trigger', {
            method: 'POST',
            body: JSON.stringify({ reason, ambulancePriority, latLng }),
            timeoutMs: 20000,
          })
        ).data,
      () => {
        const primary = offlineState.fleet.find((v) => v.isPrimary);
        if (primary) primary.speedKmh = 0;
        offlineState.sosState = {
          active: true,
          triggeredAt: nowTimeStr(),
          message: reason || 'Driver pressed SOS panic button',
          contactNotified: true,
          ambulancePriorityActive: Boolean(ambulancePriority),
        };
        if (ambulancePriority) offlineState.adminControls.ambulancePriorityMode = true;
        pushOfflineNotification('red', 'SOS', `SOS ACTIVE: ${offlineState.sosState.message}`);
        persistOfflineState();
        return { ok: true, simulated: true, sosState: offlineState.sosState };
      }
    );
  },

  async resolveSOS() {
    return withFallback(
      async () => (await apiFetch('/api/sos/resolve', { method: 'POST' })).data,
      () => {
        offlineState.sosState = {
          active: false,
          triggeredAt: null,
          message: null,
          contactNotified: false,
          ambulancePriorityActive: false,
        };
        offlineState.adminControls.ambulancePriorityMode = false;
        pushOfflineNotification('green', 'SOS', 'SOS alert cleared.');
        persistOfflineState();
        return { ok: true, simulated: true, sosState: offlineState.sosState };
      }
    );
  },

  // Nearby chat lives on the server (it is between drivers), so it has no offline copy
  async getChat(latLng = null) {
    try {
      const q = latLng ? `?lat=${latLng[0]}&lng=${latLng[1]}` : '';
      const res = await apiFetch(`/api/chat${q}`);
      return res.ok ? res.data : { ok: false, offline: false, messages: [] };
    } catch {
      return { ok: false, offline: true, messages: [] };
    }
  },

  // { kind: 'update' | 'lookingfor' | 'seen', text, image (data URL), replyTo, latLng }
  /** Place suggestions for a search box: through the server (it holds the API key); offline, straight from the free services. */
  async suggestPlaces(query, { near, signal } = {}) {
    const params = new URLSearchParams({ q: query });
    if (near) {
      params.set('lat', String(near[0]));
      params.set('lon', String(near[1]));
    }
    try {
      const res = await fetch(`/api/places/suggest?${params}`, { signal, headers: { 'X-Vegatha-Car': CAR_ID } });
      if (res.ok) return (await res.json()).results || [];
    } catch {
      if (signal?.aborted) return [];
    }
    return suggestPlaces(query, { near, signal });
  },

  async sendChat(payload) {
    const res = await apiFetch('/api/chat', { method: 'POST', body: JSON.stringify(payload), timeoutMs: 20000 });
    return res.data;
  },

  async reportChat(id) {
    return (await apiFetch(`/api/chat/${encodeURIComponent(id)}/report`, { method: 'POST' })).data;
  },

  async deleteChat(id) {
    return (await apiFetch(`/api/chat/${encodeURIComponent(id)}/delete`, { method: 'POST' })).data;
  },

  // Directions from where the car is now to a spot someone shared
  async routeTo(latLng, label, fromLatLng = null) {
    const res = await apiFetch('/api/route/to', {
      method: 'POST',
      body: JSON.stringify({ latLng, label, fromLatLng }),
      timeoutMs: 20000,
    });
    return res.data;
  },

  // Another driver's SOS comes through the server, so going to help has no offline twin
  async respondToSOS(emergencyId, fromLatLng = null) {
    const res = await apiFetch('/api/sos/respond', {
      method: 'POST',
      body: JSON.stringify({ emergencyId, fromLatLng }),
      timeoutMs: 20000,
    });
    return res.data;
  },

  // Medical emergency: the car's hospital symbol is shared with drivers within 30 km
  // through the server, so it has no offline twin either
  async startMedical(latLng = null) {
    const res = await apiFetch('/api/medical/start', {
      method: 'POST',
      body: JSON.stringify({ latLng }),
      timeoutMs: 20000,
    });
    return res.data;
  },

  async refreshHospitals(latLng = null) {
    const res = await apiFetch('/api/medical/hospitals', {
      method: 'POST',
      body: JSON.stringify({ latLng }),
      timeoutMs: 20000,
    });
    return res.data;
  },

  async goToHospital(hospitalId, fromLatLng = null) {
    const res = await apiFetch('/api/medical/hospital', {
      method: 'POST',
      body: JSON.stringify({ hospitalId, fromLatLng }),
      timeoutMs: 20000,
    });
    return res.data;
  },

  async endMedical() {
    return (await apiFetch('/api/medical/end', { method: 'POST' })).data;
  },

  // VIP movement: a purple dot on this car for drivers within 30 km (needs the server)
  async startVip(latLng = null) {
    const res = await apiFetch('/api/vip/start', { method: 'POST', body: JSON.stringify({ latLng }), timeoutMs: 20000 });
    return res.data;
  },

  async endVip() {
    return (await apiFetch('/api/vip/end', { method: 'POST' })).data;
  },

  async getFacilities() {
    return withFallback(
      async () => (await apiFetch('/api/facilities')).data,
      () => ({ simulated: true, facilities: offlineState.facilities })
    );
  },

  async getPayments() {
    return withFallback(
      async () => (await apiFetch('/api/payments')).data,
      () => ({
        simulated: true,
        bills: offlineState.bills,
        totalPendingInr: offlineState.bills
          .filter((b) => b.status === 'pending')
          .reduce((acc, b) => acc + b.amountInr, 0),
      })
    );
  },

  async payBill(billId) {
    return withFallback(
      async () =>
        (await apiFetch('/api/payments/pay', { method: 'POST', body: JSON.stringify({ billId }) })).data,
      () => {
        const bill = offlineState.bills.find((b) => b.id === billId);
        if (bill) {
          bill.status = 'paid';
          bill.paidVia = 'Simulated QR UPI';
          bill.paidAt = nowTimeStr();
          pushOfflineNotification('green', 'Payments', `Paid ₹${bill.amountInr} for ${bill.title}.`);
          persistOfflineState();
        }
        return { ok: Boolean(bill), simulated: true, bill, bills: offlineState.bills };
      }
    );
  },

  async deductToll() {
    return withFallback(
      async () => (await apiFetch('/api/payments/toll', { method: 'POST' })).data,
      () => {
        const bill = {
          id: `BILL-${Math.floor(100 + Math.random() * 899)}`,
          title: 'Manual Express Toll Deduction',
          category: 'toll',
          amountInr: CORRIDOR_INFO.tollFeeInr,
          status: 'paid',
          timestamp: nowTimeStr(),
          details: 'Exroute Smart Toll Plaza (Offline Simulated)',
        };
        offlineState.bills.unshift(bill);
        pushOfflineNotification('green', 'Payments', `Toll ₹${bill.amountInr} deducted.`);
        persistOfflineState();
        return { ok: true, simulated: true, bill, bills: offlineState.bills };
      }
    );
  },

  async generateLoadBill(payload) {
    return withFallback(
      async () =>
        (await apiFetch('/api/loading/bill', { method: 'POST', body: JSON.stringify(payload) })).data,
      () => {
        const primary = offlineState.fleet.find((v) => v.isPrimary);
        const typeMeta = VEHICLE_TYPES[primary?.vehicleType || 'truck'];
        const loadPct = Math.round((Number(payload.weightKg) / typeMeta.maxLoadKg) * 100);
        if (primary) primary.loadPct = clamp(loadPct, 0, 150);
        const overloaded = (typeMeta.id === 'truck' || typeMeta.id === 'bus') && loadPct > 100;
        const baseAmount = Math.round(Number(payload.weightKg) * 0.12 + Number(payload.distanceKm) * 28);
        const penalty = overloaded ? 500 : 0;
        const bill = {
          id: `LOAD-${Math.floor(100 + Math.random() * 899)}`,
          title: `Transport Waybill: ${payload.cargoName}`,
          category: overloaded ? 'penalty' : 'transport',
          amountInr: baseAmount + penalty,
          status: 'pending',
          timestamp: nowTimeStr(),
          details: `${payload.weightKg} kg (${loadPct}% of ${typeMeta.maxLoadKg} kg) • ${payload.distanceKm} km`,
          overloaded,
          loadPct,
        };
        offlineState.bills.unshift(bill);
        pushOfflineNotification(
          overloaded ? 'red' : 'green',
          'Loading',
          `Waybill ${bill.id} generated (${loadPct}% load).`
        );
        persistOfflineState();
        return { ok: true, simulated: true, bill, overloaded, loadPct };
      }
    );
  },
};
