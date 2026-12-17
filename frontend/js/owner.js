// Owner console: the platform owner adds companies, sets their limits and expiry,
// suspends or renews them, and opens any company's CRM to manage its users, roles and branding.
import { ownerApi, owner, DEMO, companyTokenKey } from './api.js';
import { h, clear, toast, errorToast, busy, button, form, formDrawer, openDrawer, closeDrawer, confirmDialog,
  dataTable, badge, kv, pageHeader, loading, emptyState, date, num, today } from './ui.js';

const root = document.getElementById('app');
const mark = () => h('div', { class: 'brand brand-lg' }, h('span', { class: 'brand-dot', 'aria-hidden': 'true' }),
  h('span', { class: 'brand-text' }, h('strong', null, 'CRM owner console'), h('span', null, 'Companies, limits and access')));

/* ---------- sign in ---------- */
function showLogin(message) {
  closeDrawer();
  const f = form([
    { name: 'username', label: 'Owner username', required: true, autocomplete: 'username', full: true },
    { name: 'password', label: 'Password', type: 'password', required: true, autocomplete: 'current-password', full: true },
  ], {});
  const err = h('p', { class: 'form-alert', role: 'alert', hidden: !message }, message || '');
  const submit = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, 'Sign in');
  f.el.querySelector('button[type=submit]').remove();
  f.el.append(h('div', { class: 'full' }, submit));
  f.el.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!f.validate()) return;
    err.hidden = true; submit.disabled = true; submit.textContent = 'Signing in…';
    try {
      const r = await ownerApi('owner.login', f.values());
      owner.token = r.token;
      if (r.mustChangePassword) return showPasswordChange(true);
      showCompanies();
    } catch (ex) {
      err.textContent = ex.message; err.hidden = false;
      submit.disabled = false; submit.textContent = 'Sign in';
    }
  });
  clear(root, h('main', { class: 'login' },
    h('section', { class: 'login-card' }, mark(), h('h1', null, 'Sign in as platform owner'), err, f.el,
      h('p', { class: 'login-switch muted' }, h('a', { href: './' }, 'Go to the CRM sign-in page'))),
    DEMO ? h('div', { class: 'demo-help' }, h('p', null, h('strong', null, 'Demo mode. '), 'Sign in as owner / Owner1234.')) : null));
}

function showPasswordChange(forced) {
  const f = form([
    { name: 'currentPassword', label: 'Current password', type: 'password', required: true, autocomplete: 'current-password', full: true },
    { name: 'newPassword', label: 'New password', type: 'password', required: true, autocomplete: 'new-password', full: true, help: 'At least 8 characters, with a letter and a number.' },
    { name: 'confirm', label: 'Confirm new password', type: 'password', required: true, autocomplete: 'new-password', full: true, validate: (v, all) => v !== all.newPassword ? 'The two passwords do not match.' : '' },
  ], {});
  const submit = async (e, btn) => {
    if (!f.validate()) return;
    const ok = await busy(btn, async () => { const v = f.values(); await ownerApi('owner.changePassword', { currentPassword: v.currentPassword, newPassword: v.newPassword }); return true; });
    if (ok) { toast('Password changed.'); if (forced) showCompanies(); else closeDrawer(); }
  };
  if (forced) {
    clear(root, h('main', { class: 'login' }, h('section', { class: 'login-card' }, mark(),
      h('h1', null, 'Choose a new password'), h('p', { class: 'muted' }, 'The owner account has a temporary password. Choose your own to continue.'),
      f.el, button('Change password', submit, 'primary btn-block'), button('Sign out', signOut, 'ghost btn-block'))));
    f.el.addEventListener('submit', (e) => { e.preventDefault(); root.querySelector('.btn-primary').click(); });
  } else {
    openDrawer({ title: 'Change owner password', body: f.el, footer: [button('Cancel', closeDrawer, 'ghost'), button('Change password', submit, 'primary')] });
  }
}

