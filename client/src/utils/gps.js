// Real GPS from the phone (browser Geolocation API). Browsers only allow it on secure
// pages: https, or localhost on the computer itself.
import { useEffect, useState } from 'react';

export const MY_LOCATION = 'My location';

export const canUseGps = typeof navigator !== 'undefined' && 'geolocation' in navigator;

const GPS_MODE_KEY = 'vegatha_gps_mode_v1';

/** Whether the driver switched the map to the phone's real GPS (remembered per browser). */
export function loadGpsMode() {
  try {
    return localStorage.getItem(GPS_MODE_KEY) === 'on';
  } catch {
    return false;
  }
}

export function saveGpsMode(on) {
  try {
    localStorage.setItem(GPS_MODE_KEY, on ? 'on' : 'off');
  } catch {
    // private mode: GPS still works for this visit
  }
}

function metersBetween(a, b) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

function gpsProblem(err) {
  if (!window.isSecureContext) return 'Real GPS needs the app opened over https (or on localhost).';
  if (err?.code === 1) return 'Location permission is blocked — allow it for this site in the browser settings.';
  return 'Waiting for a GPS signal…';
}

/**
 * Follows the phone's position while `enabled`.
 * fix: { latLng, accuracyM, speedKmh, at } — speed from the GPS chip, or worked out from
 * the last two fixes when the phone doesn't report one; error: text for the driver, or null.
 */
export function useRealGps(enabled) {
  const [fix, setFix] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    setFix(null);
    setError(null);
    if (!enabled) return undefined;
    if (!canUseGps || !window.isSecureContext) {
      setError(canUseGps ? gpsProblem() : 'This browser has no location access.');
      return undefined;
    }
    let last = null;
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const latLng = [pos.coords.latitude, pos.coords.longitude];
        let kmh = pos.coords.speed != null && pos.coords.speed >= 0 ? pos.coords.speed * 3.6 : null;
        if (kmh === null && last) {
          const dt = (pos.timestamp - last.at) / 1000;
          if (dt > 0.5) kmh = (metersBetween(last.latLng, latLng) / dt) * 3.6;
        }
        // Smooth out GPS jitter; walking-pace noise while parked reads as standing still
        const smooth = kmh === null ? last?.speedKmh ?? 0 : (last?.speedKmh ?? kmh) * 0.4 + kmh * 0.6;
        last = {
          latLng,
          accuracyM: Math.round(pos.coords.accuracy || 0),
          speedKmh: smooth < 3 ? 0 : Math.round(smooth),
          at: pos.timestamp,
        };
        setFix(last);
        setError(null);
      },
      (err) => setError(gpsProblem(err)),
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 }
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, [enabled]);

  return { fix, error };
}

/** One position, for "My location" as a route start. Resolves to [lat, lng]; rejects with a message. */
export function getPositionOnce(timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    if (!canUseGps || !window.isSecureContext) {
      reject(new Error(canUseGps ? gpsProblem() : 'This browser has no location access.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve([pos.coords.latitude, pos.coords.longitude]),
      (err) => reject(new Error(gpsProblem(err))),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: timeoutMs }
    );
  });
}
