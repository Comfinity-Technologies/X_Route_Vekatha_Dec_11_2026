import {
  CORRIDOR_INFO,
  EMERGENCY_SERVICES,
  FACILITIES,
  INITIAL_ADMIN_CONTROLS,
  INITIAL_BILLS,
  INITIAL_DEMO_USER,
  INITIAL_FLEET,
  JUNCTIONS,
  KNOWN_CITIES,
  LOCKED_LOCATIONS,
  ROUTE_PRESETS,
  ROUTE_WAYPOINTS,
  VEHICLE_TYPES,
} from './lockedData.js';

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

/**
 * Validates simulated Driving Licence format so only licensed drivers can proceed.
 * Accepts standard formats like KA01-2021-0098412 or TN3820220041205 (>= 8 chars, letters + digits).
 */
export function validateLicenceNo(licenceNo) {
  const raw = String(licenceNo || '').trim().toUpperCase();
  const compact = raw.replace(/[^A-Z0-9]/g, '');
  const letters = (compact.match(/[A-Z]/g) || []).length;
  const digits = (compact.match(/[0-9]/g) || []).length;
  if (compact.length < 8 || letters < 2 || digits < 4) {
    return {
      valid: false,
      normalized: raw,
      reason: 'Enter a valid Driving Licence number (e.g. TN38-2022-0041205 or KA01-2021-0098412).',
    };
  }
  return {
    valid: true,
    normalized: raw,
    reason: 'Driving licence number looks right.',
  };
}

export function createDefaultActiveRoute() {
  return {
    id: CORRIDOR_INFO.id,
    from: 'LOC-1 (Exroute Hub)',
    to: 'LOC-2 (Vegatha Terminal)',
    title: CORRIDOR_INFO.name,
    totalLengthM: CORRIDOR_INFO.totalLengthM,
    tollGateDistanceM: CORRIDOR_INFO.tollGateDistanceM,
    tollFeeInr: CORRIDOR_INFO.tollFeeInr,
    waypoints: ROUTE_WAYPOINTS.map((w) => ({ ...w, traffic: w.traffic || 'clear' })),
    junctions: JUNCTIONS.map((j) => ({ ...j, traffic: j.traffic || 'clear' })),
    cruiseSpeedKmh: 50,
  };
}

/**
 * Interpolates SVG coordinates, lat/lng, road name, traffic, and road speed limit
 * along any active route for a normalized progress [0..1].
 */
export function interpolateAlongRoute(
  progress,
  waypoints = ROUTE_WAYPOINTS,
  totalLengthM = CORRIDOR_INFO.totalLengthM
) {
  const p = clamp(Number.isFinite(progress) ? progress : 0, 0, 1);
  const effectiveTotalM =
    totalLengthM || waypoints[waypoints.length - 1]?.distanceM || CORRIDOR_INFO.totalLengthM;
  const targetDistM = p * effectiveTotalM;

  for (let i = 0; i < waypoints.length - 1; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    if (targetDistM >= a.distanceM && targetDistM <= b.distanceM) {
      const spanM = b.distanceM - a.distanceM || 1;
      const t = clamp((targetDistM - a.distanceM) / spanM, 0, 1);
      return {
        progress: p,
        distanceM: Math.round(targetDistM),
        roadName: t < 0.5 ? a.roadName : b.roadName,
        speedLimitKmh: Math.min(a.speedLimitKmh, b.speedLimitKmh),
        traffic: t < 0.5 ? a.traffic || 'clear' : b.traffic || 'clear',
        svg: {
          x: Math.round((a.svg.x + (b.svg.x - a.svg.x) * t) * 10) / 10,
          y: Math.round((a.svg.y + (b.svg.y - a.svg.y) * t) * 10) / 10,
        },
        latLng: [
          Number((a.latLng[0] + (b.latLng[0] - a.latLng[0]) * t).toFixed(6)),
          Number((a.latLng[1] + (b.latLng[1] - a.latLng[1]) * t).toFixed(6)),
        ],
      };
    }
  }

  const last = waypoints[waypoints.length - 1];
  return {
    progress: p,
    distanceM: Math.round(targetDistM),
    roadName: last.roadName,
    speedLimitKmh: last.speedLimitKmh,
    traffic: last.traffic || 'clear',
    svg: { ...last.svg },
    latLng: [...last.latLng],
  };
}

/**
 * Core clock-based signal calculation (Section 2 & 4).
 * getSignalState(junction, nowMs)
 */
export function getSignalState(junction, nowMs = Date.now(), ambulancePriority = false) {
  if (ambulancePriority) {
    return {
      junctionId: junction.id,
      name: junction.name,
      distanceM: junction.distanceM,
      progress: junction.progress,
      color: 'green',
      remainingSec: 30,
      secondsToNextGreen: 0,
      cycleSec: junction.greenSec + junction.amberSec + junction.redSec,
      priorityOverride: true,
      svg: junction.svg,
      latLng: junction.latLng,
    };
  }

  const greenSec = junction.greenSec ?? 30;
  const amberSec = junction.amberSec ?? 5;
  const redSec = junction.redSec ?? 25;
  const cycleSec = greenSec + amberSec + redSec;
  const offsetSec = junction.offsetSec ?? 0;

  const elapsedSec = Math.floor(nowMs / 1000);
  const posInCycle = ((elapsedSec + offsetSec) % cycleSec + cycleSec) % cycleSec;

  let color = 'green';
  let remainingSec = 0;
  let secondsToNextGreen = 0;

  if (posInCycle < greenSec) {
    color = 'green';
    remainingSec = greenSec - posInCycle;
    secondsToNextGreen = 0;
  } else if (posInCycle < greenSec + amberSec) {
    color = 'amber';
    remainingSec = greenSec + amberSec - posInCycle;
    secondsToNextGreen = remainingSec + redSec;
  } else {
    color = 'red';
    remainingSec = cycleSec - posInCycle;
    secondsToNextGreen = remainingSec;
  }

  return {
    junctionId: junction.id,
    name: junction.name,
    distanceM: junction.distanceM,
    progress: junction.progress,
    color,
    remainingSec,
    secondsToNextGreen,
    cycleSec,
    priorityOverride: false,
    svg: junction.svg,
    latLng: junction.latLng,
  };
}

// --- Green wave: reach every signal while it is green ---
// The signals keep their real timing; the driver is told when to ease off so each light
// is already green on arrival, and never stops at red. A signal that can't be reached on
// green even at a crawl is shown honestly as a short wait — never as a fake green.
export const GREEN_WAVE_MIN_KMH = 15; // slower than this is a crawl; better to stop and wait
const GREEN_SETTLE_SEC = 1; // not in green's very first second
const GREEN_MARGIN_SEC = 3; // and with this much green still left

/**
 * Earliest time (seconds from now, at or after `fromSec`) a car can reach this signal
 * with it green: a moment into the green and well before amber.
 */
export function nextGreenArrivalSec(junction, nowMs, fromSec, ambulancePriority = false) {
  if (ambulancePriority) return fromSec;
  const greenSec = junction.greenSec ?? 30;
  const cycleSec = greenSec + (junction.amberSec ?? 5) + (junction.redSec ?? 25);
  const settle = greenSec > GREEN_SETTLE_SEC + GREEN_MARGIN_SEC ? GREEN_SETTLE_SEC : 0;
  const lastSec = greenSec > GREEN_SETTLE_SEC + GREEN_MARGIN_SEC ? greenSec - GREEN_MARGIN_SEC : greenSec;
  // The same clock as getSignalState (whole seconds), so prediction and lights agree
  const pos = ((Math.floor(nowMs / 1000 + fromSec) + (junction.offsetSec ?? 0)) % cycleSec + cycleSec) % cycleSec;
  if (pos >= settle && pos < lastSec) return fromSec;
  return fromSec + (pos < settle ? settle - pos : cycleSec - pos + settle);
}

/**
 * The green wave for one signal `distanceM` ahead: the speed (no faster than `cruiseKmh`)
 * that reaches it on green. { onGreen, easing, kmh, waitSec }
 */
export function greenWaveFor(junction, distanceM, cruiseKmh, nowMs = Date.now(), ambulancePriority = false) {
  const cruise = Math.max(Number(cruiseKmh) || 0, GREEN_WAVE_MIN_KMH);
  const tMin = Math.max(distanceM, 0) / (cruise / 3.6);
  const t = nextGreenArrivalSec(junction, nowMs, tMin, ambulancePriority);
  if (t <= tMin + 0.01) return { onGreen: true, easing: false, kmh: Math.round(cruise), waitSec: 0 };
  const kmh = (distanceM / t) * 3.6;
  if (kmh >= GREEN_WAVE_MIN_KMH) return { onGreen: true, easing: true, kmh: Math.floor(kmh), waitSec: 0 };
  return { onGreen: false, easing: false, kmh: Math.round(cruise), waitSec: Math.ceil(t - tMin) };
}

/**
 * Green wave for every signal still ahead, in order from where the car is: the speed to
 * hold on the stretch before each one so it is green on arrival (each stretch starts when
 * the previous signal is crossed). Real time, so it holds for real driving and for signal
 * timings from the traffic authority alike.
 * [{ junctionId, aheadM, kmh, onGreen, easing, waitSec }]
 */