async function signOut() {
  try { await ownerApi('owner.logout'); } catch { /* already signed out */ }
  owner.token = '';
  showLogin();
}

/* Any owner call that finds the session gone returns to the sign-in page. */
async function guarded(fn) {
  try { return await fn(); } catch (e) {
    if (e.code === 'AUTH') { owner.token = ''; showLogin(e.message); return undefined; }
    if (e.code === 'PASSWORD_CHANGE') { showPasswordChange(true); return undefined; }
    throw e;
  }
}

/* ---------- companies ---------- */
const staffLink = (c) => new URL('./?c=' + encodeURIComponent(c.code), location.href).href;
const usage = (n, max) => n == null ? '—' : h('span', { class: 'usage' + (max && n >= max ? ' over' : '') }, num(n) + (max ? ' of ' + num(max) : ''));
function state(c) {
  if (c.status !== 'Active') return badge('Suspended', 'warn');
  if (c.expiresOn && c.expiresOn < today()) return badge('Expired', 'critical');
  return badge('Active', 'good');
}

let main;
async function showCompanies() {
  if (!owner.token) return showLogin();
  const me = await guarded(() => ownerApi('owner.me')).catch((e) => { showLogin(e.message); });
  if (!me) return;
  if (me.mustChangePassword) return showPasswordChange(true);
  main = h('main', { class: 'owner-main', id: 'main', tabIndex: -1 });
  clear(root, h('div', null,
    h('header', { class: 'owner-top' }, h('div', { class: 'brand' }, h('span', { class: 'brand-dot', 'aria-hidden': 'true' }), h('span', { class: 'brand-text' }, h('strong', null, 'CRM owner console'))),
      h('span', { class: 'spacer' }), h('span', { class: 'muted' }, me.fullName || me.username),
      button('Change password', () => showPasswordChange(false), 'ghost'), button('Sign out', signOut, 'ghost')),
    main));
  await renderList();
}

async function renderList() {
  clear(main, loading());
  let list;
  try { list = await guarded(() => ownerApi('owner.companies.list')); } catch (e) { clear(main, emptyState('The companies could not load.', e.message)); return; }
  if (!list) return;
  const active = list.filter((c) => c.status === 'Active' && !(c.expiresOn && c.expiresOn < today())).length;
  const soon = list.filter((c) => c.expiresOn && c.expiresOn >= today() && (new Date(c.expiresOn) - new Date()) / 86400000 <= 14).length;
  const tile = (label, value, sub) => h('div', { class: 'stat' }, h('span', { class: 'stat-label' }, label), h('span', { class: 'stat-value' }, value), sub ? h('span', { class: 'stat-sub' }, sub) : null);
  clear(main,
    pageHeader('Companies', 'Each company has its own staff, data and branding, in its own Google Sheet.', button('Add company', openCreate, 'primary')),
    h('div', { class: 'stats' },
      tile('Companies', num(list.length)), tile('Active', num(active), list.length - active ? `${list.length - active} suspended or expired` : null),
      tile('Ending within 14 days', num(soon)), tile('Active staff users', num(list.reduce((s, c) => s + (c.users || 0), 0)))),
    h('section', { class: 'panel' }, dataTable({
      rows: list, onRowClick: openCompany,
      empty: emptyState('No companies yet.', 'Add your first company to give it its own CRM.'),
      columns: [
        { key: 'name', label: 'Company', render: (c) => h('span', null, h('strong', null, c.name || c.code), c.isDefault ? h('span', { class: 'muted' }, ' (main)') : null, h('br'), h('span', { class: 'muted' }, 'Code: ' + c.code)) },
        { key: 'status', label: 'Status', render: state },
        { key: 'users', label: 'Active users', render: (c) => usage(c.users, c.maxUsers) },
        { key: 'subscribers', label: 'Subscribers', render: (c) => usage(c.subscribers, c.maxSubscribers) },
        { key: 'expiresOn', label: 'Access until', render: (c) => c.expiresOn ? date(c.expiresOn) : 'No end date' },
        { key: 'contactName', label: 'Contact', render: (c) => c.contactName ? h('span', null, c.contactName, h('br'), h('span', { class: 'muted' }, c.contactPhone || c.contactEmail || '')) : '—' },
      ],
    })));
}

