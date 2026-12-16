import assert from 'node:assert/strict';
import {
  applyRealSignals,
  applyRoadDistance,
  buildRouteDefinition,
  createDefaultActiveRoute,
  isKnownPlace,
  modeTripSec,
  advanceSimulationTick,
  computePreTravelPlan,
  createInitialSimulationState,
  getSignalState,
  greenSpeedBands,
  nextGreenArrivalSec,
  speedAdvisory,
} from '../shared/simulation.js';
import { createApp } from './index.js';

// Keep the smoke test offline and deterministic: no OSRM road-distance lookups
process.env.ROAD_DISTANCE = 'off';
process.env.LOOKUP_CACHE_FILE = 'off';
process.env.DRIVERS_FILE = 'off'; // don't touch the real driver accounts file

// Real-road rescaling keeps every progress fraction and renames KM-marked signals
{
  const route = buildRouteDefinition('Palakkad', 'Coimbatore');
  const before = route.junctions.map((j) => j.distanceM / route.totalLengthM);
  assert.equal(applyRoadDistance(route, 56000), true);
  assert.equal(route.totalLengthM, 56000);
  route.junctions.forEach((j, i) => assert.ok(Math.abs(j.distanceM / 56000 - before[i]) < 0.001));
  const kmSignal = route.junctions.find((j) => /KM \d/.test(j.name));
  assert.ok(kmSignal.name.includes(`KM ${Math.round(kmSignal.distanceM / 1000)}`));
  assert.equal(applyRoadDistance(route, 99000), false); // applied only once
}

// Hold-your-speed advisory: keep the advised speed; more than 5 km/h off it and missing the
// green says slow down or speed up; the speeds it plans for arrive on green
{
  const junction = { id: 'S1', greenSec: 30, amberSec: 5, redSec: 25, offsetSec: 0 };
  const now = Date.UTC(2026, 11, 12, 10, 0, 35); // red for 25 s
  const aheadM = 600;
  const bands = greenSpeedBands(junction, now, 60, (kmh) => aheadM / (kmh / 3.6));
  for (const [lo, hi] of bands) {
    for (const kmh of [lo, hi]) {
      const sec = aheadM / (kmh / 3.6);
      if (sec <= 75) assert.equal(getSignalState(junction, now + sec * 1000).color, 'green'); // planned within a cycle
    }
  }
  const hold = speedAdvisory([[45, 60]], 55).targetKmh;
  assert.equal(hold, 55);
  assert.deepEqual(speedAdvisory([[45, 60]], 66, hold), { targetKmh: 55, action: 'slow' });
  assert.deepEqual(speedAdvisory([[45, 60]], 44, hold), { targetKmh: 55, action: 'faster' });
  assert.deepEqual(speedAdvisory([[45, 60]], 58, hold), { targetKmh: 58, action: 'keep' }); // 58 makes it too
  assert.deepEqual(speedAdvisory([[45, 56]], 59, hold), { targetKmh: 55, action: 'keep' }); // within 5 km/h
  assert.notEqual(speedAdvisory(bands, 40).action, 'keep'); // 40 arrives on red
  assert.equal(speedAdvisory([], 50), null); // can't make this green at all: wait instead
}

// Green wave: the predicted arrival is green on the real signal clock; plans show only
// green or a short wait; and the demo drive eases off rather than stopping at red
{
  const junction = { id: 'S1', greenSec: 30, amberSec: 5, redSec: 25, offsetSec: 7 };
  const now = Date.UTC(2026, 11, 12, 10, 0, 0);
  for (let from = 0; from < 120; from += 0.5) {
    const t = nextGreenArrivalSec(junction, now, from);
    assert.ok(t >= from && t < from + 61);
    assert.equal(getSignalState(junction, now + t * 1000).color, 'green');
  }

  const realNow = Date.now;
  let clock = now;
  Date.now = () => clock;
  try {
    const route = buildRouteDefinition('Palakkad', 'Coimbatore');
    const plan = computePreTravelPlan(route, 50, clock, false, { greenWave: true });
    assert.equal(plan.greenWave, true);
    assert.ok(plan.preTravelSignals.every((s) => s.arrivalColor === 'green' || s.arrivalColor === 'wait'));
    const off = computePreTravelPlan(route, 50, clock, false, { greenWave: false });
    assert.equal(off.greenWaveStartDelaySec, 0);

    const state = createInitialSimulationState();
    state.simPace = '1x';
    state.activeRoute = route;
    const car = state.fleet.find((v) => v.isPrimary);
    state.fleet = [car];
    Object.assign(car, { progress: 0, direction: 1, liveLocation: true, speedKmh: 50, locked: false, gpsMode: false });
    let redStops = 0;
    for (let i = 0; i < 20000 && car.liveLocation; i++) {
      clock += 500;
      advanceSimulationTick(state, 0.5);
      if (car.waitingAtSignal) redStops++;
    }
    assert.equal(car.liveLocation, false); // arrived
    assert.equal(redStops, 0); // never stopped at a red light
  } finally {
    Date.now = realNow;
  }
}