export function greenWaveAhead(junctions, posM, direction, cruiseKmh, nowMs = Date.now(), ambulancePriority = false, limit = 40) {
  const cruise = Math.max(Number(cruiseKmh) || 0, GREEN_WAVE_MIN_KMH);
  const ahead = (junctions || [])
    .map((j) => ({ j, aheadM: direction >= 0 ? j.distanceM - posM : posM - j.distanceM }))
    .filter((x) => x.aheadM > 0)
    .sort((a, b) => a.aheadM - b.aheadM)
    .slice(0, limit);
  let tPrev = 0;
  let dPrev = 0;
  return ahead.map(({ j, aheadM }) => {
    const legM = aheadM - dPrev;
    const tMin = tPrev + legM / (cruise / 3.6);
    const t = nextGreenArrivalSec(j, nowMs, tMin, ambulancePriority);
    const legKmh = (legM / Math.max(t - tPrev, 0.1)) * 3.6;
    const easing = t > tMin + 0.01;
    const onGreen = !easing || legKmh >= GREEN_WAVE_MIN_KMH;
    tPrev = t; // a stop at red sets off again as it turns green
    dPrev = aheadM;
    return {
      junctionId: j.id,
      aheadM: Math.round(aheadM),
      kmh: onGreen ? (easing ? Math.floor(legKmh) : Math.round(cruise)) : Math.round(cruise),
      onGreen,
      easing: easing && onGreen,
      waitSec: onGreen ? 0 : Math.ceil(t - tMin),
    };
  });
}

/** How far ahead (seconds of driving) a signal's green is planned for: one light cycle and a bit. */
function greenWavePlanHorizonSec(junction) {
  return (junction.greenSec ?? 30) + (junction.amberSec ?? 5) + (junction.redSec ?? 25) + 15;
}

/**
 * Every speed (whole km/h, GREEN_WAVE_MIN_KMH to `maxKmh`) that reaches `junction` while it
 * is green, as bands [[lo, hi], …]. `arriveSec(kmh)` is how long the car takes to get there
 * at that speed: real driving, or the demo's own pace.
 */
export function greenSpeedBands(junction, nowMs, maxKmh, arriveSec) {
  const bands = [];
  const horizonSec = greenWavePlanHorizonSec(junction);
  for (let kmh = GREEN_WAVE_MIN_KMH; kmh <= maxKmh; kmh++) {
    const t = arriveSec(kmh);
    // Further off than that, nothing to plan yet: the light will have cycled by then
    if (t <= horizonSec && nextGreenArrivalSec(junction, nowMs, t) > t + 0.01) continue;
    const last = bands[bands.length - 1];
    if (last && last[1] === kmh - 1) last[1] = kmh;
    else bands.push([kmh, kmh]);
  }
  return bands;
}

export const SPEED_ADVISORY_TOLERANCE_KMH = 5;

function inSpeedBands(bands, kmh) {
  return bands.some(([lo, hi]) => kmh >= lo && kmh <= hi);
}

// Each band pulled in by the tolerance, so a driver within it of the advised speed still
// makes the green (a narrow band shrinks to its middle)
function insetSpeedBands(bands) {
  const tol = SPEED_ADVISORY_TOLERANCE_KMH;
  return bands.map(([lo, hi]) => (hi - lo >= 2 * tol ? [lo + tol, hi - tol] : [Math.round((lo + hi) / 2), Math.round((lo + hi) / 2)]));
}

function nearestInSpeedBands(bands, kmh) {
  let best = bands[0][0];
  for (const [lo, hi] of bands) {
    const k = clamp(kmh, lo, hi);
    if (Math.abs(k - kmh) < Math.abs(best - kmh)) best = k;
  }
  return best;
}

/**
 * Green-light speed advisory: the speed to hold so the signal ahead is green on arrival,
 * carried on to the signals after it. While the driver's own speed makes the green, that is
 * the speed to hold. Once it misses, the last good speed stays the advice (or the nearest
 * one that works), and more than the tolerance off it says slow down or speed up.
 * `prevTargetKmh` is the speed advised a moment ago. { targetKmh, action: 'keep' | 'slow' | 'faster' } or null
 */
export function speedAdvisory(bands, speedKmh, prevTargetKmh = null) {
  if (!bands?.length || !(speedKmh > 0)) return null;
  const speed = Math.round(speedKmh);
  if (inSpeedBands(bands, speed)) return { targetKmh: speed, action: 'keep' };
  const target =
    prevTargetKmh != null && inSpeedBands(bands, prevTargetKmh)
      ? prevTargetKmh
      : nearestInSpeedBands(insetSpeedBands(bands), prevTargetKmh ?? speed);
  const diff = speed - target;
  const action = diff > SPEED_ADVISORY_TOLERANCE_KMH ? 'slow' : diff < -SPEED_ADVISORY_TOLERANCE_KMH ? 'faster' : 'keep';
  return { targetKmh: target, action };
}

function greenWaveAdvice(wave) {
  if (!wave.onGreen) return `Can't make this green — stop, green in about ${wave.waitSec} s`;
  return wave.easing
    ? `Green wave: ease to ${wave.kmh} km/h — green on arrival`
    : `Green wave: keep ${wave.kmh} km/h — green on arrival`;
}

/**
 * Computes upcoming junction alert (~200 m ahead) and dynamic green-wave speed advice.
 */
export function getUpcomingSignalAdvice(
  vehicle,
  junctions = JUNCTIONS,
  nowMs = Date.now(),
  adminControls = INITIAL_ADMIN_CONTROLS,
  activeRoute = null
) {
  const waypoints = activeRoute?.waypoints || ROUTE_WAYPOINTS;
  const totalLengthM = activeRoute?.totalLengthM || CORRIDOR_INFO.totalLengthM;
  const pos = interpolateAlongRoute(vehicle.progress, waypoints, totalLengthM);
  const direction = vehicle.direction >= 0 ? 1 : -1;

  // Find nearest junction ahead along travel direction
  let nearest = null;
  let minDist = Infinity;

  for (const j of junctions) {
    const rawDelta = direction === 1 ? j.distanceM - pos.distanceM : pos.distanceM - j.distanceM;
    if (rawDelta > 0 && rawDelta < minDist) {
      minDist = rawDelta;
      nearest = j;
    }
  }

  if (!nearest) {
    return {
      hasUpcoming: false,
      message: 'End of locked corridor ahead — prepare to dock at terminal.',
      speedAdvice: null,
      distanceAheadM: 0,
      signal: null,
      isApproachAlert: false,
    };
  }

  const signal = getSignalState(nearest, nowMs, adminControls?.ambulancePriorityMode);
  const distanceAheadM = Math.round(minDist);
  const isApproachAlert = distanceAheadM <= 240;

  const currentSpeedMs = Math.max(vehicle.speedKmh / 3.6, 1);
  const etaSec = vehicle.speedKmh > 0 ? Math.round(distanceAheadM / currentSpeedMs) : null;

  // Predict signal state upon arrival at current speed
  let arrivalColor = signal.color;
  if (etaSec !== null && !signal.priorityOverride) {
    const futureSignal = getSignalState(nearest, nowMs + etaSec * 1000, false);
    arrivalColor = futureSignal.color;
  }

  let alertBanner = `${nearest.name} in ${distanceAheadM} m: ${signal.color.toUpperCase()} for ${signal.remainingSec} s`;
  if (isApproachAlert) {
    alertBanner = `Junction ahead (${distanceAheadM} m): ${signal.color} for ${signal.remainingSec} s`;
  }

  let speedAdvice = null;
  let adviceLevel = 'green';
  let greenWave = null;
  let greenWaveList = null;
  let greenBands = null;

  if (adminControls?.greenWave !== false && !signal.priorityOverride) {
    // The demo drive plans its own (it is what moves the car); real driving is advised here,
    // never faster than the driver is going now
    const limitKmh = Math.min(VEHICLE_TYPES[vehicle.vehicleType]?.speedLimitKmh || 60, pos.speedLimitKmh || 60);
    greenWave =
      vehicle.greenWave?.junctionId === nearest.id
        ? vehicle.greenWave
        : vehicle.waitingAtSignal === nearest.id
          ? { onGreen: false, easing: false, kmh: 0, waitSec: signal.secondsToNextGreen }
          : {
              junctionId: nearest.id,
              ...greenWaveFor(nearest, distanceAheadM, vehicle.speedKmh > 0 ? Math.min(vehicle.speedKmh, limitKmh) : limitKmh, nowMs),
            };
    // Every signal after this one too: distance and the speed to hold for green there
    const holdKmh = Math.min(
      vehicle.greenWaveCruise ?? (vehicle.speedKmh > 0 ? vehicle.speedKmh : activeRoute?.cruiseSpeedKmh || 50),
      limitKmh
    );
    greenWaveList = greenWaveAhead(junctions, pos.distanceM, direction, holdKmh, nowMs);
    if (greenWaveList[0]?.junctionId === nearest.id) greenWaveList[0] = { ...greenWaveList[0], ...greenWave, aheadM: distanceAheadM };
    if (vehicle.waitingAtSignal === nearest.id || (vehicle.speedKmh === 0 && signal.color !== 'green')) {
      greenWave = { ...greenWave, onGreen: false, easing: false, waitSec: signal.secondsToNextGreen };
      speedAdvice = `Stopped at the signal — green in ${signal.secondsToNextGreen} s`;
      adviceLevel = 'amber';
    } else {
      speedAdvice = greenWaveAdvice(greenWave);
      adviceLevel = greenWave.onGreen ? 'green' : 'amber';
      // The speeds that make this green, for the hold-your-speed advisory. The demo drive
      // works them out at its own pace; real driving at real speed. Never over the limit.
      const raw =
        vehicle.greenBands?.junctionId === nearest.id
          ? vehicle.greenBands.bands
          : greenSpeedBands(nearest, nowMs, limitKmh, (kmh) => distanceAheadM / (kmh / 3.6));
      greenBands = raw.map(([lo, hi]) => [lo, Math.min(hi, limitKmh)]).filter(([lo, hi]) => lo <= hi);
    }
  } else if (signal.priorityOverride) {
    speedAdvice = 'Ambulance priority corridor active — clear left lane.';
    adviceLevel = 'amber';
  } else if (vehicle.speedKmh === 0) {
    speedAdvice =
      signal.color === 'green'
        ? `Signal is green (${signal.remainingSec} s left). Safe to proceed.`
        : `Hold position — green in ${signal.secondsToNextGreen} s.`;
    adviceLevel = signal.color === 'green' ? 'green' : 'amber';
  } else if (arrivalColor === 'red' || arrivalColor === 'amber') {
    // Recommend a calm speed that arrives as the next green opens
    const targetWaitSec = Math.max(signal.secondsToNextGreen + 2, 10);
    const idealKmh = Math.round((distanceAheadM / targetWaitSec) * 3.6);
    const recommendedKmh = clamp(Math.round(idealKmh / 5) * 5, 20, 35);
    speedAdvice = `Slow to ${recommendedKmh} km/h to catch green`;
    adviceLevel = 'amber';
  } else {
    speedAdvice = `Maintain ${Math.min(vehicle.speedKmh, VEHICLE_TYPES[vehicle.vehicleType]?.speedLimitKmh || 60)} km/h — green wave on arrival`;
    adviceLevel = 'green';
  }

  return {
    hasUpcoming: true,
    junctionId: nearest.id,
    junctionName: nearest.name,
    distanceAheadM,
    etaSec,
    isApproachAlert,
    alertBanner,
    speedAdvice,
    adviceLevel,
    greenWave,
    greenBands,
    greenWaveAhead: greenWaveList,
    signal,
  };
}

