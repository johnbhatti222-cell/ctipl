// App shell: sign-in, branding, navigation, routing and global search.
import { state, api, DEMO, COMPANY, setToken, on, resetDemo, setRefresher, recordReads, switchCompany } from './api.js';
import { h, clear, toast, errorToast, busy, button, form, closeDrawer, loading, emptyState } from './ui.js';
import { dashboardView } from './views/dashboard.js';
import { subscribersView, subscriberDetailView } from './views/subscribers.js';
import { onboardingView } from './views/onboarding.js';
import { leadsView } from './views/leads.js';
import { ticketsView, ticketDetailView } from './views/tickets.js';
import { workordersView } from './views/workorders.js';
import { invoicesView, paymentsView, printView } from './views/billing.js';
import { plansView, networkView, inventoryView } from './views/catalog.js';
import { reportsView } from './views/reports.js';
import { usersView, rolesView, settingsView, auditView } from './views/admin.js';

const root = document.getElementById('app');

/* ---------- branding ---------- */
function shade(hex, amount) {
  // amount < 0 darkens, > 0 lightens; works on #RRGGBB
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(amount < 0 ? c * (1 + amount) : c + (255 - c) * amount));
  return '#' + ch.map((c) => c.toString(16).padStart(2, '0')).join('');
}
export function applyBranding(b) {
  const primary = /^#[0-9a-f]{6}$/i.test(b.primaryColor || '') ? b.primaryColor : '#0B6E69';
  const accent = /^#[0-9a-f]{6}$/i.test(b.accentColor || '') ? b.accentColor : '#E8A317';
  const r = document.documentElement.style;
  r.setProperty('--brand', primary);
  r.setProperty('--brand-ink', shade(primary, -0.35));
  r.setProperty('--brand-deep', shade(primary, -0.62));
  r.setProperty('--brand-wash', shade(primary, 0.9));
  r.setProperty('--accent', accent);
  document.title = (b.companyName || 'ISP CRM') + ' CRM';
  let icon = document.querySelector('link[rel=icon]');
  if (!icon) icon = document.head.appendChild(h('link', { rel: 'icon' }));
  icon.href = b.logoUrl || 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${primary}"/><circle cx="16" cy="16" r="5" fill="${accent}"/></svg>`);
}
export function brandMark(b, size = 'md') {
  return h('div', { class: `brand brand-${size}` },
    b.logoUrl ? h('img', { src: b.logoUrl, alt: '', class: 'brand-logo' }) : h('span', { class: 'brand-dot', 'aria-hidden': 'true' }),
    h('span', { class: 'brand-text' }, h('strong', null, b.companyName || 'ISP CRM'), b.tagline ? h('span', null, b.tagline) : null));
}

/* ---------- sign in ---------- */
function companyPicker(message) {
  // Shown when the link has no valid company code, or when someone chooses "Switch company".
  const f = form([{ name: 'code', label: 'Company code', required: true, full: true, value: COMPANY, help: 'Your administrator gives you this code, or a link that includes it.' }], {});
  const err = h('p', { class: 'form-alert', role: 'alert', hidden: !message }, message || '');
  f.el.querySelector('button[type=submit]').remove();
  f.el.append(h('div', { class: 'full' }, h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, 'Continue')));
  f.el.addEventListener('submit', (e) => { e.preventDefault(); if (f.validate()) switchCompany(f.values().code); });
  applyBranding({});
  clear(root, h('main', { class: 'login' },
    h('section', { class: 'login-card' }, brandMark({ companyName: 'ISP CRM' }, 'lg'), h('h1', null, 'Which company do you work for?'), err, f.el,
      COMPANY ? button('Go to the main company', () => switchCompany(''), 'ghost btn-block') : null),
    DEMO ? demoCompanies() : null));
}
function demoCompanies() {
  return h('div', { class: 'demo-help' },
    h('p', null, h('strong', null, 'Demo companies. '), 'Each has its own staff, data and branding:'),
    h('ul', { class: 'demo-list' },
      h('li', null, h('a', { href: '?c=main' }, 'Demo Broadband'), ' (code main)'),
      h('li', null, h('a', { href: '?c=skyline' }, 'Skyline Fiber'), ' (code skyline, sign in as admin / Admin1234)'),
      h('li', null, h('a', { href: 'owner.html' }, 'Owner console'), ' (owner / Owner1234): add companies, set limits, open any company')));
}