// OpenStreetMap signals replace the estimated ones, in order, with assigned timings
{
  const route = buildRouteDefinition('Palakkad', 'Coimbatore');
  const found = [
    { osmId: 345267841, fraction: 0.04, latLng: [10.773, 76.658], name: 'GB Road', roadClass: 'primary' },
    { osmId: 5557349037, fraction: 0.5, latLng: [10.772, 76.679], name: null, roadClass: null },
    { osmId: 1, fraction: 0.999, latLng: [11.01, 76.95], name: 'At the end', roadClass: 'trunk' },
  ];
  assert.equal(applyRealSignals(route, found), false); // needs the real road distance first
  applyRoadDistance(route, 56000);
  assert.equal(applyRealSignals(route, found), true);
  assert.deepEqual(route.junctions.map((j) => j.id), ['S1', 'S2']); // end-of-route signal dropped
  assert.equal(route.junctions[0].name, 'GB Road Signal');
  assert.equal(route.junctions[0].greenSec, 40);
  assert.equal(route.junctions[1].name, 'KM 28.0 Signal');
  assert.equal(route.junctions[1].distanceM, 28000);
  assert.deepEqual(route.junctions[1].latLng, [10.772, 76.679]);
  assert.equal(applyRealSignals(route, found), false); // applied only once

  const bare = buildRouteDefinition('Palakkad', 'Coimbatore');
  applyRoadDistance(bare, 56000);
  const estimated = bare.junctions.length;
  assert.equal(applyRealSignals(bare, []), false); // none mapped: keep the estimated signals
  assert.equal(bare.junctions.length, estimated);

  // A long road whose lookup failed for one stretch: real signals where found, estimates there
  const long = buildRouteDefinition('Chennai', 'Kanyakumari', {
    from: { latLng: [13.08, 80.27] },
    to: { latLng: [8.08, 77.54] },
  });
  assert.ok(long.junctions.length >= 20); // estimates scale with the road, not a fixed 5
  applyRoadDistance(long, 695000);
  const partial = [{ osmId: 7, fraction: 0.3, latLng: [11, 79], name: 'Trichy Bypass', roadClass: 'trunk' }];
  partial.gaps = [[0.5, 0.7]];
  const estimatedInGap = long.junctions.filter((j) => j.progress >= 0.5 && j.progress <= 0.7).length;
  assert.equal(applyRealSignals(long, partial), true);
  assert.equal(long.signalSource, 'mixed');
  assert.equal(long.junctions.length, 1 + estimatedInGap);
  assert.deepEqual(long.junctions.map((j) => j.id), long.junctions.map((_, i) => `S${i + 1}`));

  const demo = createDefaultActiveRoute();
  demo.distanceSource = 'road';
  assert.equal(applyRealSignals(demo, found), true); // the LOC-1 → LOC-2 corridor too
}

