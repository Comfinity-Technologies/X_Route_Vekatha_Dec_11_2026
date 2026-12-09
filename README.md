# Exroute Vegatha iBox — Hybrid Simulation Demo & API

Working clickable prototype and Simulation API for the **Exroute Vegatha Information Box (iBox)** (18 December 2026 concept demo).

## Architecture (Online API + Offline Fallback)

- `shared/lockedData.js` & `shared/simulation.js`: Single source of truth for locked corridor waypoints, `LOC-1` / `LOC-2`, 4 clock-synced traffic signal junctions, safety rules, and lock interlock logic.
- `server/index.js`: Node.js + Express Simulation REST API (`/api/...`) maintaining live fleet state, telemetry, SOS, bills, and Admin ON/OFF toggles.
- `client/`: React + Vite frontend calling `client/src/services/iboxApi.js` (wrapped functions like `getSignalState` and `getVehicles`). If the API server is unavailable, it seamlessly falls back to the in-browser offline simulation engine with `localStorage` persistence and an offline vector corridor map.

## Running Locally

### Option 1: Development Mode (Live API + Vite Hot Reload)
Terminal 1 (Simulation API on `http://localhost:4000`):
```bash
npm run dev:server
```
Terminal 2 (React Frontend on `http://localhost:5173`):
```bash
npm run dev:client
```

### Option 2: Single-Server Demo Mode (Built Frontend + API on Port 4000)
```bash
npm run build:client
npm start
```
Then open `http://localhost:4000`.

### Driver App and Admin Console
- **Drivers** open the main address (`http://localhost:4000`). They see only what they use: Map, My Vehicle,
  SOS, Parking & Pay, Help (the in-app user manual) and their profile.
- **Admins** open `/admin` (`http://localhost:4000/admin`) and sign in with the admin password. The console
  shows every driver on a live map, active SOS alerts, each vehicle's status, the system switches (applied
  to all drivers), and the demo tools: sensor simulator, simulation speed, reset a driver, Roadmap.
- Set the password with the `ADMIN_PASSWORD` environment variable before starting the server, e.g.
  `ADMIN_PASSWORD=choose-a-strong-one npm start` (PowerShell: `$env:ADMIN_PASSWORD='choose-a-strong-one'; npm start`). Without it the password is `vegatha-admin` (the server
  prints a warning); change it before sharing the app with anyone.

### Real Traffic Signals (saved and preloaded)
Real traffic-light positions come from OpenStreetMap's public servers, which are slow on long
highways (Chennai → Kanyakumari took about 19 minutes). So each road's signals are looked up
once and saved in `server/data/lookup-cache.json`:
- A saved road is instant for every later driver, in either direction.
- A stretch the public servers didn't answer is saved as missing, shows estimated signals, and
  is retried in the background (at most every 10 minutes).
- The main routes in `server/mainRoutes.js` are preloaded each time the server starts (look for
  `Signals preload:` lines in its log). Add the client's busiest roads to that list.
- Before a demo you can also run `npm run preload-signals` with the server stopped; it waits
  until each main route is done and prints what it found. Run it again to retry missing stretches.

### Two-Laptop V2V Demo (Hazard Alerts Between Cars)
Each browser tab is its own car (own driver, route and fleet) on the server, so cars on
different laptops can warn each other.

1. On **laptop A**, run Option 2 (`npm run build:client` then `npm start`) and find its Wi-Fi
   IP with `ipconfig` (e.g. `192.168.1.20`). Allow Node.js through the Windows firewall when asked.
2. On **laptop B** (same Wi-Fi), open `http://192.168.1.20:4000`. Laptop A opens `http://localhost:4000`.
3. Both drivers log in and start a drive on the same road, e.g. **Palakkad → Coimbatore**.
4. On laptop A: Home & Map → **V2V** tab → message *"Highway blocked due to accident, take alternate
   route"*, **Where?** `Walayar` → **Send hazard**.
5. Laptop B shows a red alert with the distance to Walayar. **Take alternate route** re-plans from
   B's current position around the blocked spot; laptop A is told B rerouted.

A hazard only reaches cars whose route passes that spot ahead of them, and stays live for an
hour, so a car that plans that road later is still warned. Leave **Where?** empty to message every
connected car. Place lookup and detours use the public OpenStreetMap services, so laptop A needs
internet (and both need it for the street map). Plan the demo routes once beforehand so they load instantly.

### Smoke Test
```bash
npm run smoke
```
