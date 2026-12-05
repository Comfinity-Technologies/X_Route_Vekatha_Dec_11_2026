import {
  CORRIDOR_INFO,
  JUNCTIONS,
  LOCKED_LOCATIONS,
  ROUTE_WAYPOINTS,
  VEHICLE_TYPES,
} from '@shared/lockedData.js';
import {
  advanceSimulationTick,
  applyRoadDistance,
  attemptVehicleLock,
  buildRouteDefinition,
  clamp,
  computePreTravelPlan,
  createDefaultActiveRoute,
  createInitialSimulationState,
  enrichVehicle,
  getSignalState as computeSignalState,
} from '@shared/simulation.js';
import { measureRoadDistance } from '@shared/roadRoute.js';
import {
  authenticateDriver,
  createDriverRegistry,
  publicProfile,
  registerDriver,
} from '@shared/auth.js';

const STORAGE_KEY = 'vegatha_ibox_offline_state_v1';
const MODE_KEY = 'vegatha_ibox_mode_v1';
const DRIVERS_KEY = 'vegatha_ibox_drivers_v1';

let offlineState = loadOfflineState();
let offlineDrivers = loadOfflineDrivers();
upgradeOfflineRoadDistance();
let transportMode = localStorage.getItem(MODE_KEY) || 'auto'; // 'auto' | 'offline' | 'api'
let activeConnection = 'checking'; // 'api' | 'offline' | 'checking'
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
  if (!route || route.distanceSource === 'road') return;
  measureRoadDistance(route).then((roadM) => {
    if (offlineState.activeRoute !== route || !applyRoadDistance(route, roadM)) return;
    pushOfflineNotification(
      'green',
      'Route Planner',
      `${route.from} → ${route.to} measured on real roads: ${(roadM / 1000).toFixed(1)} km.`
    );
    persistOfflineState();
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

export function getTransportMode() {
  return transportMode;
}

export function setTransportMode(mode) {
  transportMode = mode;
  localStorage.setItem(MODE_KEY, mode);
}

export function getActiveConnection() {
  return activeConnection;
}

async function apiFetch(path, options = {}) {
  if (transportMode === 'offline') {
    throw new Error('FORCED_OFFLINE');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1400);
  try {
    const res = await fetch(path, {
      ...options,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    activeConnection = 'api';
    return { status: res.status, ok: res.ok, data };
  } catch (err) {
    if (transportMode === 'api') {
      throw err;
    }
    activeConnection = 'offline';
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function withFallback(apiCall, offlineCall) {
  if (transportMode === 'offline') {
    activeConnection = 'offline';
    tickOfflineIfNeeded();
    return offlineCall();
  }
  try {
    return await apiCall();
  } catch (err) {
    if (transportMode === 'api' && err?.message !== 'FORCED_OFFLINE') {
      throw err;
    }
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
          offlineState.adminControls.ambulancePriorityMode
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
        (await apiFetch('/api/route/plan', { method: 'POST', body: JSON.stringify(payload) })).data,
      () => {
        const { from = 'Coimbatore', to = 'Chennai', cruiseSpeedKmh = 50, startDrive } = payload || {};
        const routeDef = buildRouteDefinition(from, to);
        routeDef.cruiseSpeedKmh = clamp(Number(cruiseSpeedKmh) || 50, 20, 80);
        offlineState.activeRoute = routeDef;
        offlineState.tollPassed = false;
        upgradeOfflineRoadDistance();

        const primary = offlineState.fleet.find((v) => v.isPrimary);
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
            }
          }
        }

        const plan = computePreTravelPlan(
          routeDef,
          routeDef.cruiseSpeedKmh,
          Date.now(),
          offlineState.adminControls.ambulancePriorityMode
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
          simPace: offlineState.simPace || 'auto',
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
      () => ({ ok: true, simulated: true, user: offlineState.user })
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
      async () => (await apiFetch('/api/auth/register', { method: 'POST', body: JSON.stringify(payload) })).data,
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
          }
          if (patch.seatBelt !== undefined) primary.seatBelt = Boolean(patch.seatBelt);
          if (patch.doorOpen !== undefined) primary.doorOpen = Boolean(patch.doorOpen);
          if (patch.tyrePsi !== undefined) primary.tyrePsi = clamp(Number(patch.tyrePsi) || 0, 10, 45);
          if (patch.fuelPct !== undefined) primary.fuelPct = clamp(Number(patch.fuelPct) || 0, 0, 100);
          if (patch.slopeDeg !== undefined) primary.slopeDeg = clamp(Number(patch.slopeDeg) || 0, 0, 35);
          if (patch.loadPct !== undefined) primary.loadPct = clamp(Number(patch.loadPct) || 0, 0, 150);
          if (patch.liveLocation !== undefined) primary.liveLocation = Boolean(patch.liveLocation);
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
      })
    );
  },

  async pingV2V(message, level = 'amber') {
    return withFallback(
      async () =>
        (await apiFetch('/api/v2v/ping', { method: 'POST', body: JSON.stringify({ message, level }) })).data,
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
        return { ok: true, simulated: true, entry, messages: offlineState.v2vLog };
      }
    );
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

  async triggerSOS(reason, ambulancePriority = true) {
    return withFallback(
      async () =>
        (
          await apiFetch('/api/sos/trigger', {
            method: 'POST',
            body: JSON.stringify({ reason, ambulancePriority }),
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

  async getAdminState() {
    return withFallback(
      async () => (await apiFetch('/api/admin')).data,
      () => {
        const nowMs = Date.now();
        const activeRoute = offlineState.activeRoute || createDefaultActiveRoute();
        return {
          simulated: true,
          serverTimeMs: nowMs,
          activeRoute,
          controls: offlineState.adminControls,
          vehicles: offlineState.fleet.map((v) =>
            enrichVehicle(v, nowMs, offlineState.adminControls, activeRoute)
          ),
          signals: (activeRoute.junctions || JUNCTIONS).map((j) =>
            computeSignalState(j, nowMs, offlineState.adminControls.ambulancePriorityMode)
          ),
          sosState: offlineState.sosState,
          notifications: offlineState.notifications,
          bills: offlineState.bills,
        };
      }
    );
  },

  async toggleAdminFunction(key, value) {
    return withFallback(
      async () =>
        (
          await apiFetch('/api/admin/toggle', {
            method: 'PATCH',
            body: JSON.stringify({ key, value }),
          })
        ).data,
      () => {
        const nextVal = value !== undefined ? Boolean(value) : !offlineState.adminControls[key];
        offlineState.adminControls[key] = nextVal;
        pushOfflineNotification(nextVal ? 'green' : 'amber', 'Admin', `Function '${key}' set ${nextVal ? 'ON' : 'OFF'}.`);
        persistOfflineState();
        return { ok: true, simulated: true, controls: offlineState.adminControls };
      }
    );
  },

  async resetDemo() {
    offlineState = createInitialSimulationState();
    upgradeOfflineRoadDistance();
    persistOfflineState();
    if (transportMode !== 'offline') {
      try {
        await apiFetch('/api/demo/reset', { method: 'POST' });
      } catch {
        // offline reset already applied
      }
    }
    return { ok: true };
  },
};