// Any place works: unknown names are geocoded, and looked-up coordinates win over city centres
{
  assert.equal(isKnownPlace('Coimbatore'), true);
  assert.equal(isKnownPlace('bangalore'), true);
  assert.equal(isKnownPlace('LOC-1 (Exroute Hub)'), true);
  assert.equal(isKnownPlace('Ukkadam, Coimbatore'), false);
  assert.equal(isKnownPlace('Koramangala'), false);

  const route = buildRouteDefinition('Ukkadam, Coimbatore', 'Chennai', {
    from: { latLng: [10.9881, 76.9614] },
  });
  assert.ok(route.id.startsWith('custom-')); // not the Coimbatore → Chennai preset
  assert.deepEqual(route.waypoints[0].latLng, [10.9881, 76.9614]);
  assert.equal(route.from, 'Ukkadam, Coimbatore');

  // Two looked-up places 3 km apart stay where they are
  const city = buildRouteDefinition('Koramangala', 'Indiranagar', {
    from: { latLng: [12.9352, 77.6245] },
    to: { latLng: [12.9719, 77.6412] },
  });
  assert.deepEqual(city.waypoints[0].latLng, [12.9352, 77.6245]);
  assert.deepEqual(city.waypoints[city.waypoints.length - 1].latLng, [12.9719, 77.6412]);
}

