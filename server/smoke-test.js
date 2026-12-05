import assert from 'node:assert/strict';
import { createApp } from './index.js';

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

    const goodLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Aarav Rao', licenceNo: 'TN38-2022-0041205' }),
    }).then((r) => r.json());
    assert.equal(goodLogin.ok, true);
    assert.equal(goodLogin.user.authenticated, true);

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
