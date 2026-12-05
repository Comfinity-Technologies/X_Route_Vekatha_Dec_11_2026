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

### Smoke Test
```bash
npm run smoke
```
