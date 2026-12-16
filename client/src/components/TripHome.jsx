import React, { useEffect, useState } from 'react';
import { ArrowUpDown, Bike, Car, Clock, LocateFixed, Map as MapIcon, MapPin, Navigation, Search } from 'lucide-react';
import { modeTripSec } from '@shared/simulation.js';
import Avatar from './Avatar.jsx';
import PlaceInput from './PlaceInput.jsx';
import { formatDuration, formatNavDistance, remainingTrip, unlockSpeech } from '../utils/navigation.js';
import { getPositionOnce, MY_LOCATION } from '../utils/gps.js';

const PRESETS = [
  ['Trivandrum', 'Bengaluru'],
  ['Trivandrum', 'Chennai'],
  ['Trivandrum', 'Palakkad'],
];

const MODES = [
  { id: 'car', label: 'Car', Icon: Car },
  { id: 'bike', label: 'Bike', Icon: Bike },
];

const TRAFFIC_TEXT = {
  clear: { cls: 'green', text: 'Usual traffic' },
  moderate: { cls: 'amber', text: 'Some slow traffic' },
  heavy: { cls: 'red', text: 'Heavy traffic on the way' },
};

const ARRIVAL_WORD = { green: 'Green', amber: 'Amber', red: 'Red', wait: 'Short wait' };

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

/**
 * Phones and tablets: the screen after login. "Where to?" first; once a route is found it
 * shows the time for Car and Bike and every signal on the way, and Start opens the map.
 */
