import assert from 'node:assert/strict';
import { applyRoadDistance, buildRouteDefinition } from '../shared/simulation.js';
import { createApp } from './index.js';

// Keep the smoke test offline and deterministic: no OSRM road-distance lookups
process.env.ROAD_DISTANCE = 'off';
process.env.DRIVERS_FILE = 'off'; // don't touch the real driver accounts file

// Real-road rescaling keeps every progress fraction and renames KM-marked signals
{
  const route = buildRouteDefinition('Palakkad', 'Coimbatore');
  const before = route.junctions.map((j) => j.distanceM / route.totalLengthM);
  assert.equal(applyRoadDistance(route, 56000), true);
  assert.equal(route.totalLengthM, 56000);
  route.junctions.forEach((j, i) => assert.ok(Math.abs(j.distanceM / 56000 - before[i]) < 0.001));
  assert.ok(route.junctions.some((j) => j.name.includes(`KM ${Math.round(route.junctions[1].distanceM / 1000)}`)));
  assert.equal(applyRoadDistance(route, 99000), false); // applied only once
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

    // 6. Admin toggle
    const adminRes = await fetch(`${base}/api/admin`).then((r) => r.json());
    assert.equal(adminRes.vehicles.length, 4);

    // 6b. V2V ping is refused (409) while the mesh is muted, accepted once unmuted
    const toggleV2V = (value) =>
      fetch(`${base}/api/admin/toggle`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'v2vBroadcast', value }),
      });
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
    };
    const registerRes = await post('/api/auth/register', driver).then((r) => r.json());
    assert.equal(registerRes.ok, true);
    assert.equal(registerRes.user.name, 'Sudheesh Villa');
    assert.equal('passwordHash' in registerRes.user, false);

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

    console.log('ALL SERVER SMOKE TESTS PASSED');
  } finally {
    server.close();
  }
});