/**
 * Evaluates all Section 4 safety rules with green / amber / red severity.
 */
export function evaluateSafety(vehicle, activeRoute = null) {
  const typeMeta = VEHICLE_TYPES[vehicle.vehicleType] || VEHICLE_TYPES.car;
  const waypoints = activeRoute?.waypoints || ROUTE_WAYPOINTS;
  const totalLengthM = activeRoute?.totalLengthM || CORRIDOR_INFO.totalLengthM;
  const roadInfo = interpolateAlongRoute(vehicle.progress, waypoints, totalLengthM);
  const typeLimit = typeMeta.speedLimitKmh;
  const activeLimit = Math.min(typeLimit, roadInfo.speedLimitKmh);
  const alerts = [];

  if (vehicle.speedKmh > typeLimit) {
    alerts.push({
      id: 'OVERSPEED_TYPE',
      level: 'red',
      title: 'Overspeed Danger',
      detail: `${vehicle.speedKmh} km/h exceeds ${typeMeta.label} limit (${typeLimit} km/h).`,
    });
  } else if (vehicle.speedKmh > activeLimit) {
    alerts.push({
      id: 'OVERSPEED_ROAD',
      level: 'amber',
      title: 'Road Zone Speed Warning',
      detail: `${vehicle.speedKmh} km/h exceeds ${roadInfo.roadName} limit (${activeLimit} km/h).`,
    });
  }

  // On a two-wheeler the same restraint check means the helmet
  if (typeMeta.twoWheeler) {
    if (!vehicle.seatBelt && vehicle.speedKmh > 0) {
      alerts.push({
        id: 'HELMET_MOVING',
        level: 'red',
        title: 'No Helmet',
        detail: 'Helmet is OFF while riding.',
      });
    } else if (!vehicle.seatBelt) {
      alerts.push({
        id: 'HELMET_IDLE',
        level: 'amber',
        title: 'Wear Helmet',
        detail: 'Put on your helmet before riding.',
      });
    }
  } else if (!vehicle.seatBelt && vehicle.speedKmh > 0) {
    alerts.push({
      id: 'SEATBELT_MOVING',
      level: 'red',
      title: 'Seat Belt Unfastened',
      detail: 'Seat belt is OFF while vehicle is moving.',
    });
  } else if (!vehicle.seatBelt) {
    alerts.push({
      id: 'SEATBELT_IDLE',
      level: 'amber',
      title: 'Fasten Seat Belt',
      detail: 'Seat belt is currently unfastened.',
    });
  }

  const doorOpen = vehicle.doorOpen && !typeMeta.twoWheeler; // two-wheelers have no doors
  if (doorOpen && vehicle.speedKmh > 0) {
    alerts.push({
      id: 'DOOR_MOVING',
      level: 'red',
      title: 'Door Open While Moving',
      detail: 'Close all doors immediately before continuing.',
    });
  } else if (doorOpen) {
    alerts.push({
      id: 'DOOR_OPEN',
      level: 'amber',
      title: 'Door Open',
      detail: 'Vehicle door is open while stationary.',
    });
  }

  if (vehicle.tyrePsi < 22) {
    alerts.push({
      id: 'TYRE_CRITICAL',
      level: 'red',
      title: 'Critical Tyre Pressure',
      detail: `Tyre pressure ${vehicle.tyrePsi} PSI is dangerously low (< 22 PSI).`,
    });
  } else if (vehicle.tyrePsi < 26) {
    alerts.push({
      id: 'TYRE_LOW',
      level: 'amber',
      title: 'Low Tyre Pressure',
      detail: `Tyre pressure ${vehicle.tyrePsi} PSI is below 26 PSI threshold.`,
    });
  }

  if (vehicle.fuelPct < 8) {
    alerts.push({
      id: 'FUEL_CRITICAL',
      level: 'red',
      title: 'Critical Fuel Level',
      detail: `Fuel at ${vehicle.fuelPct}% — refuel immediately.`,
    });
  } else if (vehicle.fuelPct < 15) {
    alerts.push({
      id: 'FUEL_LOW',
      level: 'amber',
      title: 'Low Fuel Warning',
      detail: `Fuel at ${vehicle.fuelPct}% (below 15% threshold).`,
    });
  }

  if (vehicle.slopeDeg > 22) {
    alerts.push({
      id: 'SLOPE_DANGER',
      level: 'red',
      title: 'Severe Tilt / Slope Danger',
      detail: `Road inclination at ${vehicle.slopeDeg}° — rollover risk.`,
    });
  } else if (vehicle.slopeDeg > 15) {
    alerts.push({
      id: 'SLOPE_WARN',
      level: 'amber',
      title: 'Steep Slope Warning',
      detail: `Slope ${vehicle.slopeDeg}° exceeds 15° warning limit.`,
    });
  }

  const isHeavyVehicle = vehicle.vehicleType === 'truck' || vehicle.vehicleType === 'bus';
  if (isHeavyVehicle && vehicle.loadPct > 100) {
    alerts.push({
      id: 'OVERLOAD_HEAVY',
      level: 'red',
      title: 'Overload Violation (>100%)',
      detail: `${typeMeta.label} load at ${vehicle.loadPct}% — exceeds safe axle capacity.`,
    });
  } else if (vehicle.loadPct > 100) {
    alerts.push({
      id: 'OVERLOAD_CAR',
      level: 'amber',
      title: 'High Payload Warning',
      detail: `Load at ${vehicle.loadPct}% exceeds recommended capacity.`,
    });
  }

  let overallLevel = 'green';
  if (alerts.some((a) => a.level === 'red')) {
    overallLevel = 'red';
  } else if (alerts.some((a) => a.level === 'amber')) {
    overallLevel = 'amber';
  }

  return {
    overallLevel,
    vehicleLimitKmh: typeLimit,
    roadLimitKmh: roadInfo.speedLimitKmh,
    effectiveLimitKmh: activeLimit,
    roadName: roadInfo.roadName,
    alerts,
  };
}

/**
 * Safety Interlock Rule (Module 5 / Section 4):
 * Lock command is refused unless speed is 0.
 */
