// API client and shared app state.
// With apiUrl set in config.js, calls go to the Google Apps Script web app.
// Without it, the CRM runs in demo mode: the same core logic, stored in this browser.

const config = window.CRM_CONFIG || {};
export const DEMO = !config.apiUrl;
const TOKEN_KEY = 'ispcrm.token';

export const state = {
  token: localStorage.getItem(TOKEN_KEY) || '',
  me: null, permissions: [], settings: {}, enums: {}, lookups: { plans: [], areas: [], users: [] },
  onboardingStages: [], permissionCatalog: [],
  can(p) { return this.permissions.includes('*') || this.permissions.includes(p); },
};

export class ApiError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

let demoReady = null;
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('Could not load ' + src));
    document.head.append(s);
  });
}
async function demo() {
  if (!demoReady) demoReady = loadScript('js/crm-core.js').then(() => loadScript('js/demo-platform.js')).then(() => window.CRMDemo.start());
  return demoReady;
}

const listeners = { auth: [], passwordChange: [] };
export function on(event, fn) { listeners[event].push(fn); }

export function setToken(t) {
  state.token = t || '';
  if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY);
}

export async function api(action, data = {}) {
  let res;
  const body = { action, token: state.token, data };
  if (DEMO) {
    const crm = await demo();
    await new Promise((r) => setTimeout(r, 60)); // feel like a network call
    res = crm.handle(JSON.parse(JSON.stringify(body)));
  } else {
    let resp;
    try {
      resp = await fetch(config.apiUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), redirect: 'follow' });
    } catch {
      throw new ApiError('Cannot reach the CRM server. Check your internet connection and try again.', 'NETWORK');
    }
    try { res = await resp.json(); } catch {
      throw new ApiError('The CRM server sent an unexpected reply. Check that the Apps Script web app is deployed with access set to "Anyone".', 'SERVER');
    }
  }
  if (!res.ok) {
    if (res.code === 'AUTH' && action !== 'auth.login') { setToken(''); listeners.auth.forEach((f) => f(res.error)); }
    if (res.code === 'PASSWORD_CHANGE') listeners.passwordChange.forEach((f) => f());
    throw new ApiError(res.error, res.code);
  }
  return res.data;
}

export async function resetDemo() {
  const crm = await demo();
  window.CRMDemo.reset();
  return crm;
}