const app = createApp();
const server = app.listen(0, async () => {
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Health
    const health = await fetch(`${base}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);

    // 2. Signals & Vehicles
    const signals = await fetch(`${base}/api/signals`).then((r) => r.json());
    assert.equal(signals.signals.length, 4);

    const vehicles = await fetch(`${base}/api/vehicles`).then((r) => r.json());
    assert.equal(vehicles.vehicles.length, 4);

    // 3. Safety Interlock: Lock MUST fail (409) when speed > 0
    await fetch(`${base}/api/vehicle/telemetry`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ speedKmh: 35 }),
    });
    const blockedRes = await fetch(`${base}/api/vehicle/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locked: true }),
    });
    assert.equal(blockedRes.status, 409);

    // 4. Safety Interlock: Lock MUST succeed (200) when speed === 0
    await fetch(`${base}/api/vehicle/telemetry`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ speedKmh: 0 }),
    });
    const okRes = await fetch(`${base}/api/vehicle/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locked: true }),
    });
    assert.equal(okRes.status, 200);
    const okBody = await okRes.json();
    assert.equal(okBody.locked, true);

    // 5. SOS trigger + resolve
    const sosRes = await fetch(`${base}/api/sos/trigger`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Smoke test SOS' }),
    }).then((r) => r.json());
    assert.equal(sosRes.sosState.active, true);

    await fetch(`${base}/api/sos/resolve`, { method: 'POST' });

    // 6. Admin console: password first, then it sees every car and sets switches for all
    assert.equal((await fetch(`${base}/api/admin/fleet`)).status, 401);
    const wrong = await fetch(`${base}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'guess' }),
    });
    assert.equal(wrong.status, 401);
    const { token } = await fetch(`${base}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'vegatha-admin' }),
    }).then((r) => r.json());
    const admin = (url, body, method = body ? 'POST' : 'GET') =>
      fetch(`${base}${url}`, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-Vegatha-Admin': token },
        body: body ? JSON.stringify(body) : undefined,
      }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
    assert.equal((await admin('/api/admin/fleet')).ok, true);

    // 6b. V2V ping is refused (409) while the mesh is muted, accepted once unmuted
    const toggleV2V = (value) => admin('/api/admin/controls', { key: 'v2vBroadcast', value }, 'PATCH');
    const pingV2V = () =>
      fetch(`${base}/api/v2v/ping`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Smoke test V2V' }),
      });
    await toggleV2V(false);
    assert.equal((await pingV2V()).status, 409);
    await toggleV2V(true);
    assert.equal((await pingV2V()).status, 200);

    // 7. Route Planner: Coimbatore -> Chennai
    const routeRes = await fetch(`${base}/api/route/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'Coimbatore', to: 'Chennai', cruiseSpeedKmh: 55 }),
    }).then((r) => r.json());
    assert.equal(routeRes.ok, true);
    assert.equal(routeRes.activeRoute.from, 'Coimbatore');
    assert.equal(routeRes.activeRoute.to, 'Chennai');
    assert.equal(routeRes.plan.preTravelSignals.length, 7);
    for (let i = 1; i < routeRes.plan.preTravelSignals.length; i++) {
      assert.ok(
        routeRes.plan.preTravelSignals[i].etaFromStartSec >
          routeRes.plan.preTravelSignals[i - 1].etaFromStartSec
      );
    }

    // 8. Licensed Driver Auth Gate
    const badLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Test', licenceNo: '123' }),
    });
    assert.equal(badLogin.status, 400);

    const earlyVerify = await fetch(`${base}/api/auth/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'otp', code: '1234' }),
    });
    assert.equal(earlyVerify.status, 401);

    const post = (url, body) =>
      fetch(`${base}${url}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    // Login needs a registered licence...
    const unknownLogin = await post('/api/auth/login', {
      licenceNo: 'TN38-2022-0041205',
      password: 'secret12',
    });
    assert.equal(unknownLogin.status, 401);

    // ...sign-up creates it (and signs the driver in)
    const driver = {
      name: 'Sudheesh Villa',
      licenceNo: 'TN38-2022-0041205',
      phone: '98765 43210',
      vehicleType: 'truck',
      vehiclePlate: 'TN-38-AB-4120',
      password: 'secret12',
      confirmPassword: 'secret12',
      emergencyContactName: 'Anita Villa',
      emergencyContactPhone: '91234 56789',
    };
    // The emergency contact is required (SOS calls them)
    const noContact = { ...driver, emergencyContactName: '', emergencyContactPhone: '' };
    assert.equal((await post('/api/auth/register', noContact)).status, 400);
    const sameNumber = { ...driver, emergencyContactPhone: driver.phone };
    assert.equal((await post('/api/auth/register', sameNumber)).status, 400);
    assert.equal((await post('/api/auth/register', { ...driver, photo: 'javascript:alert(1)' })).status, 400);

    const registerRes = await post('/api/auth/register', driver).then((r) => r.json());
    assert.equal(registerRes.ok, true);
    assert.equal(registerRes.user.name, 'Sudheesh Villa');
    assert.equal('passwordHash' in registerRes.user, false);
    assert.equal(registerRes.user.emergencyContactPhone, '+91 91234 56789');

    // Profile photo: a small image data URL is kept on the account; anything else is refused
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const photoRes = await post('/api/auth/photo', { photo: tinyPng }).then((r) => r.json());
    assert.equal(photoRes.user.photo, tinyPng);
    assert.equal((await post('/api/auth/photo', { photo: 'data:text/html;base64,PGI+' })).status, 400);

    // One account per licence
    assert.equal((await post('/api/auth/register', { ...driver, name: 'Someone Else' })).status, 409);

    // Wrong password is refused; a typed name can't override the account's name
    assert.equal(
      (await post('/api/auth/login', { licenceNo: driver.licenceNo, password: 'wrong-pass' })).status,
      401
    );
    const goodLogin = await post('/api/auth/login', {
      name: 'Impostor',
      licenceNo: 'tn38 2022 0041205',
      password: 'secret12',
    }).then((r) => r.json());
    assert.equal(goodLogin.ok, true);
    assert.equal(goodLogin.user.authenticated, true);
    assert.equal(goodLogin.user.name, 'Sudheesh Villa');
    assert.equal(goodLogin.user.vehicleType, 'truck');

    // The seeded demo account still works for presentations
    const demoLogin = await post('/api/auth/login', {
      licenceNo: 'KA01-2021-0098412',
      password: 'demo1234',
    }).then((r) => r.json());
    assert.equal(demoLogin.ok, true);
    assert.equal(demoLogin.user.name, 'Aarav Rao');

    const verifiedRes = await fetch(`${base}/api/auth/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'otp', code: '1234' }),
    }).then((r) => r.json());
    assert.equal(verifiedRes.ok, true);
    assert.equal(verifiedRes.user.verified, true);

    const logoutRes = await fetch(`${base}/api/auth/logout`, { method: 'POST' }).then((r) =>
      r.json()
    );
    assert.equal(logoutRes.user.authenticated, false);
    assert.equal(logoutRes.user.verified, false);

    // 9. V2V between laptops: each car keeps its own route; a hazard reaches only the cars
    // whose road passes the spot ahead of them — now or when they plan that road later
    const asCar = (car) => (url, body) =>
      fetch(`${base}${url}`, {
        method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', 'X-Vegatha-Car': car },
        body: body ? JSON.stringify(body) : undefined,
      }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
    const carA = asCar('smoke-car-a');
    const carB = asCar('smoke-car-b');
    const carC = asCar('smoke-car-c');
    const carD = asCar('smoke-car-d');

    await carA('/api/route/plan', { from: 'Palakkad', to: 'Coimbatore' });
    await carB('/api/route/plan', { from: 'Palakkad', to: 'Coimbatore' });
    await carC('/api/route/plan', { from: 'Madurai', to: 'Trichy' });
    assert.equal((await carC('/api/corridor')).activeRoute.from, 'Madurai'); // own route, not A's

    // Halfway along the Palakkad → Coimbatore road (the waypoint line, offline)
    const hazardSpot = [10.90175, 76.8053];
    const sent = await carA('/api/v2v/ping', {
      message: 'Highway blocked due to accident, take alternate route',
      place: 'Walayar',
      latLng: hazardSpot,
    });
    assert.equal(sent.ok, true);
    assert.equal(sent.delivered, 1); // car B only

    const bV2v = await carB('/api/v2v');
    assert.equal(bV2v.hazardAlerts.length, 1);
    assert.equal(bV2v.hazardAlerts[0].place, 'Walayar');
    assert.equal(bV2v.hazardAlerts[0].status, 'new');
    assert.ok(bV2v.hazardAlerts[0].aheadM > 0);
    assert.ok(bV2v.carsOnline >= 3);
    assert.equal((await carC('/api/v2v')).hazardAlerts.length, 0); // different road
    assert.equal((await carA('/api/v2v')).hazardAlerts.length, 0); // not echoed to the sender

    await carD('/api/route/plan', { from: 'Palakkad', to: 'Coimbatore' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal((await carD('/api/v2v')).hazardAlerts.length, 1); // planned into it later

    // Finding a detour needs the online road router
    assert.equal((await carB('/api/route/avoid', { hazardId: bV2v.hazardAlerts[0].hazardId })).status, 409);
    const dismissed = await carB('/api/v2v/hazard/dismiss', { hazardId: bV2v.hazardAlerts[0].hazardId });
    assert.equal(dismissed.alert.status, 'dismissed');

    // A message without a place goes to every other car
    const chat = await carC('/api/v2v/ping', { message: 'Fog near Dindigul, drive slow' });
    assert.ok(chat.delivered >= 3);
    assert.ok((await carB('/api/v2v')).messages.some((m) => m.message === 'Fog near Dindigul, drive slow'));

    // An unknown place is refused rather than guessed
    assert.equal((await carA('/api/v2v/ping', { message: 'Blocked', place: 'Nowhereville' })).status, 400);

    // 10. An SOS shows on every other car's map; another driver can head there to help
    assert.equal((await carB('/api/v2v')).emergencies.length, 0);
    const sos = await carA('/api/sos/trigger', { reason: 'Car breakdown, need help', latLng: hazardSpot });
    assert.ok(sos.reached >= 3);
    const seenByC = (await carC('/api/v2v')).emergencies;
    assert.equal(seenByC.length, 1); // every car, not only the ones on the same road
    assert.equal(seenByC[0].reason, 'Car breakdown, need help');
    assert.deepEqual(seenByC[0].latLng, hazardSpot);
    assert.ok(seenByC[0].distanceKm > 0);
    assert.equal((await carA('/api/v2v')).emergencies.length, 0); // not shown to the sender

    const going = await carB('/api/sos/respond', { emergencyId: seenByC[0].id });
    assert.equal(going.ok, true);
    assert.deepEqual(going.activeRoute.waypoints.at(-1).latLng, hazardSpot); // routed to the car in need
    assert.equal((await carB('/api/v2v')).emergencies[0].responding, true);
    const aSos = await carA('/api/sos');
    assert.equal(aSos.sosState.responders.length, 1);
    assert.equal((await carA('/api/sos/respond', { emergencyId: seenByC[0].id })).status, 404); // not your own

    await carA('/api/sos/resolve', {});
    assert.equal((await carC('/api/v2v')).emergencies.length, 0);
    assert.equal((await carB('/api/sos/respond', { emergencyId: seenByC[0].id })).status, 404);

    // 10b. A medical emergency: the car keeps driving, and only cars within 30 km see it
    await carC('/api/route/plan', { from: 'Chennai', to: 'Tambaram' });
    const medical = await carA('/api/medical/start', { latLng: hazardSpot });
    assert.equal(medical.ok, true);
    assert.equal(medical.medical.active, true);
    assert.deepEqual(medical.medical.hospitals, []); // looking hospitals up needs the internet
    const nearMedical = (await carD('/api/v2v')).medicalCars;
    assert.equal(nearMedical.length, 1);
    assert.ok(nearMedical[0].distanceKm <= 30);
    assert.ok((await carD('/api/v2v')).messages.some((m) => /give way/.test(m.message)));
    assert.equal((await carC('/api/v2v')).medicalCars.length, 0); // Chennai is far away
    assert.equal((await carA('/api/v2v')).medicalCars.length, 0); // not shown to the sender
    assert.equal((await carA('/api/vehicles')).controls.ambulancePriorityMode, true); // green signals
    assert.equal((await carA('/api/medical/hospital', { hospitalId: 'node/1' })).status, 404);
    assert.equal((await carA('/api/sos')).medical.active, true);
    await carA('/api/medical/end', {});
    assert.equal((await carA('/api/sos')).medical.active, false);
    assert.equal((await carD('/api/v2v')).medicalCars.length, 0);
    assert.equal((await carA('/api/medical/hospital', { hospitalId: 'node/1' })).status, 409);

    // 10c. VIP movement: a purple dot for cars within 30 km, until its driver turns it off
    const vipOn = await carA('/api/vip/start', { latLng: hazardSpot });
    assert.equal(vipOn.vip.active, true);
    const nearVip = (await carD('/api/v2v')).vipCars;
    assert.equal(nearVip.length, 1);
    assert.ok((await carD('/api/v2v')).messages.some((m) => /VIP movement/.test(m.message)));
    assert.equal((await carC('/api/v2v')).vipCars.length, 0); // Chennai is far away
    assert.equal((await carA('/api/v2v')).vipCars.length, 0); // not shown to the sender
    assert.equal((await carA('/api/sos')).vip.active, true);
    await carA('/api/vip/end', {});
    assert.equal((await carA('/api/sos')).vip.active, false);
    assert.equal((await carD('/api/v2v')).vipCars.length, 0);

    // 11. Car or Bike: the chosen mode sets the vehicle, its cruise speed and the plan
    const bikeTrip = await carC('/api/route/plan', { from: 'Madurai', to: 'Trichy', cruiseSpeedKmh: 55, travelMode: 'bike' });
    assert.equal(bikeTrip.activeRoute.travelMode, 'bike');
    assert.equal(bikeTrip.plan.plannedCruiseKmh, 45); // capped below the bike speed limit
    assert.equal((await carC('/api/vehicles')).vehicles.find((v) => v.isPrimary).vehicleType, 'bike');
    const carTrip = await carC('/api/route/plan', { from: 'Madurai', to: 'Trichy', cruiseSpeedKmh: 55, travelMode: 'car' });
    assert.equal(carTrip.plan.plannedCruiseKmh, 55);
    assert.equal((await carC('/api/vehicles')).vehicles.find((v) => v.isPrimary).vehicleType, 'car');
    // In heavy traffic a bike filters through, so it can beat the faster-cruising car
    const jammed = { totalLengthM: 10000, waypoints: [{ distanceM: 0, traffic: 'heavy' }, { distanceM: 10000 }] };
    assert.ok(modeTripSec(jammed, 'bike', 55) < modeTripSec(jammed, 'car', 55));

    // 12. The admin sees each driver's car and can drive its sensors and close its SOS
    const fleet = await admin('/api/admin/fleet');
    const seenA = fleet.cars.find((c) => c.carId === 'smoke-car-a');
    assert.ok(seenA && seenA.online);
    assert.ok(!fleet.cars.some((c) => c.carId === 'default')); // the test car isn't a driver
    const sensed = await admin('/api/admin/cars/smoke-car-a/telemetry', { tyrePsi: 18 }, 'PATCH');
    assert.equal(sensed.vehicle.tyrePsi, 18);
    assert.equal((await carA('/api/vehicles')).vehicles.find((v) => v.isPrimary).tyrePsi, 18);
    assert.equal((await carA('/api/vehicles')).controls.v2vBroadcast, true);
    await carA('/api/sos/trigger', { reason: 'Flat tyre' });
    assert.equal((await admin('/api/admin/fleet')).emergencies.length, 1);
    await admin('/api/admin/cars/smoke-car-a/sos/resolve', {});
    assert.equal((await carA('/api/sos')).sosState.active, false);
    assert.equal((await admin('/api/admin/cars/nobody/reset', {})).status, 404);

    // 13. Nearby chat: signed-in drivers only, typing only while stopped, 30 km reach
    const signIn = async (asCarFn, licenceNo, password) => {
      await asCarFn('/api/auth/login', { licenceNo, password });
      await asCarFn('/api/auth/verify', { method: 'otp', code: '1234' });
    };
    assert.equal((await carB('/api/chat', { text: 'Hello' })).status, 401); // not signed in
    await signIn(carB, 'KA01-2021-0098412', 'demo1234');
    await signIn(carD, 'TN38-2022-0041205', 'secret12');
    const patchSpeed = (car, speedKmh) =>
      fetch(`${base}/api/vehicle/telemetry`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-Vegatha-Car': car },
        body: JSON.stringify({ speedKmh }),
      });
    await patchSpeed('smoke-car-b', 40);
    const moving = await carB('/api/chat', { text: 'Market road flooded', latLng: hazardSpot });
    assert.equal(moving.status, 409);
    assert.equal(moving.code, 'moving');
    await patchSpeed('smoke-car-b', 0);
    const tinyJpeg = `data:image/jpeg;base64,${Buffer.from('fake-jpeg-bytes').toString('base64')}`;
    const posted = await carB('/api/chat', {
      kind: 'lookingfor',
      text: 'Lost a black backpack near the bus stand',
      image: tinyJpeg,
      latLng: hazardSpot,
    });
    assert.equal(posted.ok, true);
    assert.equal((await carB('/api/chat', { text: 'Again', latLng: hazardSpot })).status, 429); // too soon

    const nearChat = (car, latLng) =>
      fetch(`${base}/api/chat?lat=${latLng[0]}&lng=${latLng[1]}`, { headers: { 'X-Vegatha-Car': car } }).then((r) => r.json());
    const near = await nearChat('smoke-car-d', [10.95, 76.85]); // ~7 km away
    assert.equal(near.messages.length, 1);
    assert.equal(near.messages[0].hasImage, true);
    assert.equal((await nearChat('smoke-car-d', [13.08, 80.27])).messages.length, 0); // Chennai: too far
    const img = await fetch(`${base}/api/chat/${posted.message.id}/image`);
    assert.equal(img.headers.get('content-type'), 'image/jpeg');

    // "I've seen this" is one tap, so it works while moving, and reaches the poster wherever they are
    await patchSpeed('smoke-car-d', 30);
    const seen = await carD('/api/chat', { kind: 'seen', replyTo: posted.message.id, latLng: [10.95, 76.85] });
    assert.equal(seen.ok, true);
    const bView = (await nearChat('smoke-car-b', [13.08, 80.27])).messages;
    assert.ok(bView.some((m) => m.kind === 'seen' && m.replyTo?.mine));

    // Reports hide a message after three drivers; the admin can delete and block
    await carA('/api/chat/' + posted.message.id + '/report', {});
    const modView = await admin('/api/admin/chat');
    assert.equal(modView.messages.find((m) => m.id === posted.message.id).reports, 1);
    await admin('/api/admin/chat/block', { licenceKey: 'KA0120210098412' });
    assert.equal((await nearChat('smoke-car-d', [10.95, 76.85])).messages.some((m) => m.id === posted.message.id), false);
    await patchSpeed('smoke-car-b', 0);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal((await carB('/api/chat', { text: 'Hi again', latLng: hazardSpot })).status, 403);

    // Directions to a spot someone shared
    const toSpot = await carD('/api/route/to', { latLng: hazardSpot, label: 'Sighting' });
    assert.equal(toSpot.ok, true);
    assert.deepEqual(toSpot.activeRoute.waypoints.at(-1).latLng, hazardSpot);

    console.log('ALL SERVER SMOKE TESTS PASSED');
  } finally {
    server.close();
  }
});