export function attemptVehicleLock(vehicle, wantLocked) {
  if (wantLocked && vehicle.speedKmh > 0) {
    return {
      ok: false,
      blocked: true,
      locked: vehicle.locked,
      reason: `Can't lock while moving (${vehicle.speedKmh} km/h). Stop the vehicle first.`,
    };
  }

  return {
    ok: true,
    blocked: false,
    locked: Boolean(wantLocked),
    reason: wantLocked
      ? 'Vehicle locked safely (speed verified at 0 km/h).'
      : 'Vehicle unlocked and ready.',
  };
}

export function createInitialSimulationState() {
  return {
    startedAt: Date.now(),
    simPace: '1x', // real driving speed, like a real navigation app; 'auto' / 10x / 50x are demo fast-forwards
    activeRoute: createDefaultActiveRoute(),
    user: structuredClone(INITIAL_DEMO_USER),
    fleet: structuredClone(INITIAL_FLEET),
    facilities: structuredClone(FACILITIES),
    emergencyServices: structuredClone(EMERGENCY_SERVICES),
    bills: structuredClone(INITIAL_BILLS),
    adminControls: structuredClone(INITIAL_ADMIN_CONTROLS),
    sosState: {
      active: false,
      triggeredAt: null,
      message: null,
      contactNotified: false,
      ambulancePriorityActive: false,
    },
    v2vLog: [
      {
        id: 'V2V-1',
        from: 'IBOX-02 (Cargo Hauler)',
        to: 'IBOX-01 (Vegatha Primary)',
        level: 'amber',
        message: 'Heavy load advisory ahead near Ayurveda College Jn (106% load).',
        timestamp: '10:21:10',
      },
      {
        id: 'V2V-2',
        from: 'IBOX-03 (Metro Shuttle)',
        to: 'All Corridor Units',
        level: 'green',
        message: 'Clear lane ahead past Exroute Smart Toll Plaza.',
        timestamp: '10:22:04',
      },
    ],
    notifications: [
      {
        id: 'N-1',
        level: 'green',
        module: 'System',
        text: 'Exroute Vegatha Simulation Engine initialized (Simulated Data).',
        timestamp: '10:20:00',
      },
      {
        id: 'N-2',
        level: 'amber',
        module: 'Loading',
        text: 'Cargo Hauler 02 reported 106% load — overload advisory issued.',
        timestamp: '10:21:12',
      },
    ],
    tollPassed: false,
    lastTickAt: Date.now(),
  };
}

function nowTimeStr() {
  return new Date().toTimeString().slice(0, 8);
}

/**
 * Advances moving vehicles along the locked corridor.
 */
/**
 * Rescales a route to its real driving distance. Every distance (waypoints, signals,
 * toll gate, total) is multiplied by the same factor, so progress fractions — and
 * therefore every vehicle's position — stay put. Applied once per route.
 */
export function applyRoadDistance(route, roadDistanceM) {
  if (!route || route.distanceSource === 'road' || !(roadDistanceM > 0)) return false;
  const oldTotal = route.totalLengthM || CORRIDOR_INFO.totalLengthM;
  const ratio = roadDistanceM / oldTotal;
  const scale = (m) => Math.round(m * ratio);

  route.totalLengthM = Math.round(roadDistanceM);
  route.waypoints = route.waypoints.map((w) => ({ ...w, distanceM: scale(w.distanceM) }));
  route.junctions = route.junctions.map((j) => ({
    ...j,
    distanceM: scale(j.distanceM),
    // Generated signal names carry their KM marker; keep them truthful
    name: j.name.replace(/Corridor KM \d+/, `Corridor KM ${Math.round(scale(j.distanceM) / 1000)}`),
  }));
  if (Number.isFinite(route.tollGateDistanceM)) route.tollGateDistanceM = scale(route.tollGateDistanceM);
  route.distanceSource = 'road';
  return true;
}

// Assigned timings by road class — OpenStreetMap gives signal positions, not timings.
// Bigger roads get longer cycles, as real city signal plans do.
const SIGNAL_TIMINGS = {
  motorway: { greenSec: 45, amberSec: 5, redSec: 40 },
  trunk: { greenSec: 45, amberSec: 5, redSec: 40 },
  primary: { greenSec: 40, amberSec: 5, redSec: 35 },
  secondary: { greenSec: 35, amberSec: 5, redSec: 30 },
  default: { greenSec: 25, amberSec: 5, redSec: 30 },
};

/** Every route — the LOC-1 → LOC-2 demo corridor included — swaps to real signals once. */
export function wantsRealSignals(route) {
  return Boolean(route) && !route.signalSource;
}

/**
 * Replaces a route's estimated signals with real ones from OpenStreetMap
 * (see fetchRoadSignals). Call after applyRoadDistance so distances are on the real road.
 * Keeps the estimated signals when none are mapped, so the simulation still has junctions.
 */
export function applyRealSignals(route, found) {
  if (!wantsRealSignals(route) || route.distanceSource !== 'road' || !found) return false;
  const usable = found.filter((s) => s.fraction > 0.005 && s.fraction < 0.995); // vehicles turn around at the ends
  if (!usable.length) {
    route.signalSource = 'simulated'; // looked, none mapped — don't ask again
    return false;
  }
  const totalM = route.totalLengthM;
  // Stretches the lookup couldn't reach keep their estimated signals
  const gaps = found.gaps || [];
  const kept = (route.junctions || []).filter((j) => gaps.some(([a, b]) => j.progress >= a && j.progress <= b));
  const real = usable.map((s) => {
    const pos = interpolateAlongRoute(s.fraction, route.waypoints, totalM);
    const timing = SIGNAL_TIMINGS[s.roadClass] || SIGNAL_TIMINGS.default;
    const cycleSec = timing.greenSec + timing.amberSec + timing.redSec;
    return {
      osmId: s.osmId,
      name: !s.name
        ? `KM ${(pos.distanceM / 1000).toFixed(1)} Signal`
        : /\b(signal|junction|circle|cross)\b/i.test(s.name) // OSM sometimes names the signal itself
          ? s.name
          : `${s.name} Signal`,
      distanceM: pos.distanceM,
      progress: s.fraction,
      ...timing,
      offsetSec: s.osmId % cycleSec, // stable per signal, so neighbours don't switch together
      traffic: pos.traffic,
      svg: pos.svg,
      latLng: s.latLng,
    };
  });
  route.junctions = [...real, ...kept]
    .sort((a, b) => a.distanceM - b.distanceM)
    .map((j, idx) => ({ ...j, id: `S${idx + 1}` }));
  route.signalSource = kept.length ? 'mixed' : 'osm';
  return true;
}

const ESTIMATED_SIGNAL_GAP_M = 30000; // one estimated signal per town, roughly
const SIGNAL_STOP_GAP_M = 12; // vehicles wait this far before the junction stop line

// Long-highway Auto pace moves in bands by distance to the next signal (metres, fastest first)
const AUTO_BANDS_M = [10000, 2000, 1050, 250];

/** How fast the simulation moves a car (metres per real second) at `speedKmh`, `aheadM` before a signal. */
function simMetersPerSec(speedKmh, aheadM, pace, routeLenM) {
  const base = speedKmh / 3.6;
  if (pace === '1x') return base;
  if (pace === '10x') return base * 10;
  if (pace === '50x') return base * 50;
  // Short urban corridor (real road ~5.6 km): smooth ~2.5x pace so 900m -> 800m -> 200m glides cleanly
  if (routeLenM <= 10000) return base * 2.5;
  // Long highway Auto-Approach: fast km cruise, smooth 100m/50m steps near junctions
  const speedFactor = clamp(speedKmh / 55, 0.4, 1.5);
  if (aheadM > 10000) return 1000 * speedFactor; // ~1 km per sec (58km -> 57km -> 56km...)
  if (aheadM > 2000) return 500 * speedFactor; // 0.5 km/s
  if (aheadM > 1050) return 200; // 1.8km -> 1.6km -> 1.4km -> 1.2km -> 1km
  if (aheadM > 250) return 100; // 900m -> 800m -> 700m -> ... -> 300m
  return 50; // 200m -> 150m -> 100m -> 50m -> Passed
}

/** Real seconds the simulation takes to bring a car from `aheadM` to the stop line. */
function simSecondsToStopLine(aheadM, speedKmh, pace, routeLenM) {
  let d = aheadM;
  let sec = 0;
  while (d > SIGNAL_STOP_GAP_M + 0.01) {
    const boundary = Math.max(SIGNAL_STOP_GAP_M, ...AUTO_BANDS_M.filter((b) => b < d), 0);
    sec += (d - boundary) / simMetersPerSec(speedKmh, d, pace, routeLenM);
    d = boundary;
  }
  return sec;
}

/**
 * Green wave for the demo drive: how much to ease off so the signal ahead is green on
 * arrival. { factor (1 = no change), wave } — factor 1 with wave.onGreen false means the
 * green can't be reached even at a crawl, so the car stops at the red as usual.
 */