const planFields = [
  { name: 'maxUsers', label: 'Maximum active users', type: 'number', min: 0, step: 1, help: '0 or empty means no limit.' },
  { name: 'maxSubscribers', label: 'Maximum subscribers', type: 'number', min: 0, step: 1, help: 'Cancelled and disconnected subscribers do not count. 0 means no limit.' },
  { name: 'expiresOn', label: 'Access until', type: 'date', help: 'After this date staff cannot sign in. Leave empty for no end date.' },
];
const contactFields = [
  { type: 'section', label: 'Contact at the company' },
  { name: 'contactName', label: 'Name' }, { name: 'contactPhone', label: 'Phone', type: 'tel' },
  { name: 'contactEmail', label: 'Email', type: 'email' }, { name: 'notes', label: 'Notes', type: 'textarea' },
];

function openCreate() {
  formDrawer({
    title: 'Add company', subtitle: 'Creates a new Google Sheet for the company, with its own admin account.', wide: true,
    fields: [
      { name: 'name', label: 'Company name', required: true },
      { name: 'code', label: 'Company code', required: true, help: 'Used in the staff link, for example skyline-fiber. Lowercase letters, numbers and dashes.' },
      { name: 'adminPassword', label: 'Temporary password for their admin', type: 'password', required: true, autocomplete: 'new-password', help: 'Their username is admin. They choose a new password at first sign-in.' },
      { type: 'section', label: 'Branding (they can change this later)' },
      { name: 'tagline', label: 'Tagline' }, { name: 'logoUrl', label: 'Logo URL', type: 'url' },
      { name: 'primaryColor', label: 'Main colour', type: 'color', default: '#0B6E69' }, { name: 'accentColor', label: 'Accent colour', type: 'color', default: '#E8A317' },
      { type: 'section', label: 'Plan' }, ...planFields, ...contactFields,
      { name: 'sampleData', label: 'Load sample data, for a trial or a demo', type: 'checkbox', full: true },
    ],
    submitLabel: 'Create company',
    onSubmit: async (v) => {
      const c = await guarded(() => ownerApi('owner.companies.create', v));
      if (!c) return undefined;
      renderList();
      setTimeout(() => showCreated(c), 0);
      return c;
    },
  });
  const code = document.querySelector('.drawer input[name=code]'), name = document.querySelector('.drawer input[name=name]');
  name.addEventListener('input', () => { if (!code.dataset.touched) code.value = name.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30); });
  code.addEventListener('input', () => { code.dataset.touched = '1'; });
}

function copyBox(text) {
  const input = h('input', { type: 'text', readOnly: true, value: text, 'aria-label': 'Staff link' });
  return h('div', { class: 'copy-link' }, input, button('Copy', async () => {
    try { await navigator.clipboard.writeText(text); } catch { input.select(); document.execCommand('copy'); }
    toast('Link copied.');
  }, 'secondary small'));
}

function showCreated(c) {
  openDrawer({
    title: `${c.name} is ready`, subtitle: 'Send these sign-in details to the company\'s administrator.',
    body: [
      kv([['Staff link', staffLink(c)], ['Company code', c.code], ['Admin username', 'admin'], ['Admin password', 'The temporary password you entered']]),
      copyBox(staffLink(c)),
      h('p', { class: 'muted' }, 'Their admin adds staff under Users, sets roles, and changes logo and colours under Branding and settings.'),
    ],
    footer: [button('Open their CRM', () => openCrm(c), 'secondary'), button('Done', closeDrawer, 'primary')],
  });
}

function openCrm(c) {
  // Signs this browser into the company's CRM as the platform owner, in a new tab.
  localStorage.setItem(companyTokenKey(c.code), 'own.' + owner.token);
  localStorage.removeItem('ispcrm.cache:' + c.code);
  window.open('./?c=' + encodeURIComponent(c.code), '_blank', 'noopener');
}