async function showLogin(message) {
  closeDrawer();
  let branding = { companyName: 'ISP CRM' };
  try { branding = await api('public.branding'); } catch (e) {
    if (e.code === 'COMPANY') return companyPicker(e.message);
    message = message || e.message;
  }
  applyBranding(branding);
  if (branding.notice) message = message || branding.notice;
  const f = form([
    { name: 'username', label: 'Username', required: true, autocomplete: 'username', full: true },
    { name: 'password', label: 'Password', type: 'password', required: true, autocomplete: 'current-password', full: true },
  ], {});
  const err = h('p', { class: 'form-alert', role: 'alert', hidden: !message }, message || '');
  const submit = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, 'Sign in');
  f.el.querySelector('button[type=submit]').remove();
  f.el.append(h('div', { class: 'full' }, submit));
  f.el.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!f.validate()) return;
    err.hidden = true;
    submit.disabled = true; submit.textContent = 'Signing in…';
    try {
      const { token } = await api('auth.login', f.values());
      setToken(token);
      await start();
    } catch (ex) {
      err.textContent = ex.message; err.hidden = false;
      submit.disabled = false; submit.textContent = 'Sign in';
    }
  });
  const demoHelp = DEMO && (!COMPANY || COMPANY === 'main') ? h('div', { class: 'demo-help' },
    h('p', null, h('strong', null, 'Demo mode. '), 'Data is stored only in this browser. Try signing in as different roles to see what each can do:'),
    h('table', { class: 'demo-users' }, h('tbody', null, [
      ['admin', 'Admin1234', 'Super Admin'], ['meera', 'Demo1234', 'Operations Manager'], ['arjun', 'Demo1234', 'Support Agent'],
      ['rohit', 'Demo1234', 'Billing Executive'], ['suresh', 'Demo1234', 'Field Technician'], ['kavya', 'Demo1234', 'Sales Executive'],
    ].map(([u, p, r]) => h('tr', null, h('td', null, h('button', { type: 'button', class: 'linklike', onClick: () => { f.set('username', u); f.set('password', p); submit.focus(); } }, u)), h('td', null, r))))),
    button('Reset demo data', async (e, btn) => { await busy(btn, async () => { await resetDemo(); toast('Demo data reset.'); }); }, 'ghost')) : null;

  const switcher = h('p', { class: 'login-switch muted' }, 'Not with ', branding.companyName || 'this company', '? ',
    h('button', { type: 'button', class: 'linklike', onClick: () => companyPicker() }, 'Switch company'));
  clear(root, h('main', { class: 'login' },
    h('section', { class: 'login-card' }, brandMark(branding, 'lg'), h('h1', null, 'Sign in to the CRM'), err, f.el, switcher),
    demoHelp, DEMO ? demoCompanies() : null));
}

async function showPasswordChange(forced) {
  const f = form([
    { name: 'currentPassword', label: 'Current password', type: 'password', required: true, autocomplete: 'current-password', full: true },
    { name: 'newPassword', label: 'New password', type: 'password', required: true, autocomplete: 'new-password', full: true, help: `At least ${state.settings.passwordMinLength || 8} characters, with a letter and a number.` },
    { name: 'confirm', label: 'Confirm new password', type: 'password', required: true, autocomplete: 'new-password', full: true, validate: (v, all) => v !== all.newPassword ? 'The two passwords do not match.' : '' },
  ], {});
  const submit = async (e, btn) => {
    if (!f.validate()) return;
    const ok = await busy(btn, async () => { const v = f.values(); await api('auth.changePassword', { currentPassword: v.currentPassword, newPassword: v.newPassword }); return true; });
    if (ok) { toast('Password changed.'); if (forced) start(); else closeDrawer(); }
  };
  if (forced) {
    clear(root, h('main', { class: 'login' }, h('section', { class: 'login-card' }, brandMark(state.settings, 'lg'),
      h('h1', null, 'Choose a new password'), h('p', { class: 'muted' }, 'Your administrator set a temporary password. Choose your own to continue.'),
      f.el, button('Change password', submit, 'primary btn-block'), button('Sign out', logout, 'ghost btn-block'))));
    f.el.addEventListener('submit', (e) => { e.preventDefault(); root.querySelector('.btn-primary').click(); });
  } else {
    const { openDrawer } = await import('./ui.js');
    openDrawer({ title: 'Change password', body: f.el, footer: [button('Cancel', closeDrawer, 'ghost'), button('Change password', submit, 'primary')] });
  }
}

