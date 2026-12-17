// API client and shared app state.
// With apiUrl set in config.js, calls go to the Google Apps Script web app.
// Without it, the CRM runs in demo mode: the same core logic, stored in this browser.

const config = window.CRM_CONFIG || {};
export const DEMO = !config.apiUrl;

/* Which company this browser tab works for: ?c=<code> in the link, else the last one used here.
 * No code means the main company. Each company keeps its own sign-in in this browser. */
const COMPANY_KEY = 'ispcrm.company';
export const COMPANY = (() => {
  const fromUrl = new URLSearchParams(location.search).get('c');
  if (fromUrl != null) {
    const code = fromUrl.trim().toLowerCase();
    try { if (code) localStorage.setItem(COMPANY_KEY, code); else localStorage.removeItem(COMPANY_KEY); } catch { /* storage unavailable */ }
    return code;
  }
  try { return localStorage.getItem(COMPANY_KEY) || ''; } catch { return ''; }
})();
const TOKEN_KEY = COMPANY ? 'ispcrm.token:' + COMPANY : 'ispcrm.token';
export function companyTokenKey(code) { return code ? 'ispcrm.token:' + code : 'ispcrm.token'; }
/** Opens the sign-in page of another company (or the main one, with an empty code). */
export function switchCompany(code) {
  code = String(code || '').trim().toLowerCase();
  location.href = location.pathname + '?c=' + encodeURIComponent(code);
}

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
  if (!demoReady) {
    demoReady = loadScript('js/crm-core.js').then(() => loadScript('js/crm-tenancy.js'))
      .then(() => loadScript('js/demo-platform.js')).then(() => window.CRMDemo.start());
  }
  return demoReady;
}

const listeners = { auth: [], passwordChange: [] };
export function on(event, fn) { listeners[event].push(fn); }

export function setToken(t) {
  if ((t || '') !== state.token) clearCache();
  state.token = t || '';
  if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY);
}

/* ---------- read cache (stale-while-revalidate) ----------
   Read actions answer at once from this browser's copy, then check the server
   in the background. If the server's answer differs, the screen redraws.
   Any write clears the copy, so what you just saved always shows. */
const READS = new Set(['app.bootstrap', 'app.lookups', 'records.list', 'records.get', 'subscribers.get360', 'onboarding.board',
  'tickets.get', 'dashboard.stats', 'reports.run', 'users.list', 'roles.list', 'audit.list', 'billing.document', 'search']);
const CACHE_KEY = 'ispcrm.cache' + (COMPANY ? ':' + COMPANY : '');
const FRESH_MS = 3000;            // younger than this: no background check
const MAX_AGE_MS = 12 * 3600e3;   // older than this: not used at all
const MAX_STORE = 2.5e6;          // characters kept in localStorage
let cache = loadCache();
const inflight = new Map();
let refresher = null;             // set by the router: redraws the current screen
let recording = null;             // keys read while the current screen draws
let saveTimer = null;

function loadCache() {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (c && c.token === localStorage.getItem(TOKEN_KEY)) return c.entries || {};
  } catch { /* ignore a damaged copy */ }
  return {};
}
function saveCache() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const keys = Object.keys(cache).sort((a, b) => cache[b].t - cache[a].t);
      const entries = {}; let size = 0;
      for (const k of keys) { size += cache[k].v.length + k.length; if (size > MAX_STORE) break; entries[k] = cache[k]; }
      localStorage.setItem(CACHE_KEY, JSON.stringify({ token: state.token, entries }));
    } catch { try { localStorage.removeItem(CACHE_KEY); } catch { /* storage unavailable */ } }
  }, 300);
}
export function clearCache() {
  cache = {}; inflight.clear();
  clearTimeout(saveTimer);
  try { localStorage.removeItem(CACHE_KEY); } catch { /* storage unavailable */ }
}
export function setRefresher(fn) { refresher = fn; }
export function recordReads(on) { recording = on ? new Set() : null; return recording; }
export function isCached(action, data = {}) { return !!cache[action + '|' + JSON.stringify(data)]; }

export async function api(action, data = {}, opts = {}) {
  if (!READS.has(action)) {
    const out = await call(action, data);
    clearCache();
    return out;
  }
  const key = action + '|' + JSON.stringify(data);
  if (recording) recording.add(key);
  const hit = cache[key];
  if (hit && Date.now() - hit.t < MAX_AGE_MS) {
    if (Date.now() - hit.t > FRESH_MS) revalidate(key, action, data, hit.v, opts.onFresh);
    return JSON.parse(hit.v);
  }
  return JSON.parse(await fetchInto(key, action, data));
}
function fetchInto(key, action, data) {
  if (inflight.has(key)) return inflight.get(key);
  const p = call(action, data).then((out) => {
    const v = JSON.stringify(out === undefined ? null : out);
    if (inflight.get(key) === p) { cache[key] = { t: Date.now(), v }; saveCache(); }
    return v;
  }).finally(() => { if (inflight.get(key) === p) inflight.delete(key); });
  inflight.set(key, p);
  return p;
}
function revalidate(key, action, data, old, onFresh) {
  if (inflight.has(key)) return;
  fetchInto(key, action, data).then((v) => {
    if (v === old) return;
    if (onFresh) onFresh(JSON.parse(v));
    else if (refresher) refresher(key);
  }, () => { /* keep showing the copy; the next visit tries again */ });
}
/** Fetch reads ahead of time, without redrawing anything. */
export function prefetch(action, data = {}) {
  const key = action + '|' + JSON.stringify(data);
  const hit = cache[key];
  if (hit && Date.now() - hit.t < FRESH_MS * 10) return Promise.resolve();
  return fetchInto(key, action, data).catch(() => {});
}

async function call(action, data) {
  const res = await send({ action, token: state.token, company: COMPANY, data });
  if (!res.ok) {
    if (res.code === 'AUTH' && action !== 'auth.login') { setToken(''); listeners.auth.forEach((f) => f(res.error)); }
    if (res.code === 'PASSWORD_CHANGE') listeners.passwordChange.forEach((f) => f());
    throw new ApiError(res.error, res.code);
  }
  return res.data;
}

/* ---------- owner console ---------- */
const OWNER_KEY = 'ispcrm.ownerToken';
export const owner = {
  get token() { try { return localStorage.getItem(OWNER_KEY) || ''; } catch { return ''; } },
  set token(t) { try { if (t) localStorage.setItem(OWNER_KEY, t); else localStorage.removeItem(OWNER_KEY); } catch { /* storage unavailable */ } },
};
/** Calls an owner.* action. Throws ApiError; code AUTH means sign in again. */
export async function ownerApi(action, data = {}) {
  const res = await send({ action, token: owner.token, data });
  if (!res.ok) throw new ApiError(res.error, res.code);
  return res.data;
}

async function send(body) {
  let res;
  if (DEMO) {
    await demo();
    res = window.CRMDemo.handle(JSON.parse(JSON.stringify(body)));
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
  return res;
}

export async function resetDemo() {
  const crm = await demo();
  window.CRMDemo.reset();
  return crm;
}
