// Driver accounts for the licensed-driver gate. Shared by the server and the offline
// browser simulation. Each licence number maps to one account; login needs the
// licence number plus the account password. Passwords are stored as salted SHA-256
// hashes (pure JS so it also works on plain-http LAN demos where WebCrypto is absent).

import { INITIAL_DEMO_USER, VEHICLE_TYPES } from './lockedData.js';
import { validateLicenceNo } from './simulation.js';

export const DEMO_PASSWORD = 'demo1234';

// --- SHA-256 (FIPS 180-4), UTF-8 string in, hex out ---
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const bitLen = bytes.length * 8;
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 2 ** 32));
  view.setUint32(padded.length - 4, bitLen >>> 0);

  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const W = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));

  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const t1 = (h + S1 + ((e & f) ^ (~e & g)) + K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    H[0] += a;
    H[1] += b;
    H[2] += c;
    H[3] += d;
    H[4] += e;
    H[5] += f;
    H[6] += g;
    H[7] += h;
  }
  return [...H].map((x) => x.toString(16).padStart(8, '0')).join('');
}

function randomSalt() {
  const buf = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(buf);
  else for (let i = 0; i < buf.length; i++) buf[i] = Math.floor(Math.random() * 256);
  return [...buf].map((x) => x.toString(16).padStart(2, '0')).join('');
}

function hashPassword(password, salt) {
  return sha256Hex(`${salt}:${password}`);
}

/** Licence numbers compare on letters and digits only, so "KL01-2021-…" equals "KL0120210…". */
export function licenceKey(licenceNo) {
  return String(licenceNo || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function cleanPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  const local = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
  return /^[6-9]\d{9}$/.test(local) ? `+91 ${local.slice(0, 5)} ${local.slice(5)}` : null;
}

// The browser shrinks photos to a small JPEG before upload; this caps what is stored
const MAX_PHOTO_CHARS = 150000;

/** A profile photo as an image data URL, '' for none, or null when it isn't a usable image. */
export function cleanPhoto(photo) {
  const value = String(photo || '');
  if (!value) return '';
  if (value.length > MAX_PHOTO_CHARS) return null;
  return /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(value) ? value : null;
}

/** Profile fields that are safe to send to the browser (never the password hash). */
export function publicProfile(account) {
  const { passwordHash, salt, ...profile } = account;
  return profile;
}

/** Seed registry: the presentation demo driver, password DEMO_PASSWORD. */
export function createDriverRegistry() {
  const salt = 'vegatha-demo-salt';
  const { authenticated, verified, verificationMethods, ...demo } = INITIAL_DEMO_USER;
  return [
    {
      ...demo,
      salt,
      passwordHash: hashPassword(DEMO_PASSWORD, salt),
      createdAt: '2026-12-01T09:00:00.000Z',
    },
  ];
}

/**
 * Validates a sign-up and adds the account. Returns { ok, account } or
 * { ok: false, status, message } (400 bad input, 409 licence already registered).
 */
export function registerDriver(registry, payload = {}) {
  const fail = (message, status = 400) => ({ ok: false, status, message });

  const name = String(payload.name || '').trim().replace(/\s+/g, ' ');
  if (!/^[A-Za-z][A-Za-z .'-]{1,58}[A-Za-z.]$/.test(name) || !/[A-Za-z]{2}/.test(name)) {
    return fail('Enter the driver’s full name as on the licence (letters only, at least 3 characters).');
  }

  const licence = validateLicenceNo(payload.licenceNo);
  if (!licence.valid) return fail(licence.reason);
  if (registry.some((a) => licenceKey(a.licenceNo) === licenceKey(licence.normalized))) {
    return fail('This Driving Licence is already registered. Please log in instead.', 409);
  }

  const phone = cleanPhone(payload.phone);
  if (!phone) return fail('Enter a valid 10-digit Indian mobile number.');

  const email = String(payload.email || '').trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return fail('Enter a valid email address.');

  const vehicleType = VEHICLE_TYPES[payload.vehicleType] ? payload.vehicleType : null;
  if (!vehicleType) return fail('Choose a vehicle type.');

  const vehiclePlate = String(payload.vehiclePlate || '').trim().toUpperCase();
  if (!/^[A-Z]{2}[ -]?\d{1,2}[ -]?[A-Z]{0,3}[ -]?\d{1,4}$/.test(vehiclePlate)) {
    return fail('Enter a valid vehicle number plate (e.g. KA-01-VG-1001).');
  }

  const password = String(payload.password || '');
  if (password.length < 6) return fail('Password must be at least 6 characters.');
  if (payload.confirmPassword !== undefined && payload.confirmPassword !== password) {
    return fail('Passwords do not match.');
  }

  // SOS calls this person, so every driver must have one
  const emergencyContactName = String(payload.emergencyContactName || '').trim().replace(/\s+/g, ' ');
  if (!/[A-Za-z]{2}/.test(emergencyContactName)) return fail('Enter the emergency contact’s name.');
  const emergencyContactPhone = cleanPhone(payload.emergencyContactPhone);
  if (!emergencyContactPhone) return fail('Enter a valid 10-digit mobile number for the emergency contact.');
  if (emergencyContactPhone === phone) return fail('The emergency contact needs a different mobile number from yours.');

  const photo = cleanPhoto(payload.photo);
  if (photo === null) return fail('Profile photo must be a JPEG, PNG or WebP image under 100 KB.');

  const salt = randomSalt();
  const account = {
    id: `USR-${Date.now().toString(36).toUpperCase()}`,
    name,
    email,
    phone,
    vehicleType,
    vehiclePlate,
    licenceNo: licence.normalized,
    emergencyContactName,
    emergencyContactPhone,
    photo,
    salt,
    passwordHash: hashPassword(password, salt),
    createdAt: new Date().toISOString(),
  };
  registry.push(account);
  return { ok: true, account };
}

/** Sets or clears ('') a driver's profile photo. Returns { ok, account } or { ok: false, status, message }. */
export function updateDriverPhoto(registry, licenceNo, photo) {
  const account = registry.find((a) => licenceKey(a.licenceNo) === licenceKey(licenceNo));
  if (!account) return { ok: false, status: 404, message: 'Driver account not found.' };
  const clean = cleanPhoto(photo);
  if (clean === null) {
    return { ok: false, status: 400, message: 'Profile photo must be a JPEG, PNG or WebP image under 100 KB.' };
  }
  account.photo = clean;
  return { ok: true, account };
}

/** Licence + password check. Returns { ok, account } or { ok: false, status, message }. */
export function authenticateDriver(registry, licenceNo, password) {
  const licence = validateLicenceNo(licenceNo);
  if (!licence.valid) return { ok: false, status: 400, message: licence.reason };

  const account = registry.find((a) => licenceKey(a.licenceNo) === licenceKey(licence.normalized));
  if (!account) {
    return {
      ok: false,
      status: 401,
      message: 'No driver is registered with this Driving Licence. Please sign up first.',
    };
  }
  if (!password || hashPassword(String(password), account.salt) !== account.passwordHash) {
    return { ok: false, status: 401, message: 'Incorrect password for this Driving Licence.' };
  }
  return { ok: true, account };
}