export default function TripHome({
  user,
  activeRoute,
  plan,
  vehicle,
  showRoute,
  variant = 'page', // 'page' (phones/tablets) | 'side' (web: the panel beside the map)
  gpsMode = false, // the phone's GPS moves the car; otherwise the demo drives it along the route
  onGpsMode,
  cruiseKmh = 55,
  onPlanRoute,
  onStart,
  onViewMap,
}) {
  const firstName = String(user?.name || 'Driver').split(' ')[0];
  const [from, setFrom] = useState('');
  // Where the phone is, found when the planner opens: { latLng, at } | null
  const [here, setHere] = useState(null);
  const [locating, setLocating] = useState(false);
  const [locNote, setLocNote] = useState(null);
  const [to, setTo] = useState('');
  // Suggestions the driver picked: { label, latLng }, kept only while the field still shows that label
  const [fromPick, setFromPick] = useState(null);
  const [toPick, setToPick] = useState(null);
  const [mode, setMode] = useState(() => activeRoute?.travelMode || (vehicle?.vehicleType === 'bike' ? 'bike' : 'car'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  // Start from where you are: ask for the position once, as the planner opens
  async function locate() {
    setLocating(true);
    setLocNote(null);
    try {
      const latLng = await getPositionOnce(10000);
      setHere({ latLng, at: Date.now() });
      setFrom((f) => (f.trim() ? f : MY_LOCATION)); // never overwrite a place the driver typed
    } catch (err) {
      setLocNote(`${err.message} Type where you are starting from instead.`);
    } finally {
      setLocating(false);
    }
  }

  useEffect(() => {
    locate();
  }, []);

  // Keep Car / Bike in step with the route that was planned
  useEffect(() => {
    if (activeRoute?.travelMode) setMode(activeRoute.travelMode);
  }, [activeRoute?.id, activeRoute?.travelMode]);

  async function findRoute(fromPlace, toPlace, travelMode = mode) {
    if (!fromPlace.trim() || !toPlace.trim()) {
      setError('Enter where you are starting from and where you are going.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let fromLatLng;
      // "My location" only sets where the trip starts; the Drive choice decides who moves the car
      if (fromPlace === MY_LOCATION) {
        // A fix from the last two minutes is still where you are
        fromLatLng = here && Date.now() - here.at < 120000 ? here.latLng : await getPositionOnce();
      } else if (fromPick?.label === fromPlace.trim()) {
        fromLatLng = fromPick.latLng;
      }
      const toLatLng = toPick?.label === toPlace.trim() ? toPick.latLng : undefined;
      const res = await onPlanRoute({
        from: fromPlace.trim(),
        to: toPlace.trim(),
        fromLatLng,
        toLatLng,
        cruiseSpeedKmh: cruiseKmh,
        startDrive: false,
        travelMode,
      });
      if (res?.ok === false) setError(res.message || 'Could not find that route.');
    } catch (err) {
      setError(err.message || 'Could not find that route.');
    } finally {
      setBusy(false);
    }
  }

  function chooseMode(next) {
    setMode(next);
    // Re-plan, so the signal colours on arrival and the time are for this vehicle
    if (showRoute && activeRoute && activeRoute.travelMode !== next) {
      findRoute(activeRoute.from, activeRoute.to, next);
    }
  }

  const routeLenM = activeRoute?.totalLengthM || 1;
  const trip = remainingTrip(plan, 0, routeLenM);
  const planned = activeRoute?.travelMode || 'car';
  const times = MODES.map((m) => ({ ...m, sec: m.id === planned ? trip.sec : modeTripSec(activeRoute, m.id, cruiseKmh) }));
  const traffic = TRAFFIC_TEXT[trip.traffic] || TRAFFIC_TEXT.clear;
  const signals = plan?.preTravelSignals || [];
  const midTrip = vehicle && vehicle.progress > 0 && vehicle.progress < 1;

  return (
    <div className={`trip-home ${variant}`}>
      <div className="trip-hello">
        <Avatar name={user?.name} photo={user?.photo} size={44} />
        <div>
          <div className="muted">{greeting()},</div>
          <div className="trip-hello-name">{firstName}</div>
        </div>
        {variant === 'page' && (
          <button type="button" className="btn btn-sm trip-view-map" onClick={onViewMap}>
            <MapIcon size={15} />
            View map
          </button>
        )}
      </div>

      <form
        className="card trip-where"
        onSubmit={(e) => {
          e.preventDefault();
          findRoute(from, to);
        }}
      >
        <div className="trip-where-title">Where to?</div>
        <div className="trip-fields">
          <div className="trip-field">
            <span className="trip-dot start" />
            <PlaceInput
              value={from}
              onChange={setFrom}
              onPick={setFromPick}
              near={here?.latLng}
              myLocation={MY_LOCATION}
              placeholder={locating ? 'Finding your location…' : 'Starting from'}
              ariaLabel="Starting from"
            />
            <button
              type="button"
              className="round-btn"
              onClick={() => {
                setFrom(MY_LOCATION);
                if (!here) locate();
              }}
              aria-label="Use my location"
              title="Use my location"
            >
              <LocateFixed size={17} />
            </button>
          </div>
          <button
            type="button"
            className="round-btn trip-swap"
            onClick={() => {
              setFrom(to);
              setTo(from);
              setFromPick(toPick);
              setToPick(fromPick);
            }}
            aria-label="Swap start and destination"
          >
            <ArrowUpDown size={16} />
          </button>
          <div className="trip-field">
            <MapPin size={16} className="trip-dot-pin" />
            <PlaceInput
              value={to}
              onChange={setTo}
              onPick={setToPick}
              near={here?.latLng}
              placeholder="Search a place, landmark or address"
              ariaLabel="Destination"
            />
          </div>
        </div>

        {locNote && <div className="trip-loc-note">{locNote}</div>}

        <div className="segmented trip-modes" role="group" aria-label="Car or bike">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              className={`seg-btn ${mode === m.id ? 'active' : ''}`}
              onClick={() => chooseMode(m.id)}
              disabled={busy}
            >
              <m.Icon size={15} />
              {m.label}
            </button>
          ))}
        </div>

        <div className="trip-drive">
          <span className="muted">Drive</span>
          <div className="segmented" role="group" aria-label="Who moves the car">
            <button
              type="button"
              className={`seg-btn ${!gpsMode ? 'active' : ''}`}
              onClick={() => onGpsMode?.(false)}
            >
              Demo drive
            </button>
            <button
              type="button"
              className={`seg-btn ${gpsMode ? 'active' : ''}`}
              onClick={() => onGpsMode?.(true)}
            >
              <LocateFixed size={13} />
              Phone GPS
            </button>
          </div>
        </div>
        <div className="muted trip-drive-note">
          {gpsMode
            ? 'The car follows where your phone really is. Use this while actually driving.'
            : 'The car drives the route by itself, for trying the app or showing it.'}
        </div>

        {error && <div className="trip-error">{error}</div>}

        <button type="submit" className="btn btn-primary trip-find" disabled={busy}>
          <Search size={16} />
          {busy ? 'Finding route…' : 'Show route'}
        </button>

        <div className="trip-presets">
          {PRESETS.map(([a, b]) => (
            <button
              key={`${a}-${b}`}
              type="button"
              className="btn btn-chip"
              disabled={busy}
              onClick={() => {
                setFrom(a);
                setTo(b);
                findRoute(a, b);
              }}
            >
              {a} → {b}
            </button>
          ))}
        </div>
      </form>

      {showRoute && activeRoute && (
        <div className="card trip-route">
          <div className="trip-route-head">
            <div style={{ minWidth: 0 }}>
              <div className="muted">Your route</div>
              <div className="trip-route-name">
                {activeRoute.from} → {activeRoute.to}
              </div>
            </div>
          </div>

          <div className="trip-times" role="group" aria-label="Time by car or bike">
            {times.map((m) => (
              <button
                key={m.id}
                type="button"
                className={`trip-time${mode === m.id ? ' active' : ''}`}
                onClick={() => chooseMode(m.id)}
                disabled={busy}
              >
                <m.Icon size={20} />
                <span className="trip-time-value">{formatDuration(m.sec)}</span>
                <span className="muted">{m.label}</span>
              </button>
            ))}
          </div>

          <div className="trip-summary">
            <span>{plan?.totalDistanceLabel || formatNavDistance(routeLenM)}</span>
            <span className={`eta-${traffic.cls}`}>{traffic.text}</span>
            <span>
              {signals.length} signal{signals.length === 1 ? '' : 's'}
              {signals.length > 0 && ` • ${plan.greenWaveCount} green on arrival`}
            </span>
            {plan?.greenWave && signals.length > 0 && (
              <span className="eta-green">
                Green wave: follow the advised speed for no red lights
                {plan.greenWaveStartDelaySec > 0 && ` • start in ~${plan.greenWaveStartDelaySec}s for more greens`}
              </span>
            )}
          </div>

          {signals.length > 0 && (
            <div className="trip-signals">
              <div className="trip-signals-title">
                <Clock size={15} />
                Signals on the way ({signals.length})
              </div>
              {activeRoute.signalLookup === 'pending' && (
                <div className="trip-signals-note">
                  Finding the real traffic lights on this road… long routes take a minute or two. The list
                  updates by itself.
                </div>
              )}
              {activeRoute.signalLookup !== 'pending' && activeRoute.signalSource !== 'osm' && (
                <div className="trip-signals-note">
                  {activeRoute.signalSource === 'mixed'
                    ? 'Some stretches show estimated signals (map data unavailable there).'
                    : 'Estimated signals — real traffic light data isn’t available for this road right now.'}
                </div>
              )}
              {signals.map((s, i) => (
                <div key={s.junctionId} className="trip-signal">
                  <span className="trip-signal-n">{i + 1}</span>
                  <span className={`signal-lamp ${s.arrivalColor}`} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="trip-signal-name">{s.name}</div>
                    <div className="muted">
                      {s.distanceLabel} • reach in {s.etaLabel}
                    </div>
                  </div>
                  <span className={`pill ${s.arrivalColor}`}>
                    {!plan.greenWave
                      ? `${ARRIVAL_WORD[s.arrivalColor]} on arrival`
                      : s.arrivalColor === 'green'
                        ? `Green at ${s.recommendedSpeedKmh} km/h`
                        : `Short wait ~${s.waitSec}s`}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="trip-start-bar">
            <button
              type="button"
              className="btn-teal trip-start"
              disabled={busy}
              onClick={() => {
                unlockSpeech(); // inside the tap, so voice guidance may speak later
                onStart();
              }}
            >
              <Navigation size={18} />
              {midTrip ? 'Continue' : 'Start'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