function greenWaveEase(junction, aheadM, cruiseKmh, pace, routeLenM, nowMs) {
  const nominalSec = simSecondsToStopLine(aheadM, cruiseKmh, pace, routeLenM);
  const base = { junctionId: junction.id, kmh: Math.round(cruiseKmh), waitSec: 0 };
  // Far off: nothing to plan yet, the light will have cycled by then
  if (nominalSec > greenWavePlanHorizonSec(junction)) return { factor: 1, wave: { ...base, onGreen: true, easing: false } };
  const t = nextGreenArrivalSec(junction, nowMs, nominalSec);
  if (t <= nominalSec + 0.01) return { factor: 1, wave: { ...base, onGreen: true, easing: false } };
  const factor = nominalSec / t;
  // At real speed a crawl below 15 km/h isn't worth it; the sped-up demo paces squeeze
  // time, so their shown speed isn't physical and the car may ease further to make the green
  const realTime = pace === '1x' || (pace !== '10x' && pace !== '50x' && routeLenM <= 10000);
  if (realTime ? cruiseKmh * factor >= GREEN_WAVE_MIN_KMH : factor >= 0.08) {
    return { factor, wave: { ...base, onGreen: true, easing: true, kmh: Math.max(GREEN_WAVE_MIN_KMH, Math.floor(cruiseKmh * factor)) } };
  }
  return { factor: 1, wave: { ...base, onGreen: false, easing: false, waitSec: Math.ceil(t - nominalSec) } };
}

function resumeFromSignal(v) {
  if (!(v.speedKmh > 0)) v.speedKmh = v.cruiseKmh || 30;
  delete v.waitingAtSignal;
  delete v.cruiseKmh;
}

export function advanceSimulationTick(state, deltaSec = 1) {
  const dt = clamp(deltaSec, 0, 5);
  if (dt <= 0) return state;

  const activeRoute = state.activeRoute || createDefaultActiveRoute();
  const routeLenM = activeRoute.totalLengthM || CORRIDOR_INFO.totalLengthM;
  const pace = state.simPace || '1x';

  const nowMs = Date.now();
  const ambulancePriority = Boolean(state.adminControls?.ambulancePriorityMode);
  const greenWaveOn = state.adminControls?.greenWave !== false;

  for (const v of state.fleet) {
    // A car on real GPS is moved by its phone's position fixes, not by the simulation
    if (!v.liveLocation || v.locked || v.gpsMode) continue;

    const curDistM = v.progress * routeLenM;
    let nearestAheadM = Infinity;
    let nearestJunction = null;
    for (const j of activeRoute.junctions || []) {
      const d = v.direction >= 0 ? j.distanceM - curDistM : curDistM - j.distanceM;
      if (d > 0 && d < nearestAheadM) {
        nearestAheadM = d;
        nearestJunction = j;
      }
    }

    // Waiting at a red/amber signal: hold at 0 km/h until it turns green
    if (v.waitingAtSignal) {
      const stillAtStopLine =
        nearestJunction?.id === v.waitingAtSignal && nearestAheadM <= SIGNAL_STOP_GAP_M + 5;
      if (
        !stillAtStopLine ||
        getSignalState(nearestJunction, nowMs, ambulancePriority).color === 'green'
      ) {
        resumeFromSignal(v);
      } else {
        if (v.speedKmh > 0) {
          v.cruiseKmh = v.speedKmh; // driver asked for a new speed; use it once green
          v.speedKmh = 0;
        }
        continue;
      }
    }

    if (v.speedKmh <= 0) {
      delete v.greenWaveCruise;
      continue;
    }

    // While easing off for a green wave, the driver's own speed is kept aside
    const cruiseKmh = v.greenWaveCruise ?? v.speedKmh;
    let ease = 1;
    // A speed the driver picked mid-drive is held up to the next signal, not eased for the
    // green wave: the advisory tells them the speed that makes it green instead
    if (v.manualSpeed) {
      const at = nearestJunction?.id || 'none';
      if (v.manualSpeed === true) v.manualSpeed = at;
      else if (v.manualSpeed !== at) delete v.manualSpeed;
    }
    if (v.isPrimary && greenWaveOn && !v.isEmergency) {
      if (nearestJunction && !ambulancePriority) {
        const { factor, wave } = greenWaveEase(nearestJunction, nearestAheadM, cruiseKmh, pace, routeLenM, nowMs);
        ease = v.manualSpeed ? 1 : factor;
        v.greenWave = wave;
        v.greenBands = {
          junctionId: nearestJunction.id,
          bands: greenSpeedBands(nearestJunction, nowMs, 120, (kmh) =>
            simSecondsToStopLine(nearestAheadM, kmh, pace, routeLenM)
          ),
        };
      } else {
        delete v.greenWave;
        delete v.greenBands;
      }
      if (ease < 1) {
        v.greenWaveCruise = cruiseKmh;
        v.speedKmh = v.greenWave.kmh;
      } else if (v.greenWaveCruise != null) {
        v.speedKmh = v.greenWaveCruise; // signal made: back up to the driver's speed
        delete v.greenWaveCruise;
      }
    }

    let metersMoved = simMetersPerSec(cruiseKmh, nearestAheadM, pace, routeLenM) * ease * dt;

    // Stop at the stop line if the junction ahead is red or amber (ambulances run through)
    if (
      nearestJunction &&
      !v.isEmergency &&
      nearestAheadM > SIGNAL_STOP_GAP_M / 2 &&
      nearestAheadM - metersMoved <= SIGNAL_STOP_GAP_M
    ) {
      const sig = getSignalState(nearestJunction, nowMs, ambulancePriority);
      if (sig.color !== 'green') {
        metersMoved = Math.max(0, nearestAheadM - SIGNAL_STOP_GAP_M);
        v.waitingAtSignal = nearestJunction.id;
        v.cruiseKmh = cruiseKmh; // the driver's speed, not a green-wave ease-off
        delete v.greenWaveCruise;
        v.speedKmh = 0;
        if (!v.isPrimary) v.v2vStatus = `Waiting at ${nearestJunction.name} (${sig.color})`;
      }
    }

    const deltaProgress = metersMoved / routeLenM;
    let nextP = v.progress + deltaProgress * v.direction;

    // Your car stops at its destination, like a real trip; the other demo cars are
    // background traffic and keep driving up and down the road
    const reachedEnd = v.direction >= 0 ? nextP >= 0.995 : nextP <= 0.005;
    if (v.isPrimary && reachedEnd) {
      nextP = v.direction >= 0 ? 1 : 0;
      v.speedKmh = 0;
      v.liveLocation = false;
      delete v.greenWave;
      delete v.greenWaveCruise;
      delete v.waitingAtSignal;
      delete v.cruiseKmh;
    } else if (nextP >= 0.995) {
      nextP = 0.995;
      v.direction = -1;
    } else if (nextP <= 0.005) {
      nextP = 0.005;
      v.direction = 1;
    }
    v.progress = Number(nextP.toFixed(6));
  }

  // Check if primary vehicle crossed toll plaza while autoTollDeduction is ON
  const primary = state.fleet.find((v) => v.isPrimary);
  if (primary && state.adminControls.autoTollDeduction && !state.tollPassed) {
    const pos = interpolateAlongRoute(primary.progress, activeRoute.waypoints, routeLenM);
    const tollTriggerWindow = Math.max(140, Math.round(routeLenM * 0.05));
    if (
      pos.distanceM >= activeRoute.tollGateDistanceM &&
      pos.distanceM <= activeRoute.tollGateDistanceM + tollTriggerWindow
    ) {
      state.tollPassed = true;
      state.bills.unshift({
        id: `BILL-${Math.floor(100 + Math.random() * 899)}`,
        title: 'Auto Smart Toll Deduction',
        category: 'toll',
        amountInr: activeRoute.tollFeeInr || CORRIDOR_INFO.tollFeeInr,
        status: 'paid',
        timestamp: nowTimeStr(),
        details: `${activeRoute.title} — auto-debited via iBox tag`,
      });
      state.notifications.unshift({
        id: `N-${Date.now()}`,
        level: 'green',
        module: 'Payments & Toll',
        text: `Auto toll ₹${activeRoute.tollFeeInr || CORRIDOR_INFO.tollFeeInr} deducted on ${activeRoute.from} → ${activeRoute.to}.`,
        timestamp: nowTimeStr(),
      });
    }
  }

  generateAutoV2VAlerts(state, activeRoute, routeLenM);

  // Keep notification lists bounded
  if (state.notifications.length > 30) state.notifications.length = 30;
  if (state.v2vLog.length > 20) state.v2vLog.length = 20;

  state.lastTickAt = Date.now();
  return state;
}

const V2V_GLOBAL_GAP_MS = 6000; // min gap between any two auto broadcasts
const V2V_VEHICLE_GAP_MS = 15000; // min gap between auto broadcasts from one vehicle
const V2V_OVERLOAD_EVERY_MS = 60000;
const V2V_AMBULANCE_EVERY_MS = 20000;
const V2V_PROXIMITY_EVERY_MS = 30000;
const V2V_HAZARD_EVERY_MS = 35000;
const V2V_JUNCTION_WINDOW_M = 250;
const V2V_PROXIMITY_M = 400;