function openCompany(c) {
  const act = (label, fn, kind = 'secondary small') => button(label, async (e, btn) => {
    const done = await busy(btn, () => guarded(fn));
    if (done) { closeDrawer(); renderList(); }
  }, kind);
  openDrawer({
    title: c.name || c.code, subtitle: c.isDefault ? 'Main company: the data that was in the CRM before more companies were added.' : 'Code: ' + c.code, wide: true,
    body: [
      c.error ? h('p', { class: 'form-alert' }, c.error) : null,
      kv([
        ['Status', state(c)], ['Active users', usage(c.users, c.maxUsers)], ['Subscribers', usage(c.subscribers, c.maxSubscribers)],
        ['Access until', c.expiresOn ? date(c.expiresOn) : 'No end date'], ['Contact', [c.contactName, c.contactPhone, c.contactEmail].filter(Boolean).join(' · ')],
        ['Notes', c.notes], ['Added', c.createdAt ? date(c.createdAt) : ''],
      ]),
      h('h3', { class: 'form-section' }, 'Staff link'), copyBox(staffLink(c)),
      h('div', { class: 'owner-actions' },
        button('Open their CRM', () => openCrm(c), 'primary small'),
        button('Edit plan and details', () => openEdit(c), 'secondary small'),
        button('Reset admin password', async () => {
          const v = await confirmDialog({ title: `Reset the admin password for ${c.name || c.code}`, message: 'Their Super Admin is unlocked, signed out everywhere and must choose a new password at next sign-in.',
            confirmLabel: 'Reset password', fields: [{ name: 'password', label: 'Temporary password', type: 'password', required: true, full: true, autocomplete: 'new-password' }] });
          if (!v) return;
          const r = await busy(null, () => guarded(() => ownerApi('owner.companies.resetAdmin', { id: c.id, password: v.password })));
          if (r) toast(`Password reset for ${r.username}. Share it securely.`);
        }, 'secondary small'),
        act('Refresh data from the sheet', async () => { await ownerApi('owner.companies.refreshCache', { id: c.id }); toast('Data will be re-read from the company\'s sheet.'); return true; }),
        c.isDefault ? null : c.status === 'Active'
          ? button('Suspend', async () => {
            if (!await confirmDialog({ title: `Suspend ${c.name}?`, message: 'Their staff are signed out and cannot sign in until you reactivate the company. Their data is kept.', confirmLabel: 'Suspend', danger: true })) return;
            const r = await busy(null, () => guarded(() => ownerApi('owner.companies.update', { id: c.id, data: { status: 'Suspended' } })));
            if (r) { toast(`${c.name} suspended.`); closeDrawer(); renderList(); }
          }, 'ghost small danger-text')
          : act('Reactivate', async () => { await ownerApi('owner.companies.update', { id: c.id, data: { status: 'Active' } }); toast(`${c.name} reactivated.`); return true; })),
    ],
    footer: [button('Close', closeDrawer, 'ghost')],
  });
}

function openEdit(c) {
  formDrawer({
    title: 'Edit ' + (c.name || c.code), subtitle: 'Staff of this company see the new name on their sign-in page.', wide: true,
    fields: [
      { name: 'name', label: 'Company name', required: true },
      { name: 'code', label: 'Company code', required: true, help: 'Changing it changes the staff link; old links stop working.' },
      ...planFields, ...contactFields,
    ],
    values: { ...c, maxUsers: c.maxUsers || '', maxSubscribers: c.maxSubscribers || '' },
    submitLabel: 'Save changes',
    onSubmit: async (v) => {
      const r = await guarded(() => ownerApi('owner.companies.update', { id: c.id, data: v }));
      if (!r) return undefined;
      toast('Company updated.');
      renderList();
      return r;
    },
  });
}

window.addEventListener('unhandledrejection', (e) => { errorToast(e.reason); });
showCompanies();