async function logout() {
  try { await api('auth.logout'); } catch { /* already signed out */ }
  setToken('');
  showLogin();
}

/* ---------- navigation ---------- */
const NAV = [
  { group: 'Operations', items: [
    { path: 'dashboard', label: 'Dashboard', perm: 'dashboard.view', view: dashboardView },
    { path: 'onboarding', label: 'Onboarding', perm: 'subscribers.view', view: onboardingView },
    { path: 'subscribers', label: 'Subscribers', perm: 'subscribers.view', view: subscribersView, detail: subscriberDetailView },
    { path: 'tickets', label: 'Complaints', perm: 'tickets.view', view: ticketsView, detail: ticketDetailView },
    { path: 'workorders', label: 'Work orders', perm: 'workorders.view', view: workordersView },
  ] },
  { group: 'Sales', items: [{ path: 'leads', label: 'Leads', perm: 'leads.view', view: leadsView }] },
  { group: 'Billing', items: [
    { path: 'invoices', label: 'Invoices', perm: 'billing.view', view: invoicesView },
    { path: 'payments', label: 'Payments', perm: 'billing.view', view: paymentsView },
    { path: 'plans', label: 'Plans', perm: 'plans.view', view: plansView },
  ] },
  { group: 'Network', items: [
    { path: 'network', label: 'Areas and POPs', perm: 'network.view', view: networkView },
    { path: 'inventory', label: 'Inventory', perm: 'inventory.view', view: inventoryView },
  ] },
  { group: 'Insights', items: [{ path: 'reports', label: 'Reports', perm: 'reports.view', view: reportsView }] },
  { group: 'Administration', items: [
    { path: 'users', label: 'Users', perm: 'users.manage', view: usersView },
    { path: 'roles', label: 'Roles and permissions', perm: 'roles.manage', view: rolesView },
    { path: 'settings', label: 'Branding and settings', perm: 'settings.manage', view: settingsView },
    { path: 'audit', label: 'Audit log', perm: 'audit.view', view: auditView },
  ] },
];
const ROUTES = {};
NAV.forEach((g) => g.items.forEach((i) => { ROUTES[i.path] = i; }));