const V2V_HAZARDS = [
  { level: 'amber', text: (road) => `Hard braking — slow traffic building on ${road}.` },
  { level: 'amber', text: (road) => `Pothole reported in left lane on ${road}. Keep right.` },
  { level: 'green', text: (road) => `Traffic flowing smoothly on ${road}.` },
  { level: 'amber', text: (road) => `Two-wheeler cutting across lanes on ${road}. Stay alert.` },
  { level: 'amber', text: (road) => `Stalled vehicle on shoulder of ${road}. Pass with care.` },
];

/**
 * Simulated fleet units (everything except the primary iBox) broadcast V2V alerts on
 * their own, driven by what is happening to them: signals, toll gate, overload,
 * ambulance priority, closeness to the primary vehicle, plus rotating road hazards.
 * Respects the admin "V2V Mesh Alert Broadcast" switch.
 */
function generateAutoV2VAlerts(state, activeRoute, routeLenM) {
  if (!state.adminControls?.v2vBroadcast || !state.adminControls?.demoTraffic) return;

  const now = Date.now();
  // Lazily created so older persisted offline states keep working
  if (!state.v2vAuto) state.v2vAuto = { lastAt: now, lastHazardAt: now, hazardIdx: 0, units: {} };
  const auto = state.v2vAuto;
  if (now - auto.lastAt < V2V_GLOBAL_GAP_MS) return;

  const primary = state.fleet.find((v) => v.isPrimary);
  const primaryTag = primary ? `${primary.id} (${primary.callsign})` : 'IBOX-01';
  const primaryDistM = primary ? primary.progress * routeLenM : null;
  const ambulancePriority = Boolean(state.adminControls.ambulancePriorityMode);

  const candidates = [];

  for (const v of state.fleet) {
    if (v.isPrimary || !v.liveLocation) continue;
    const unit = (auto.units[v.id] ||= { lastAt: 0, lastJunction: null, tollDir: null, lastOverloadAt: 0, lastAmbAt: 0, lastNearAt: 0 });
    if (now - unit.lastAt < V2V_VEHICLE_GAP_MS) continue;

    const distM = v.progress * routeLenM;
    const road = interpolateAlongRoute(v.progress, activeRoute.waypoints, routeLenM).roadName || 'the corridor';
    const from = `${v.id} (${v.callsign})`;
    const push = (priority, level, to, message, status, mark) =>
      candidates.push({ priority, v, unit, from, to, level, message, status, mark });

    // 1. Ambulance clearing the corridor
    if (v.isEmergency) {
      if (ambulancePriority && v.speedKmh > 0 && now - unit.lastAmbAt >= V2V_AMBULANCE_EVERY_MS) {
        push(1, 'red', 'All Corridor Units', `Ambulance approaching on ${road} at ${v.speedKmh} km/h — clear the left lane!`, 'Priority run — clearing corridor', () => {
          unit.lastAmbAt = now;
        });
      }
      continue; // the ambulance only broadcasts during priority runs
    }

    // 2. Signal junction just ahead
    if (v.speedKmh > 0) {
      let nearest = null;
      let aheadM = Infinity;
      for (const j of activeRoute.junctions || []) {
        const d = v.direction >= 0 ? j.distanceM - distM : distM - j.distanceM;
        if (d > 0 && d < aheadM) {
          aheadM = d;
          nearest = j;
        }
      }
      if (nearest && aheadM <= V2V_JUNCTION_WINDOW_M && unit.lastJunction !== `${nearest.id}:${v.direction}`) {
        const sig = getSignalState(nearest, now, ambulancePriority);
        const aheadTxt = `${Math.round(aheadM)} m`;
        if (sig.color === 'green') {
          push(3, 'green', 'Vehicles Behind', `${nearest.name} green for ${sig.remainingSec} s (${aheadTxt} ahead) — proceeding.`, `Crossing ${nearest.name} on green`, () => {
            unit.lastJunction = `${nearest.id}:${v.direction}`;
          });
        } else {
          push(2, 'amber', 'Vehicles Behind', `Braking for ${sig.color.toUpperCase()} at ${nearest.name} (${aheadTxt} ahead) — green in ${sig.secondsToNextGreen} s.`, `Stopping for ${sig.color} at ${nearest.name}`, () => {
            unit.lastJunction = `${nearest.id}:${v.direction}`;
          });
        }
      }
    }

    // 3. Crossed the toll gate (once per direction of travel)
    const tollM = activeRoute.tollGateDistanceM;
    if (Number.isFinite(tollM) && unit.tollDir !== v.direction) {
      const pastToll = v.direction >= 0 ? distM - tollM : tollM - distM;
      if (pastToll >= 0 && pastToll <= Math.max(140, routeLenM * 0.05)) {
        push(4, 'green', 'All Corridor Units', `Passed ${activeRoute.tollGateName || 'the toll plaza'} — iBox tag lane is clear.`, 'Passed toll gate', () => {
          unit.tollDir = v.direction;
        });
      }
    }

    // 4. Overloaded vehicle advisory
    if (v.loadPct > 100 && now - unit.lastOverloadAt >= V2V_OVERLOAD_EVERY_MS) {
      push(5, 'amber', 'All Corridor Units', `Heavy load (${v.loadPct}%) moving slowly on ${road} — overtake with care.`, 'Overload alert shared via V2V', () => {
        unit.lastOverloadAt = now;
      });
    }

    // 5. Close to the primary vehicle
    if (primaryDistM !== null && now - unit.lastNearAt >= V2V_PROXIMITY_EVERY_MS) {
      const gapM = Math.abs(distM - primaryDistM);
      if (gapM <= V2V_PROXIMITY_M) {
        const sameWay = v.direction === primary.direction;
        const ahead = (distM - primaryDistM) * primary.direction > 0;
        const message = sameWay
          ? `${Math.round(gapM)} m ${ahead ? 'ahead of' : 'behind'} you at ${v.speedKmh} km/h — keep a safe gap.`
          : `Passing you in the opposite lane (${Math.round(gapM)} m).`;
        push(3, sameWay && ahead ? 'amber' : 'green', primaryTag, message, `Near ${primary.id}`, () => {
          unit.lastNearAt = now;
        });
      }
    }
  }

  // 6. Rotating road hazard reports so the mesh never goes quiet
  if (!candidates.length && now - auto.lastHazardAt >= V2V_HAZARD_EVERY_MS) {
    const senders = state.fleet.filter(
      (v) => !v.isPrimary && !v.isEmergency && v.liveLocation && now - (auto.units[v.id]?.lastAt || 0) >= V2V_VEHICLE_GAP_MS
    );
    if (senders.length) {
      const v = senders[auto.hazardIdx % senders.length];
      const hazard = V2V_HAZARDS[auto.hazardIdx % V2V_HAZARDS.length];
      const road = interpolateAlongRoute(v.progress, activeRoute.waypoints, routeLenM).roadName || 'the corridor';
      const unit = (auto.units[v.id] ||= { lastAt: 0, lastJunction: null, tollDir: null, lastOverloadAt: 0, lastAmbAt: 0, lastNearAt: 0 });
      candidates.push({
        priority: 9,
        v,
        unit,
        from: `${v.id} (${v.callsign})`,
        to: 'All Corridor Units',
        level: hazard.level,
        message: hazard.text(road),
        status: hazard.level === 'green' ? 'Cruising normally' : 'Hazard reported via V2V',
        mark: () => {
          auto.lastHazardAt = now;
          auto.hazardIdx += 1;
        },
      });
    }
  }

  if (!candidates.length) return;

  // One broadcast per gap keeps the feed readable
  candidates.sort((a, b) => a.priority - b.priority);
  const pick = candidates[0];
  pick.mark();
  pick.unit.lastAt = now;
  auto.lastAt = now;
  pick.v.v2vStatus = pick.status;

  state.v2vLog.unshift({
    id: `V2V-AUTO-${now}-${pick.v.id}`,
    from: pick.from,
    to: pick.to,
    level: pick.level,
    message: pick.message,
    timestamp: nowTimeStr(),
    auto: true,
  });

  // Surface alerts aimed at the driver (or urgent ones) in the notification feed
  if (pick.to === primaryTag || pick.level === 'red') {
    state.notifications.unshift({
      id: `N-V2V-${now}`,
      level: pick.level,
      module: 'V2V Mesh',
      text: `${pick.from} → ${pick.to}: ${pick.message}`,
      timestamp: nowTimeStr(),
    });
  }
}

export function enrichVehicle(
  vehicle,
  nowMs = Date.now(),
  adminControls = INITIAL_ADMIN_CONTROLS,
  activeRoute = null
) {
  const route = activeRoute || createDefaultActiveRoute();
  const position = interpolateAlongRoute(vehicle.progress, route.waypoints, route.totalLengthM);
  const safety = evaluateSafety(vehicle, route);
  const signalAdvice = getUpcomingSignalAdvice(
    vehicle,
    route.junctions,
    nowMs,
    adminControls,
    route
  );

  return {
    ...vehicle,
    position,
    safety,
    signalAdvice,
    lockedLocationRef: LOCKED_LOCATIONS[vehicle.activeLoc] || LOCKED_LOCATIONS['LOC-1'],
  };
}

