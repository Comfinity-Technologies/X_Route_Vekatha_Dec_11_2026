import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CORRIDOR_INFO,
  JUNCTIONS,
  LOCKED_LOCATIONS,
  ROUTE_WAYPOINTS,
  VEHICLE_TYPES,
} from '../shared/lockedData.js';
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
  getSignalState,
  validateLicenceNo,
} from '../shared/simulation.js';
import { measureRoadDistance } from '../shared/roadRoute.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json());

  let simState = createInitialSimulationState();

  // Swap the route's estimated length for its real driving distance once OSRM answers.
  // Runs in the background: the route is usable immediately and upgrades in place.
  function upgradeToRoadDistance() {
    const route = simState.activeRoute;
    if (!route || route.distanceSource === 'road' || process.env.ROAD_DISTANCE === 'off') return;
    measureRoadDistance(route).then((roadM) => {
      if (simState.activeRoute !== route || !applyRoadDistance(route, roadM)) return;
      pushNotification(
        'green',
        'Route Planner',
        `${route.from} → ${route.to} measured on real roads: ${(roadM / 1000).toFixed(1)} km.`
      );
    });
  }
  upgradeToRoadDistance();

  function nowTimeStr() {
    return new Date().toTimeString().slice(0, 8);
  }

  function pushNotification(level, moduleName, text) {
    simState.notifications.unshift({
      id: `N-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      level,
      module: moduleName,
      text,
      timestamp: nowTimeStr(),
    });
    if (simState.notifications.length > 35) simState.notifications.length = 35;
  }

  function getPrimaryVehicle() {
    return simState.fleet.find((v) => v.isPrimary) || simState.fleet[0];
  }

  // Background simulation loop (500ms tick for smooth km & meter countdown)
  const tickHandle = setInterval(() => {
    advanceSimulationTick(simState, 0.5);
  }, 500);
  if (typeof tickHandle.unref === 'function') tickHandle.unref();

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

  // --- Modules 1 & 2: Auth & Mock Verification ---
  app.get('/api/auth/session', (_req, res) => {
    res.json({ ok: true, simulated: true, user: simState.user });
  });

  app.post('/api/auth/login', (req, res) => {
    const {
      email,
      name,
      phone,
      vehicleType,
      vehiclePlate,
      licenceNo,
      emergencyContactName,
      emergencyContactPhone,
    } = req.body || {};

    const licenceToCheck = licenceNo !== undefined ? licenceNo : simState.user.licenceNo;
    const licenceCheck = validateLicenceNo(licenceToCheck);
    if (!licenceCheck.valid) {
      return res.status(400).json({ ok: false, message: licenceCheck.reason });
    }

    if (name) simState.user.name = String(name);
    if (email) simState.user.email = String(email);
    if (phone) simState.user.phone = String(phone);
    if (vehicleType && VEHICLE_TYPES[vehicleType]) {
      simState.user.vehicleType = vehicleType;
      const primary = getPrimaryVehicle();
      if (primary) primary.vehicleType = vehicleType;
    }
    if (vehiclePlate) {
      simState.user.vehiclePlate = String(vehiclePlate);
      const primary = getPrimaryVehicle();
      if (primary) primary.plate = String(vehiclePlate);
    }
    simState.user.licenceNo = licenceCheck.normalized;
    if (emergencyContactName) simState.user.emergencyContactName = String(emergencyContactName);
    if (emergencyContactPhone) simState.user.emergencyContactPhone = String(emergencyContactPhone);
    simState.user.authenticated = true;

    pushNotification(
      'green',
      'Auth',
      `Licensed driver ${simState.user.name} (${simState.user.licenceNo}) signed in.`
    );
    res.json({ ok: true, simulated: true, user: simState.user });
  });

  app.post('/api/auth/register', (req, res) => {
    const payload = req.body || {};
    const licenceCheck = validateLicenceNo(payload.licenceNo);
    if (!licenceCheck.valid) {
      return res.status(400).json({ ok: false, message: licenceCheck.reason });
    }
    if (!String(payload.name || '').trim()) {
      return res.status(400).json({ ok: false, message: 'Driver full name is required.' });
    }

    simState.user = {
      ...simState.user,
      ...payload,
      licenceNo: licenceCheck.normalized,
      id: `USR-${Math.floor(200 + Math.random() * 799)}`,
      authenticated: true,
      verified: false,
      verificationMethods: { otp: false, fingerprint: false, face: false, qr: false },
    };
    const primary = getPrimaryVehicle();
    if (primary) {
      if (payload.name) primary.driverName = payload.name;
      if (payload.vehiclePlate) primary.plate = payload.vehiclePlate;
      if (payload.vehicleType && VEHICLE_TYPES[payload.vehicleType]) primary.vehicleType = payload.vehicleType;
    }
    pushNotification(
      'green',
      'Auth',
      `New licensed driver registered: ${simState.user.name} (${simState.user.licenceNo}).`
    );
    res.json({ ok: true, simulated: true, user: simState.user });
  });

  app.post('/api/auth/verify', (req, res) => {
    if (!simState.user.authenticated) {
      return res.status(401).json({ ok: false, message: 'Please log in or sign up first.' });
    }
    const { method = 'otp', code } = req.body || {};
    if (method === 'otp' && String(code || '').trim() !== '1234') {
      return res.status(400).json({ ok: false, message: 'Demo OTP is 1234.' });
    }
    if (simState.user.verificationMethods && method in simState.user.verificationMethods) {
      simState.user.verificationMethods[method] = true;
    }
    simState.user.verified = true;
    pushNotification('green', 'Verification', `Mock ${method.toUpperCase()} verification completed.`);
    res.json({ ok: true, simulated: true, method, user: simState.user });
  });

  app.post('/api/auth/logout', (_req, res) => {
    simState.user.authenticated = false;
    simState.user.verified = false;
    simState.user.verificationMethods = { otp: false, fingerprint: false, face: false, qr: false };
    pushNotification('amber', 'Auth', `Driver ${simState.user.name} signed out.`);
    res.json({ ok: true, simulated: true, user: simState.user });
  });

  // --- Module 3 & 7: Locked Corridor & From/To Route Planner ---
  app.get('/api/corridor', (_req, res) => {
    const activeRoute = simState.activeRoute || createDefaultActiveRoute();
    const preTravelPlan = computePreTravelPlan(
      activeRoute,
      activeRoute.cruiseSpeedKmh || 50,
      Date.now(),
      simState.adminControls.ambulancePriorityMode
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

  app.post('/api/route/plan', (req, res) => {
    const { from = 'Coimbatore', to = 'Chennai', cruiseSpeedKmh = 50, startDrive } = req.body || {};
    const routeDef = buildRouteDefinition(from, to);
    routeDef.cruiseSpeedKmh = clamp(Number(cruiseSpeedKmh) || 50, 20, 80);
    simState.activeRoute = routeDef;
    simState.tollPassed = false;
    upgradeToRoadDistance();

    const primary = getPrimaryVehicle();
    if (primary) {
      primary.progress = 0;
      primary.direction = 1;
      if (startDrive !== undefined) {
        primary.liveLocation = Boolean(startDrive);
        if (startDrive && primary.speedKmh === 0 && !primary.locked) {
          primary.speedKmh = routeDef.cruiseSpeedKmh;
        }
      }
    }

    const plan = computePreTravelPlan(
      routeDef,
      routeDef.cruiseSpeedKmh,
      Date.now(),
      simState.adminControls.ambulancePriorityMode
    );
    pushNotification(
      'green',
      'Route Planner',
      `Planned ${routeDef.from} → ${routeDef.to} (${plan.totalDistanceLabel}, ${plan.totalSignals} simulated signals).`
    );

    res.json({
      ok: true,
      simulated: true,
      activeRoute: routeDef,
      plan,
    });
  });

  // --- Module 6: Traffic Signal Simulation ---
  app.get('/api/signals', (_req, res) => {
    const nowMs = Date.now();
    const activeRoute = simState.activeRoute || createDefaultActiveRoute();
    const junctions = activeRoute.junctions || JUNCTIONS;
    const signals = junctions.map((j) =>
      getSignalState(j, nowMs, simState.adminControls.ambulancePriorityMode)
    );
    res.json({
      simulated: true,
      serverTimeMs: nowMs,
      ambulancePriorityMode: simState.adminControls.ambulancePriorityMode,
      signals,
    });
  });

  app.get('/api/signals/:id', (req, res) => {
    const activeRoute = simState.activeRoute || createDefaultActiveRoute();
    const junctions = activeRoute.junctions || JUNCTIONS;
    const j = junctions.find((item) => item.id === req.params.id);
    if (!j) return res.status(404).json({ ok: false, message: 'Junction not found' });
    res.json({
      simulated: true,
      signal: getSignalState(j, Date.now(), simState.adminControls.ambulancePriorityMode),
    });
  });

  // --- Module 3, 4, 7, 8: Vehicles & Telemetry ---
  app.get('/api/vehicles', (_req, res) => {
    const nowMs = Date.now();
    const activeRoute = simState.activeRoute || createDefaultActiveRoute();
    const vehicles = simState.fleet.map((v) =>
      enrichVehicle(v, nowMs, simState.adminControls, activeRoute)
    );
    res.json({
      simulated: true,
      serverTimeMs: nowMs,
      simPace: simState.simPace || 'auto',
      vehicles,
    });
  });

  app.patch('/api/vehicle/telemetry', (req, res) => {
    const primary = getPrimaryVehicle();
    if (!primary) return res.status(404).json({ ok: false, message: 'Primary vehicle missing' });

    const body = req.body || {};
    const activeRoute = simState.activeRoute || createDefaultActiveRoute();
    const routeLenM = activeRoute.totalLengthM || CORRIDOR_INFO.totalLengthM;

    if (body.simPace && ['auto', '1x', '10x', '50x'].includes(body.simPace)) {
      simState.simPace = body.simPace;
    }
    if (body.vehicleType && VEHICLE_TYPES[body.vehicleType]) primary.vehicleType = body.vehicleType;
    if (body.speedKmh !== undefined) {
      primary.speedKmh = clamp(Number(body.speedKmh) || 0, 0, 120);
      // A manual speed change overrides any red-light wait
      delete primary.waitingAtSignal;
      delete primary.cruiseKmh;
    }
    if (body.seatBelt !== undefined) primary.seatBelt = Boolean(body.seatBelt);
    if (body.doorOpen !== undefined) primary.doorOpen = Boolean(body.doorOpen);
    if (body.tyrePsi !== undefined) primary.tyrePsi = clamp(Number(body.tyrePsi) || 0, 10, 45);
    if (body.fuelPct !== undefined) primary.fuelPct = clamp(Number(body.fuelPct) || 0, 0, 100);
    if (body.slopeDeg !== undefined) primary.slopeDeg = clamp(Number(body.slopeDeg) || 0, 0, 35);
    if (body.loadPct !== undefined) primary.loadPct = clamp(Number(body.loadPct) || 0, 0, 150);
    if (body.liveLocation !== undefined) primary.liveLocation = Boolean(body.liveLocation);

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

    const enriched = enrichVehicle(primary, Date.now(), simState.adminControls, activeRoute);
    if (enriched.safety.overallLevel === 'red') {
      const topAlert = enriched.safety.alerts[0];
      if (topAlert) pushNotification('red', 'Safety', `${primary.plate}: ${topAlert.title}`);
    }

    res.json({ ok: true, simulated: true, vehicle: enriched });
  });

  // --- Module 5: Safety Lock Interlock ---
  app.post('/api/vehicle/lock', (req, res) => {
    const primary = getPrimaryVehicle();
    if (!primary) return res.status(404).json({ ok: false, message: 'Primary vehicle missing' });

    const wantLocked = req.body?.locked !== undefined ? Boolean(req.body.locked) : !primary.locked;
    const result = attemptVehicleLock(primary, wantLocked);

    if (!result.ok) {
      pushNotification('red', 'Lock Interlock', result.reason);
      return res.status(409).json({
        ...result,
        simulated: true,
        vehicle: enrichVehicle(primary, Date.now(), simState.adminControls, simState.activeRoute),
      });
    }

    primary.locked = result.locked;
    if (primary.locked) primary.speedKmh = 0;
    pushNotification('green', 'Lock Interlock', result.reason);

    res.json({
      ...result,
      simulated: true,
      vehicle: enrichVehicle(primary, Date.now(), simState.adminControls, simState.activeRoute),
    });
  });

  // --- Module 8: V2V Messaging ---
  app.get('/api/v2v', (_req, res) => {
    res.json({ simulated: true, enabled: simState.adminControls.v2vBroadcast, messages: simState.v2vLog });
  });

  app.post('/api/v2v/ping', (req, res) => {
    if (!simState.adminControls.v2vBroadcast) {
      return res.status(409).json({
        ok: false,
        simulated: true,
        message: 'V2V Mesh is muted by admin — broadcast not sent.',
        messages: simState.v2vLog,
      });
    }
    const { message, level = 'amber', to = 'Nearby Corridor Units' } = req.body || {};
    const primary = getPrimaryVehicle();
    const entry = {
      id: `V2V-${Date.now()}`,
      from: `${primary.id} (${primary.callsign})`,
      to,
      level,
      message: message || 'Hazard braking alert broadcasted to nearby vehicles.',
      timestamp: nowTimeStr(),
    };
    simState.v2vLog.unshift(entry);
    pushNotification(level, 'V2V Mesh', `${entry.from} → ${entry.to}: ${entry.message}`);
    res.json({ ok: true, simulated: true, entry, messages: simState.v2vLog });
  });

  // --- Module 9: SOS & Emergency ---
  app.get('/api/sos', (_req, res) => {
    res.json({
      simulated: true,
      sosState: simState.sosState,
      emergencyContact: {
        name: simState.user.emergencyContactName,
        phone: simState.user.emergencyContactPhone,
      },
      emergencyServices: simState.emergencyServices,
    });
  });

  app.post('/api/sos/trigger', (req, res) => {
    const { reason = 'Driver pressed SOS panic button', ambulancePriority = true } = req.body || {};
    const primary = getPrimaryVehicle();
    if (primary) primary.speedKmh = 0;

    simState.sosState = {
      active: true,
      triggeredAt: nowTimeStr(),
      message: reason,
      contactNotified: true,
      ambulancePriorityActive: Boolean(ambulancePriority),
    };
    if (ambulancePriority) {
      simState.adminControls.ambulancePriorityMode = true;
    }

    simState.v2vLog.unshift({
      id: `V2V-SOS-${Date.now()}`,
      from: `${primary?.id || 'IBOX-01'} EMERGENCY`,
      to: 'ALL CORRIDOR UNITS + 108 AMBULANCE',
      level: 'red',
      message: 'SOS & Ambulance Priority Alert — Clear corridor immediately!',
      timestamp: nowTimeStr(),
    });
    pushNotification('red', 'SOS', `SOS ACTIVE: ${reason}. Contact ${simState.user.emergencyContactName} notified.`);

    res.json({ ok: true, simulated: true, sosState: simState.sosState });
  });

  app.post('/api/sos/resolve', (_req, res) => {
    simState.sosState = {
      active: false,
      triggeredAt: null,
      message: null,
      contactNotified: false,
      ambulancePriorityActive: false,
    };
    simState.adminControls.ambulancePriorityMode = false;
    pushNotification('green', 'SOS', 'SOS alert cleared and corridor signals restored.');
    res.json({ ok: true, simulated: true, sosState: simState.sosState });
  });

  // --- Module 10: Parking & Fuel ---
  app.get('/api/facilities', (_req, res) => {
    res.json({ simulated: true, facilities: simState.facilities });
  });

  // --- Module 11: Payments & Toll ---
  app.get('/api/payments', (_req, res) => {
    const totalPending = simState.bills
      .filter((b) => b.status === 'pending')
      .reduce((acc, b) => acc + b.amountInr, 0);
    res.json({ simulated: true, bills: simState.bills, totalPendingInr: totalPending });
  });

  app.post('/api/payments/pay', (req, res) => {
    const { billId } = req.body || {};
    const bill = simState.bills.find((b) => b.id === billId);
    if (!bill) return res.status(404).json({ ok: false, message: 'Bill not found' });
    bill.status = 'paid';
    bill.paidVia = 'Simulated QR UPI';
    bill.paidAt = nowTimeStr();
    pushNotification('green', 'Payments', `Paid ₹${bill.amountInr} for ${bill.title} via QR.`);
    res.json({ ok: true, simulated: true, bill, bills: simState.bills });
  });

  app.post('/api/payments/toll', (_req, res) => {
    const bill = {
      id: `BILL-${Math.floor(100 + Math.random() * 899)}`,
      title: 'Manual Express Toll Deduction',
      category: 'toll',
      amountInr: CORRIDOR_INFO.tollFeeInr,
      status: 'paid',
      timestamp: nowTimeStr(),
      details: 'Exroute Smart Toll Plaza (Simulated Instant Pass)',
    };
    simState.bills.unshift(bill);
    pushNotification('green', 'Payments', `Toll ₹${bill.amountInr} deducted.`);
    res.json({ ok: true, simulated: true, bill, bills: simState.bills });
  });

  // --- Module 12: Loading & Transport ---
  app.get('/api/loading', (_req, res) => {
    const primary = getPrimaryVehicle();
    const typeMeta = VEHICLE_TYPES[primary?.vehicleType || 'car'];
    res.json({
      simulated: true,
      vehicleType: typeMeta,
      loadPct: primary?.loadPct ?? 0,
      bills: simState.bills.filter((b) => b.category === 'transport' || b.category === 'penalty'),
    });
  });

  app.post('/api/loading/bill', (req, res) => {
    const { cargoName = 'Commercial Freight', weightKg = 4500, distanceKm = 18 } = req.body || {};
    const primary = getPrimaryVehicle();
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

    simState.bills.unshift(bill);
    pushNotification(
      overloaded ? 'red' : 'green',
      'Loading',
      overloaded
        ? `OVERLOAD (${loadPct}%): Waybill ${bill.id} generated with penalty.`
        : `Waybill ${bill.id} generated (${loadPct}% load).`
    );

    res.json({ ok: true, simulated: true, bill, overloaded, loadPct });
  });

  // --- Module 13: Admin Dashboard ---
  app.get('/api/admin', (_req, res) => {
    const nowMs = Date.now();
    const activeRoute = simState.activeRoute || createDefaultActiveRoute();
    const vehicles = simState.fleet.map((v) =>
      enrichVehicle(v, nowMs, simState.adminControls, activeRoute)
    );
    const signals = (activeRoute.junctions || JUNCTIONS).map((j) =>
      getSignalState(j, nowMs, simState.adminControls.ambulancePriorityMode)
    );
    res.json({
      simulated: true,
      serverTimeMs: nowMs,
      activeRoute,
      controls: simState.adminControls,
      vehicles,
      signals,
      sosState: simState.sosState,
      notifications: simState.notifications,
      bills: simState.bills,
    });
  });

  app.patch('/api/admin/toggle', (req, res) => {
    const { key, value } = req.body || {};
    if (!key || !(key in simState.adminControls)) {
      return res.status(400).json({ ok: false, message: 'Unknown admin control key' });
    }
    const nextVal = value !== undefined ? Boolean(value) : !simState.adminControls[key];
    simState.adminControls[key] = nextVal;
    pushNotification(
      nextVal ? 'green' : 'amber',
      'Admin',
      `Function '${key}' switched ${nextVal ? 'ON' : 'OFF'}.`
    );
    res.json({ ok: true, simulated: true, controls: simState.adminControls });
  });

  // --- Demo Reset ---
  app.post('/api/demo/reset', (_req, res) => {
    simState = createInitialSimulationState();
    upgradeToRoadDistance();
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
  const app = createApp();
  app.listen(PORT, () => {
    console.log(`Exroute Vegatha iBox Simulation API running at http://localhost:${PORT}`);
  });
}