let shell = null;
function buildShell() {
  const nav = h('nav', { class: 'nav', 'aria-label': 'Main' }, NAV.map((g) => {
    const items = g.items.filter((i) => state.can(i.perm));
    if (!items.length) return null;
    return h('div', { class: 'nav-group' }, h('p', { class: 'nav-label' }, g.group),
      items.map((i) => h('a', { href: '#/' + i.path, class: 'nav-item', dataset: { path: i.path } }, i.label)));
  }));
  const results = h('div', { class: 'search-results', role: 'listbox', hidden: true });
  const search = h('input', { type: 'search', class: 'global-search', placeholder: 'Search subscribers, phone numbers, complaints, invoices', 'aria-label': 'Search everything' });
  let timer;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = search.value.trim();
      if (q.length < 2) { results.hidden = true; return; }
      try {
        const hits = await api('search', { q });
        clear(results, hits.length ? hits.map((x) => h('a', { class: 'search-hit', role: 'option', href: hitHref(x), onClick: () => { results.hidden = true; search.value = ''; } },
          h('span', { class: 'hit-type' }, x.type), h('span', { class: 'hit-title' }, x.title), h('span', { class: 'hit-sub' }, x.sub))) : h('p', { class: 'muted pad' }, 'No matches.'));
        results.hidden = false;
      } catch (e) { errorToast(e); }
    }, 250);
  });
  search.addEventListener('keydown', (e) => { if (e.key === 'Escape') { results.hidden = true; search.blur(); } if (e.key === 'Enter') { const a = results.querySelector('a'); if (a) a.click(); } });
  document.addEventListener('click', (e) => { if (!e.target.closest('.search-box')) results.hidden = true; });

  const menuBtn = h('button', { class: 'nav-toggle icon-btn', 'aria-label': 'Open menu', onClick: () => document.body.classList.toggle('nav-open') }, '☰');
  const user = h('details', { class: 'user-menu' },
    h('summary', null, h('span', { class: 'avatar', 'aria-hidden': 'true' }, initials(state.me.fullName)), h('span', { class: 'user-name' }, state.me.fullName)),
    h('div', { class: 'user-pop' },
      h('p', null, h('strong', null, state.me.fullName), h('br'), h('span', { class: 'muted' }, state.me.roleName)),
      state.platformOwner ? null : button('Change password', () => showPasswordChange(false), 'ghost'),
      button('Sign out', logout, 'ghost')));
  const main = h('main', { class: 'content', id: 'main', tabIndex: -1 });
  const banner = companyBanner();
  shell = { main, nav };
  wirePrefetch(nav);
  idleStarted = false; prefetched.clear();
  clear(root, h('div', { class: 'shell' },
    h('aside', { class: 'sidebar' }, brandMark(state.settings), nav, DEMO ? h('p', { class: 'demo-flag' }, 'Demo mode: data is saved in this browser only.') : null),
    h('div', { class: 'scrim-nav', onClick: () => document.body.classList.remove('nav-open') }),
    h('div', { class: 'workspace' },
      h('header', { class: 'topbar' }, menuBtn, h('div', { class: 'search-box' }, search, results), h('span', { class: 'spacer' }), user),
      banner, main)));
}
/* Notices about this company's CRM plan, and a marker when the platform owner is looking in. */
function companyBanner() {
  const c = state.company;
  const notes = [];
  if (state.platformOwner) notes.push(h('span', null, h('strong', null, 'Platform owner view. '), 'You have full rights in ', c ? c.name || c.code : 'this company', '. Changes are recorded in its audit log as platform.owner.'));
  if (c && c.expiresOn) {
    const days = Math.round((new Date(c.expiresOn + 'T23:59:59') - new Date()) / 86400000);
    if (days <= 14) notes.push(h('span', null, h('strong', null, days < 0 ? 'Subscription ended. ' : 'Subscription ending. '),
      `This CRM subscription ${days < 0 ? 'ended' : 'ends'} on ${c.expiresOn}. Contact your CRM provider to renew.`));
  }
  return notes.length ? h('div', { class: 'company-banner', role: 'status' }, notes) : null;
}
function hitHref(x) {
  if (x.entity === 'subscribers') return '#/subscribers/' + x.id;
  if (x.entity === 'tickets') return '#/tickets/' + x.id;
  if (x.entity === 'invoices') return '#/print/invoice/' + x.id;
  return '#/' + (x.entity === 'leads' ? 'leads' : 'workorders') + '?open=' + x.id;
}
function initials(n) { return String(n || '?').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase(); }

/* ---------- routing ---------- */
export function navigate(path) { location.hash = '#/' + path; }
let routeSeq = 0;
let routeKeys = new Set();
let routing = false;
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '') || 'dashboard';
  const [pathPart, query] = raw.split('?');
  return { parts: pathPart.split('/'), params: new URLSearchParams(query || '') };
}
async function route(opts = {}) {
  if (!shell) return;
  const silent = !!opts.silent;  // a redraw with newer data: keep scroll and focus
  if (!silent) {
    closeDrawer();
    applyBranding(state.settings); // undo any unsaved preview from the settings screen
    document.body.classList.remove('nav-open');
  }
  const { parts, params } = parseHash();
  const seq = ++routeSeq;
  if (parts[0] === 'print') { clear(shell.main, loading()); return printView(shell.main, parts[1], parts[2]); }
  let r = ROUTES[parts[0]];
  if (!r || !state.can(r.perm)) {
    const first = NAV.flatMap((g) => g.items).find((i) => state.can(i.perm));
    if (!first) { clear(shell.main, emptyState('Your role has no screens yet.', 'Ask an administrator to give your role some permissions.')); return; }
    if (r) toast('Your role cannot open that screen.', 'warn');
    return navigate(first.path);
  }
  shell.nav.querySelectorAll('.nav-item').forEach((a) => a.setAttribute('aria-current', a.dataset.path === parts[0] ? 'page' : 'false'));
  // Draw off-screen, then swap in one step: with cached data there is no spinner at all.
  const stage = h('div', { class: 'stage' });
  const spin = silent ? null : setTimeout(() => { if (seq === routeSeq) clear(shell.main, loading()); }, 120);
  const keys = recordReads(true);
  routing = true;
  try {
    if (parts[1] && r.detail) await r.detail(stage, parts[1], params);
    else await r.view(stage, params);
  } catch (e) {
    clear(stage, emptyState('This screen could not load.', e.message));
  }
  recordReads(false);
  routing = false;
  clearTimeout(spin);
  if (seq !== routeSeq) return; // the user has already moved on
  routeKeys = keys;
  const y = window.scrollY;
  clear(shell.main, stage);
  if (silent) window.scrollTo(0, y);
  else { shell.main.focus({ preventScroll: true }); window.scrollTo(0, 0); idlePrefetch(); }
}
window.addEventListener('hashchange', () => route());