export function haversineKm(a, b) {
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b[0] - a[0]);
  const dLon = toRad(b[1] - a[1]);
  const lat1 = toRad(a[0]);
  const lat2 = toRad(b[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function normalizePresetDistances(preset) {
  const total = preset.totalLengthM;
  return {
    ...preset,
    waypoints: preset.waypoints.map((w) => ({
      ...w,
      progress: Number((w.distanceM / total).toFixed(6)),
    })),
    junctions: preset.junctions.map((j) => ({
      ...j,
      progress: Number((j.distanceM / total).toFixed(6)),
    })),
  };
}

function reverseRoutePreset(preset) {
  const total = preset.totalLengthM;
  const waypoints = [...preset.waypoints]
    .reverse()
    .map((w, idx) => {
      const d = total - w.distanceM;
      return {
        ...w,
        id: `${w.id}-R${idx}`,
        distanceM: d,
        progress: Number((d / total).toFixed(6)),
        svg: { x: 1000 - w.svg.x, y: 560 - w.svg.y },
      };
    });
  const junctions = [...preset.junctions]
    .reverse()
    .map((j, idx) => {
      const d = total - j.distanceM;
      return {
        ...j,
        id: `S${idx + 1}`,
        distanceM: d,
        progress: Number((d / total).toFixed(6)),
        svg: { x: 1000 - j.svg.x, y: 560 - j.svg.y },
      };
    });
  return {
    ...preset,
    id: `${preset.id}-rev`,
    from: preset.to,
    to: preset.from,
    title: `${preset.to} → ${preset.from} (Simulated Highway)`,
    tollGateDistanceM: total - preset.tollGateDistanceM,
    waypoints,
    junctions,
  };
}

/**
 * Resolves any From → To query (Coimbatore → Chennai, LOC-1 → LOC-2, or custom cities)
 * into a full simulated corridor with traffic segments and intermediate signals.
 */
function findKnownCity(low) {
  return Object.values(KNOWN_CITIES).find((c) =>
    [c.name, ...(c.aliases || [])].some((n) => low.includes(n.toLowerCase()))
  );
}

/**
 * True when the planner can place this input without a lookup: blank (defaults), the demo
 * LOC-1/LOC-2 corridor, or exactly a known city name. "Ukkadam, Coimbatore" is not —
 * it is geocoded so the route starts at Ukkadam, not Coimbatore's centre.
 */
export function isKnownPlace(input) {
  const low = String(input || '').trim().toLowerCase();
  if (!low || /loc-[12]|exroute|vegatha/.test(low)) return true;
  return Object.values(KNOWN_CITIES).some((c) =>
    [c.name, ...(c.aliases || [])].some((n) => n.toLowerCase() === low)
  );
}

/**
 * `places` optionally carries looked-up coordinates ({ from, to }: { latLng }) for inputs
 * the planner doesn't know — see buildRouteDefinitionAnywhere in geocode.js.
 */
export function buildRouteDefinition(fromInput = 'Coimbatore', toInput = 'Chennai', places = {}) {
  const fromClean = String(fromInput || '').trim() || 'Coimbatore';
  const toClean = String(toInput || '').trim() || 'Chennai';
  const fLow = fromClean.toLowerCase();
  const tLow = toClean.toLowerCase();

  if (fLow.includes('loc-1') || tLow.includes('loc-2') || (fLow.includes('exroute') && tLow.includes('vegatha'))) {
    return createDefaultActiveRoute();
  }

  // A looked-up place is more precise than a preset's city ("Ukkadam, Coimbatore")
  const geocoded = Boolean(places.from?.latLng || places.to?.latLng);
  for (const preset of geocoded ? [] : ROUTE_PRESETS) {
    const pf = preset.from.toLowerCase();
    const pt = preset.to.toLowerCase();
    if (fLow.includes(pf) && tLow.includes(pt)) {
      return normalizePresetDistances(structuredClone(preset));
    }
    if (fLow.includes(pt) && tLow.includes(pf)) {
      return reverseRoutePreset(preset);
    }
  }

  // Fallback: generate deterministic simulated highway between any two entered cities/places
  // Copies, so nudging an end point below never moves a KNOWN_CITIES entry
  const resolve = (found, low, name, fallbackLatLng) => {
    if (found?.latLng) return { name, latLng: [...found.latLng] };
    const city = findKnownCity(low);
    return city ? { name: city.name, latLng: [...city.latLng] } : { name, latLng: fallbackLatLng };
  };
  const startCity = resolve(places.from, fLow, fromClean, [11.0168, 76.9558]);
  const endCity = resolve(places.to, tLow, toClean, [13.0827, 80.2707]);

  // An unknown place must never sit on top of the other end, or the whole route
  // (and every signal on it) collapses to a single point on the map
  if (haversineKm(startCity.latLng, endCity.latLng) < 0.3) {
    startCity.latLng = [endCity.latLng[0] - 0.35, endCity.latLng[1] - 0.4];
  }

  const crowKm = Math.max(Math.round(haversineKm(startCity.latLng, endCity.latLng) * 1.18), 24);
  const totalLengthM = crowKm * 1000;
  const trafficPattern = ['moderate', 'clear', 'heavy', 'clear', 'moderate'];

  const waypoints = [0, 0.22, 0.48, 0.75, 1].map((p, idx) => {
    const lat = Number((startCity.latLng[0] + (endCity.latLng[0] - startCity.latLng[0]) * p).toFixed(5));
    const lng = Number((startCity.latLng[1] + (endCity.latLng[1] - startCity.latLng[1]) * p).toFixed(5));
    const svgX = Math.round(80 + 840 * p);
    const svgY = Math.round(455 - 340 * p + (idx % 2 === 1 ? -16 : 12));
    return {
      id: `GEN-${idx}`,
      progress: p,
      distanceM: Math.round(totalLengthM * p),
      roadName:
        idx === 0
          ? `${startCity.name} City Entry`
          : idx === 4
            ? `${endCity.name} Terminal Hub`
            : `Simulated Highway Segment ${idx}`,
      speedLimitKmh: trafficPattern[idx] === 'heavy' ? 45 : 65,
      traffic: trafficPattern[idx],
      svg: { x: svgX, y: svgY },
      latLng: [lat, lng],
    };
  });

  // Until OpenStreetMap's real traffic lights arrive: a couple in each city at the ends,
  // and one about every 30 km for the towns the highway passes through
  const spots = [
    [1200, `${startCity.name} City`],
    [3500, `${startCity.name} Main Road`],
    ...Array.from({ length: Math.max(0, Math.floor((totalLengthM - 15000) / ESTIMATED_SIGNAL_GAP_M)) }, (_, i) => {
      const m = 15000 + i * ESTIMATED_SIGNAL_GAP_M;
      return [m, `Corridor KM ${Math.round(m / 1000)}`];
    }),
    [totalLengthM - 3500, `${endCity.name} Main Road`],
    [totalLengthM - 1200, `${endCity.name} City`],
  ]
    .filter(([m]) => m >= 800 && m <= totalLengthM - 800) // clear of the turnaround at each end
    .sort((a, b) => a[0] - b[0])
    .filter(([m], i, all) => i === 0 || m - all[i - 1][0] >= 1000);
  const junctions = spots.map(([m, place], idx) => {
    const p = m / totalLengthM;
    const pos = interpolateAlongRoute(p, waypoints, totalLengthM);
    return {
      id: `S${idx + 1}`,
      name: `${place} Signal`,
      distanceM: pos.distanceM,
      progress: p,
      greenSec: 30,
      amberSec: 5,
      redSec: 25,
      offsetSec: (idx * 13) % 60,
      traffic: pos.traffic,
      svg: pos.svg,
      latLng: pos.latLng,
    };
  });

  return {
    id: `custom-${fLow.replace(/\W+/g, '')}-${tLow.replace(/\W+/g, '')}`,
    from: startCity.name,
    to: endCity.name,
    title: `${startCity.name} → ${endCity.name} (Simulated API Route)`,
    totalLengthM,
    tollGateDistanceM: Math.round(totalLengthM * 0.5),
    tollFeeInr: Math.max(45, Math.round(crowKm * 0.8)),
    waypoints,
    junctions,
  };
}

function formatDurationSec(sec) {
  const s = Math.max(0, Math.round(sec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${s % 60}s`;
  return `${s}s`;
}

function formatDistLabel(meters) {
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`;
  return `${Math.round(meters)} m`;
}

/**
 * Computes the complete Pre-Travel Signal Schedule & Road Traffic summary
 * before the user starts driving.
 */
// Ways of travelling the route planner offers. A two-wheeler cruises a little slower
// but filters past queues, so slow traffic costs it less time than a car.
export const TRAVEL_MODES = {
  car: { id: 'car', label: 'Car', maxCruiseKmh: 80, trafficFactor: { clear: 1, moderate: 0.8, heavy: 0.58 } },
  bike: { id: 'bike', label: 'Bike', maxCruiseKmh: 45, trafficFactor: { clear: 1, moderate: 0.9, heavy: 0.75 } },
};

export function travelModeOf(id) {
  return TRAVEL_MODES[id] || TRAVEL_MODES.car;
}

/** Cruise speed for a mode: the chosen speed, capped for that mode. */
export function modeCruiseKmh(modeId, cruiseKmh = 50) {
  return Math.min(clamp(Number(cruiseKmh) || 50, 20, 80), travelModeOf(modeId).maxCruiseKmh);
}

/** Average speed a mode keeps through a stretch of road with this traffic. */
export function modeSpeedKmh(modeId, cruiseKmh, traffic = 'clear') {
  const factor = travelModeOf(modeId).trafficFactor[traffic] ?? 1;
  return Math.max(18, Math.round(modeCruiseKmh(modeId, cruiseKmh) * factor));
}

/** Seconds to drive `totalLengthM` of this route in a mode, stretch by stretch. */
export function modeTripSec(routeDef, modeId, cruiseKmh) {
  const waypoints = routeDef?.waypoints || [];
  const totalLengthM = routeDef?.totalLengthM || 1000;
  if (waypoints.length < 2) return totalLengthM / (modeSpeedKmh(modeId, cruiseKmh) / 3.6);
  let sec = 0;
  for (let i = 0; i < waypoints.length - 1; i++) {
    const segDistM = Math.max(waypoints[i + 1].distanceM - waypoints[i].distanceM, 100);
    sec += segDistM / (modeSpeedKmh(modeId, cruiseKmh, waypoints[i].traffic || 'clear') / 3.6);
  }
  return sec;
}

/**
 * Puts a planned route in car or bike mode, and the driver's vehicle with it: picking
 * Bike rides a two-wheeler (helmet checks, bike speed limit); Car leaves a registered
 * truck or bus as it is. Without a choice the mode follows the vehicle.
 */
export function applyTravelMode(routeDef, vehicle, modeId) {
  const mode = TRAVEL_MODES[modeId] ? modeId : vehicle?.vehicleType === 'bike' ? 'bike' : 'car';
  routeDef.travelMode = mode;
  routeDef.cruiseSpeedKmh = modeCruiseKmh(mode, routeDef.cruiseSpeedKmh);
  if (vehicle) {
    if (mode === 'bike') vehicle.vehicleType = 'bike';
    else if (vehicle.vehicleType === 'bike') vehicle.vehicleType = 'car';
  }
}

export function computePreTravelPlan(
  routeDef,
  cruiseSpeedKmh = 50,
  nowMs = Date.now(),
  ambulancePriority = false,
  { greenWave = true } = {}
) {
  const mode = routeDef.travelMode;
  const plannedKmh = modeCruiseKmh(mode, cruiseSpeedKmh);
  const waypoints = routeDef.waypoints || [];
  const totalLengthM = routeDef.totalLengthM || 1000;

  const segments = [];
  let totalTravelSec = 0;
  const trafficSummary = { clear: 0, moderate: 0, heavy: 0 };

  for (let i = 0; i < waypoints.length - 1; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    const segDistM = Math.max(b.distanceM - a.distanceM, 100);
    const traffic = a.traffic || 'clear';
    trafficSummary[traffic] = (trafficSummary[traffic] || 0) + 1;

    const effectiveSpeedKmh = modeSpeedKmh(mode, plannedKmh, traffic);
    const segSec = segDistM / (effectiveSpeedKmh / 3.6);
    totalTravelSec += segSec;

    segments.push({
      id: `SEG-${i + 1}`,
      startM: a.distanceM,
      endM: b.distanceM,
      fromRoad: a.roadName,
      toRoad: b.roadName,
      distanceLabel: formatDistLabel(segDistM),
      traffic,
      effectiveSpeedKmh,
      speedLimitKmh: Math.min(a.speedLimitKmh, b.speedLimitKmh),
    });
  }

  function cumulativeEtaSec(targetDistM) {
    let sec = 0;
    for (const seg of segments) {
      if (targetDistM <= seg.startM) break;
      const overlapM = Math.min(targetDistM, seg.endM) - seg.startM;
      if (overlapM > 0) {
        sec += overlapM / (seg.effectiveSpeedKmh / 3.6);
      }
    }
    return Math.round(sec);
  }

  // Green wave: signal by signal, the speed that reaches each one on green (no faster than
  // the cruise there); a stop only where even a crawl can't make it. Starting a few seconds
  // later can line up more greens, so the best start within one signal cycle is suggested.
  const junctions = [...(routeDef.junctions || [])].sort((a, b) => a.distanceM - b.distanceM);
  function rideGreenWave(startDelaySec) {
    let tPrev = startDelaySec;
    let dPrev = 0;
    let etaPrev = 0;
    let greens = 0;
    const legs = junctions.map((j) => {
      const etaAtCruise = cumulativeEtaSec(j.distanceM);
      const tMin = tPrev + (etaAtCruise - etaPrev);
      const t = nextGreenArrivalSec(j, nowMs, tMin, ambulancePriority);
      const segKmh = ((j.distanceM - dPrev) / Math.max(t - tPrev, 0.1)) * 3.6;
      const onGreen = t <= tMin + 0.01 || segKmh >= GREEN_WAVE_MIN_KMH;
      const leg = {
        onGreen,
        arriveSec: t,
        waitSec: onGreen ? 0 : Math.ceil(t - tMin),
        // Eased only where the cruise would meet red; never faster than the cruise
        speedKmh: t <= tMin + 0.01 || !onGreen ? null : Math.floor(segKmh),
      };
      if (onGreen) greens += 1;
      tPrev = t; // a stop at red sets off again once it turns green
      dPrev = j.distanceM;
      etaPrev = etaAtCruise;
      return leg;
    });
    return { legs, greens, startDelaySec };
  }

  let wave = rideGreenWave(0);
  if (greenWave && !ambulancePriority && wave.greens < junctions.length) {
    const longestCycle = Math.max(...junctions.map((j) => (j.greenSec ?? 30) + (j.amberSec ?? 5) + (j.redSec ?? 25)));
    for (let delay = 5; delay < longestCycle; delay += 5) {
      const later = rideGreenWave(delay);
      if (later.greens > wave.greens) wave = later;
      if (wave.greens === junctions.length) break;
    }
  }

  let greenWaveCount = 0;
  const preTravelSignals = junctions.map((j, idx) => {
    const live = getSignalState(j, nowMs, ambulancePriority);
    const traffic = j.traffic || 'clear';
    const effectiveKmh = modeSpeedKmh(mode, plannedKmh, traffic);
    const etaFromStartSec = cumulativeEtaSec(j.distanceM);
    const arrivalSig = getSignalState(j, nowMs + etaFromStartSec * 1000, ambulancePriority);

    let recommendedSpeedKmh = Math.round(effectiveKmh);
    let arrivalColor = arrivalSig.color;
    let preTravelAdvice = `Cruise ~${recommendedSpeedKmh} km/h — expected ${arrivalColor.toUpperCase()} on arrival`;
    let waitSec = 0;
    if (greenWave) {
      const leg = wave.legs[idx];
      // Never a fake green: a signal the wave can't reach on green is a short wait
      arrivalColor = leg.onGreen ? 'green' : 'wait';
      waitSec = leg.waitSec;
      if (leg.speedKmh) recommendedSpeedKmh = leg.speedKmh;
      preTravelAdvice = leg.onGreen
        ? `${leg.speedKmh ? 'Ease to' : 'Cruise'} ~${recommendedSpeedKmh} km/h — green on arrival`
        : `Short wait (~${waitSec} s) — no speed reaches this one on green`;
    } else if (arrivalColor !== 'green' && !ambulancePriority) {
      recommendedSpeedKmh = clamp(recommendedSpeedKmh - 8, 22, 65);
      preTravelAdvice = `Expected ${arrivalColor.toUpperCase()} on arrival — target ~${recommendedSpeedKmh} km/h to catch next green`;
    }
    if (arrivalColor === 'green') greenWaveCount += 1;

    return {
      junctionId: j.id,
      name: j.name,
      distanceM: j.distanceM,
      distanceLabel: formatDistLabel(j.distanceM),
      traffic,
      greenSec: j.greenSec,
      amberSec: j.amberSec,
      redSec: j.redSec,
      currentColor: live.color,
      currentRemainingSec: live.remainingSec,
      etaFromStartSec,
      etaLabel: formatDurationSec(etaFromStartSec),
      arrivalColor,
      arrivalRemainingSec: arrivalSig.remainingSec,
      waitSec,
      recommendedSpeedKmh,
      preTravelAdvice,
    };
  });

  return {
    route: routeDef,
    travelMode: travelModeOf(mode).id,
    plannedCruiseKmh: plannedKmh,
    totalDistanceLabel: formatDistLabel(totalLengthM),
    estimatedDurationLabel: formatDurationSec(totalTravelSec),
    trafficSummary,
    segments,
    preTravelSignals,
    greenWaveCount,
    totalSignals: preTravelSignals.length,
    greenWave: Boolean(greenWave),
    // Set off this many seconds from now for the most greens (0: right away is best)
    greenWaveStartDelaySec: greenWave ? wave.startDelaySec : 0,
  };
}
