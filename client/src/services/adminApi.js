// The admin console (/admin) talks to the server only: it watches every driver's car,
// so there is no offline copy to fall back on. The sign-in lasts for this browser tab.
const TOKEN_KEY = 'vegatha_admin_token_v1';

function loadToken() {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

let token = loadToken();

function saveToken(next) {
  token = next;
  try {
    if (next) sessionStorage.setItem(TOKEN_KEY, next);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // storage blocked: signed in until the page reloads
  }
}

export class AdminAuthError extends Error {}

async function call(path, { method = 'GET', body } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(path, {
      method,
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', 'X-Vegatha-Admin': token },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      saveToken('');
      throw new AdminAuthError(data.message || 'Admin sign-in needed.');
    }
    if (!res.ok) throw new Error(data.message || `Request failed (${res.status})`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export const adminApi = {
  isSignedIn: () => Boolean(token),

  async login(password) {
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.token) throw new Error(data.message || 'Could not sign in.');
    saveToken(data.token);
  },

  async logout() {
    try {
      await call('/api/admin/logout', { method: 'POST' });
    } catch {
      // signed out here either way
    }
    saveToken('');
  },

  fleet: () => call('/api/admin/fleet'),
  setControl: (key, value) => call('/api/admin/controls', { method: 'PATCH', body: { key, value } }),
  setTelemetry: (carId, patch) =>
    call(`/api/admin/cars/${encodeURIComponent(carId)}/telemetry`, { method: 'PATCH', body: patch }),
  resolveSos: (carId) => call(`/api/admin/cars/${encodeURIComponent(carId)}/sos/resolve`, { method: 'POST' }),
  chat: () => call('/api/admin/chat'),
  chatImageUrl: (id) => `/api/chat/${encodeURIComponent(id)}/image?admin=${encodeURIComponent(token)}`,
  deleteChat: (id) => call(`/api/admin/chat/${encodeURIComponent(id)}/delete`, { method: 'POST' }),
  restoreChat: (id) => call(`/api/admin/chat/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
  blockChat: (licenceKey, blocked) => call('/api/admin/chat/block', { method: 'POST', body: { licenceKey, blocked } }),
  resetCar: (carId) => call(`/api/admin/cars/${encodeURIComponent(carId)}/reset`, { method: 'POST' }),
};