// When the server's answer differs from the copy on screen, redraw quietly,
// unless the user is typing or has a form open.
let redrawTimer = null;
setRefresher((key) => {
  if (!routeKeys.has(key)) return;
  clearTimeout(redrawTimer);
  redrawTimer = setTimeout(() => {
    const busyNow = document.querySelector('.drawer.open, .modal, dialog[open]') ||
      (document.activeElement && document.activeElement.matches('input, select, textarea') && shell && shell.main.contains(document.activeElement));
    if (busyNow || routing || location.hash.startsWith('#/print')) return;
    route({ silent: true });
  }, 60);
});

/* ---------- prefetch: load screens before they are opened ---------- */
const prefetched = new Map();
async function prefetchRoute(path) {
  const r = ROUTES[path];
  if (!r || !state.can(r.perm) || !shell) return;
  const last = prefetched.get(path);
  if (last && Date.now() - last < 20000) return;
  prefetched.set(path, Date.now());
  try { await r.view(h('div'), new URLSearchParams()); } catch { /* it will load normally when opened */ }
}
let idleStarted = false;
function idlePrefetch() {
  if (idleStarted || DEMO) return;
  idleStarted = true;
  const paths = NAV.flatMap((g) => g.items).filter((i) => state.can(i.perm)).map((i) => i.path).slice(0, 8);
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 400));
  const next = () => {
    const p = paths.shift();
    if (!p || !shell) return;
    idle(() => (routing ? Promise.resolve() : prefetchRoute(p)).then(() => setTimeout(next, 150)));
  };
  setTimeout(next, 800);
}
function wirePrefetch(nav) {
  const go = (e) => { const a = e.target.closest('.nav-item'); if (a) prefetchRoute(a.dataset.path); };
  nav.addEventListener('mouseover', go);
  nav.addEventListener('focusin', go);
  nav.addEventListener('touchstart', go, { passive: true });
}

/* ---------- start ---------- */
export async function refreshLookups() { state.lookups = await api('app.lookups'); }
function useBootstrap(b) {
  Object.assign(state, { me: b.me, permissions: b.permissions, settings: b.settings, enums: b.enums, lookups: b.lookups, onboardingStages: b.onboardingStages, permissionCatalog: b.permissionCatalog,
    company: b.company || null, platformOwner: !!b.platformOwner });
  applyBranding(b.settings);
}
async function start() {
  if (!state.token) return showLogin();
  clear(root, h('div', { class: 'boot' }, loading()));
  try {
    const b = await api('app.bootstrap', {}, { onFresh: (nb) => {
      // Newer profile, permissions, branding or lists arrived after an instant start.
      const shellChanged = JSON.stringify([nb.me, nb.permissions, nb.settings, nb.company && nb.company.expiresOn]) !== JSON.stringify([state.me, state.permissions, state.settings, state.company && state.company.expiresOn]);
      useBootstrap(nb);
      if (nb.me.mustChangePassword) return showPasswordChange(true);
      if (shellChanged && shell && !document.querySelector('.drawer.open')) rebuildShell();
    } });
    useBootstrap(b);
    if (b.me.mustChangePassword) return showPasswordChange(true);
    buildShell();
    route();
  } catch (e) {
    if (e.code === 'AUTH') return showLogin(e.message);
    clear(root, h('main', { class: 'login' }, h('section', { class: 'login-card' }, h('h1', null, 'The CRM could not start'), h('p', null, e.message), button('Try again', start, 'primary'))));
  }
}
on('auth', (msg) => { shell = null; showLogin(msg); });
on('passwordChange', () => showPasswordChange(true));

export function rebuildShell() { buildShell(); route(); }
start();
