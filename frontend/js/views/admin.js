// Users, roles, branding/settings and audit log.
import { state, api } from '../api.js';
import { h, clear, dateTime, badge, pageHeader, dataTable, button, form, formDrawer, openDrawer, closeDrawer, confirmDialog, toast, busy, opts, emptyState, listView } from '../ui.js';
import { applyBranding, brandMark, refreshLookups, rebuildShell } from '../app.js';

/* ---------- users ---------- */
export async function usersView(main) {
  const roles = await api('roles.list');
  const roleOpts = roles.map((r) => ({ value: r.id, label: r.name }));
  const reload = () => usersView(main);
  const minLen = state.settings.passwordMinLength || 8;
  const pwField = (label) => ({ name: 'password', label, type: 'password', required: true, autocomplete: 'new-password',
    help: `At least ${minLen} characters, with a letter and a number. They must change it when they first sign in.` });

  const openUser = (u) => {
    const fields = [
      u ? null : { name: 'username', label: 'Username', required: true, help: 'Lowercase letters, numbers, dots or dashes. Cannot be changed later.' },
      { name: 'fullName', label: 'Full name', required: true },
      { name: 'roleId', label: 'Role', type: 'select', options: roleOpts, required: true },
      { name: 'email', label: 'Email', type: 'email' }, { name: 'phone', label: 'Phone', type: 'tel' },
      u ? { name: 'status', label: 'Account', type: 'select', options: ['Active', 'Disabled'], required: true } : pwField('Temporary password'),
    ].filter(Boolean);
    const extra = u ? h('div', { class: 'row-actions' },
      button('Reset password', async () => {
        const v = await confirmDialog({ title: `Reset password for ${u.fullName}`, message: 'They are signed out everywhere and must choose a new password at next sign-in.', confirmLabel: 'Reset password', fields: [{ ...pwField('Temporary password'), full: true }] });
        if (!v) return;
        await busy(null, async () => { await api('users.resetPassword', { id: u.id, password: v.password }); toast('Password reset. Share the temporary password securely.'); });
      }, 'ghost small'),
      u.locked ? button('Unlock account', async () => { await busy(null, async () => { await api('users.unlock', { id: u.id }); toast('Account unlocked.'); closeDrawer(); reload(); }); }, 'ghost small') : null,
      u.id !== state.me.id ? button('Delete user', async () => {
        if (!await confirmDialog({ title: `Delete ${u.fullName}?`, message: 'Users with work on record cannot be deleted; disable them instead.', confirmLabel: 'Delete user', danger: true })) return;
        await busy(null, async () => { await api('users.delete', { id: u.id }); toast('User deleted.'); closeDrawer(); reload(); });
      }, 'ghost small danger-text') : null) : null;
    formDrawer({
      title: u ? u.fullName : 'Add user', subtitle: u ? `@${u.username}` : 'Give a colleague access to the CRM.', fields, values: u || { status: 'Active' }, extra,
      submitLabel: u ? 'Save changes' : 'Add user',
      onSubmit: async (v) => {
        const r = u ? await api('users.update', { id: u.id, data: v }) : await api('users.create', v);
        toast(u ? 'User updated.' : `${r.fullName} added. Share their username and temporary password.`);
        await refreshLookups(); reload();
        return r;
      },
    });
  };
  const users = await api('users.list', {});
  clear(main,
    pageHeader('Users', planLine(users) || 'People who can sign in. Their role decides what they can see and do.', button('Add user', () => openUser(null), 'primary')),
    h('section', { class: 'panel' }, dataTable({
      rows: users, onRowClick: openUser,
      columns: [
        { key: 'fullName', label: 'Name', render: (u) => h('span', null, u.fullName, h('br'), h('span', { class: 'muted' }, '@' + u.username)) },
        { key: 'roleName', label: 'Role' }, { key: 'email', label: 'Email' }, { key: 'phone', label: 'Phone' },
        { key: 'status', label: 'Account', render: (u) => [badge(u.status), u.locked ? [' ', badge('Locked', 'warn')] : null, u.mustChangePassword ? [' ', badge('Temporary password', 'info')] : null] },
        { key: 'lastLogin', label: 'Last sign-in', render: (u) => u.lastLogin ? dateTime(u.lastLogin) : 'Never' },
      ],
    })));
}

/* The plan limit set by the CRM provider, if any. */
function planLine(users) {
  const c = state.company;
  if (!c || !c.maxUsers) return '';
  const active = users.filter((u) => u.status === 'Active').length;
  return `${active} of ${c.maxUsers} active users allowed by your plan${c.maxSubscribers ? `, and up to ${c.maxSubscribers} subscribers` : ''}. Disabled users do not count.`;
}

/* ---------- roles ---------- */
export async function rolesView(main) {
  const roles = await api('roles.list');
  const reload = () => rolesView(main);
  const openRole = (r) => {
    const locked = r && r.id === 'ROL-ADMIN';
    const granted = new Set(r ? r.permissions : []);
    const name = h('input', { value: r ? r.name : '', required: true, readOnly: locked, 'aria-label': 'Role name' });
    const desc = h('input', { value: r ? r.description : '', readOnly: locked, 'aria-label': 'Description' });
    const matrix = h('div', { class: 'perm-matrix' }, state.permissionCatalog.map((g) => {
      const boxes = g.items.map(([id, label]) => h('label', { class: 'check' }, h('input', { type: 'checkbox', value: id, checked: locked || granted.has(id), disabled: locked }), label));
      const all = h('button', { type: 'button', class: 'linklike small', disabled: locked, onClick: () => {
        const inputs = boxes.map((b) => b.querySelector('input')); const on = !inputs.every((i) => i.checked); inputs.forEach((i) => { i.checked = on; });
      } }, 'All / none');
      return h('fieldset', { class: 'perm-group' }, h('legend', null, g.group, ' ', all), boxes);
    }));
    openDrawer({
      title: r ? r.name : 'New role', subtitle: locked ? 'Super Admin always has every permission.' : 'Tick what people in this role may do.', wide: true,
      body: [h('div', { class: 'form-grid' }, h('div', { class: 'field' }, h('label', null, 'Role name', name)), h('div', { class: 'field' }, h('label', null, 'Description', desc))), matrix],
      footer: [
        r && !r.system ? button('Delete role', async () => {
          if (!await confirmDialog({ title: `Delete ${r.name}?`, confirmLabel: 'Delete role', danger: true })) return;
          await busy(null, async () => { await api('roles.delete', { id: r.id }); toast('Role deleted.'); closeDrawer(); reload(); });
        }, 'ghost danger-text') : null,
        h('span', { class: 'spacer' }), button('Cancel', closeDrawer, 'ghost'),
        locked ? null : button(r ? 'Save role' : 'Create role', async (e, btn) => {
          if (!name.value.trim()) { name.focus(); return toast('Give the role a name.', 'warn'); }
          const permissions = [...matrix.querySelectorAll('input:checked')].map((i) => i.value);
          const ok = await busy(btn, () => api('roles.save', { id: r ? r.id : '', name: name.value, description: desc.value, permissions }));
          if (ok) {
            toast(r ? 'Role saved. Changes apply on each user\'s next action.' : 'Role created.');
            closeDrawer(); reload();
            if (r && r.id === state.me.roleId) { state.permissions = permissions; rebuildShell(); }
          }
        }, 'primary'),
      ],
    });
  };
  clear(main,
    pageHeader('Roles and permissions', 'A role is a set of permissions. Built-in roles can be edited but not deleted.', button('New role', () => openRole(null), 'primary')),
    h('section', { class: 'panel' }, dataTable({
      rows: roles, onRowClick: openRole,
      columns: [
        { key: 'name', label: 'Role', render: (r) => h('span', null, r.name, r.system ? h('span', { class: 'muted' }, ' (built in)') : null) },
        { key: 'description', label: 'Description' },
        { key: 'permissions', label: 'Permissions', align: 'right', render: (r) => r.permissions.includes('*') ? 'All' : String(r.permissions.length) },
        { key: 'userCount', label: 'Users', align: 'right' },
      ],
    })));
}

/* ---------- settings & branding ---------- */
const SETTING_GROUPS = [
  { title: 'Brand', hint: 'Shown on the sign-in page, the sidebar, invoices and receipts.', fields: [
    { name: 'companyName', label: 'Company name', required: true }, { name: 'tagline', label: 'Tagline' },
    { name: 'logoUrl', label: 'Logo image URL', full: true, help: 'A square PNG or SVG works best. Host it in the GitHub repository (for example assets/logo.png) or any public URL.' },
    { name: 'primaryColor', label: 'Brand colour', type: 'color' }, { name: 'accentColor', label: 'Highlight colour', type: 'color' },
  ] },
  { title: 'Company details for invoices', fields: [
    { name: 'address', label: 'Registered address', type: 'textarea', rows: 2 }, { name: 'phone', label: 'Phone' }, { name: 'email', label: 'Email', type: 'email' },
    { name: 'website', label: 'Website' }, { name: 'taxLabel', label: 'Tax ID label', placeholder: 'GSTIN' }, { name: 'taxId', label: 'Tax ID' },
    { name: 'invoiceFooter', label: 'Invoice footer', type: 'textarea', rows: 2 },
  ] },
  { title: 'Money', fields: [
    { name: 'currencyCode', label: 'Currency code', placeholder: 'INR', help: 'ISO code such as INR, USD, NGN, KES.' }, { name: 'currencySymbol', label: 'Currency symbol' },
    { name: 'locale', label: 'Number and date format', placeholder: 'en-IN' }, { name: 'defaultTaxPercent', label: 'Default tax %', type: 'number', min: 0 },
    { name: 'invoiceDueDays', label: 'Invoice due after (days)', type: 'number', min: 0 }, { name: 'autoSuspendGraceDays', label: 'Suspend after expiry (days)', type: 'number', min: 0 },
    { name: 'paymentMethods', label: 'Payment methods', full: true, help: 'Comma-separated.' },
  ] },
  { title: 'Complaints', fields: [
    { name: 'slaCritical', label: 'Critical: resolve within (hours)', type: 'number', min: 1 }, { name: 'slaHigh', label: 'High (hours)', type: 'number', min: 1 },
    { name: 'slaMedium', label: 'Medium (hours)', type: 'number', min: 1 }, { name: 'slaLow', label: 'Low (hours)', type: 'number', min: 1 },
    { name: 'ticketCategories', label: 'Complaint categories', full: true, help: 'Comma-separated.' },
  ] },
  { title: 'Lists', fields: [
    { name: 'leadSources', label: 'Lead sources', full: true, help: 'Comma-separated.' }, { name: 'kycTypes', label: 'Accepted ID documents', full: true, help: 'Comma-separated.' },
  ] },
  { title: 'Numbering', hint: 'Prefixes for new records. Existing numbers do not change.', fields: [
    { name: 'accountPrefix', label: 'Subscriber accounts' }, { name: 'ticketPrefix', label: 'Complaints' }, { name: 'woPrefix', label: 'Work orders' },
    { name: 'leadPrefix', label: 'Leads' }, { name: 'invoicePrefix', label: 'Invoices' }, { name: 'receiptPrefix', label: 'Receipts' },
  ] },
  { title: 'Security', fields: [
    { name: 'sessionHours', label: 'Sign-in lasts (hours)', type: 'number', min: 1 }, { name: 'passwordMinLength', label: 'Minimum password length', type: 'number', min: 6 },
    { name: 'maxLoginAttempts', label: 'Lock after failed attempts', type: 'number', min: 3 }, { name: 'lockMinutes', label: 'Lock for (minutes)', type: 'number', min: 1 },
  ] },
];

export function settingsView(main) {
  const forms = SETTING_GROUPS.map((g) => ({ g, f: form(g.fields, state.settings) }));
  const preview = h('div', { class: 'brand-preview' });
  const brand = forms[0].f;
  const paint = () => {
    const v = brand.values();
    applyBranding({ ...state.settings, ...v });
    clear(preview, h('div', { class: 'preview-side' }, brandMark(v), h('span', { class: 'nav-item', 'aria-current': 'page' }, 'Dashboard'), h('span', { class: 'nav-item' }, 'Subscribers')),
      h('div', { class: 'preview-main' }, h('button', { type: 'button', class: 'btn btn-primary' }, 'Primary button'), h('a', { href: '#/settings' }, 'A link')));
  };
  brand.el.addEventListener('input', paint);
  paint();
  const save = button('Save settings', async (e, btn) => {
    if (!forms.every(({ f }) => f.validate())) return;
    const values = Object.assign({}, ...forms.map(({ f }) => f.values()));
    const s = await busy(btn, () => api('settings.update', { values }));
    if (s) { state.settings = { ...state.settings, ...s }; toast('Settings saved.'); rebuildShell(); }
  }, 'primary');
  clear(main,
    pageHeader('Branding and settings', 'Make the CRM yours: brand, invoice details, SLAs, numbering and security.', save),
    h('div', { class: 'settings-grid' },
      forms.map(({ g, f }, i) => h('section', { class: 'panel' }, h('h2', null, g.title), g.hint ? h('p', { class: 'muted' }, g.hint) : null, f.el, i === 0 ? [h('h3', null, 'Preview'), preview] : null))),
    h('div', { class: 'sticky-save' }, save.cloneNode(true)));
  main.querySelector('.sticky-save .btn').addEventListener('click', () => save.click());
}

/* ---------- audit ---------- */
export async function auditView(main) {
  const st = { q: '', page: 1, filters: {} };
  const out = h('div');
  const pager = h('div', { class: 'pager' });
  async function load() {
    const res = await api('audit.list', { q: st.q, page: st.page, pageSize: 50, filters: st.filters });
    clear(out, dataTable({
      rows: res.rows,
      columns: [
        { key: 'at', label: 'When', render: (r) => dateTime(r.at) }, { key: 'username', label: 'User' }, { key: 'action', label: 'Action' },
        { key: 'entity', label: 'Record', render: (r) => r.entity === 'Subscribers' && r.entityId ? h('a', { href: '#/subscribers/' + r.entityId }, r.entity) : r.entity },
        { key: 'details', label: 'Details', render: (r) => h('span', { class: 'mono-ish clip', title: r.details }, r.details) },
      ],
      empty: emptyState('No matching activity.'),
    }));
    const pages = Math.max(1, Math.ceil(res.total / res.pageSize));
    clear(pager, h('span', { class: 'muted' }, `${res.total} entries`), pages > 1 ? h('div', { class: 'pager-btns' },
      button('Newer', () => { st.page--; load(); }, 'ghost', { disabled: st.page <= 1 }), h('span', { class: 'muted' }, `Page ${st.page} of ${pages}`),
      button('Older', () => { st.page++; load(); }, 'ghost', { disabled: st.page >= pages })) : null);
  }
  const search = h('input', { type: 'search', class: 'search', placeholder: 'Search user, action or details', 'aria-label': 'Search audit log' });
  let t; search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { st.q = search.value; st.page = 1; load(); }, 250); });
  const entity = h('select', { 'aria-label': 'Record type', onChange: () => { st.filters.entity = entity.value; st.page = 1; load(); } }, h('option', { value: '' }, 'Record: all'),
    ['Subscribers', 'Tickets', 'WorkOrders', 'Invoices', 'Payments', 'Leads', 'Users', 'Roles', 'Settings', 'Plans', 'Areas', 'Inventory'].map((x) => h('option', { value: x }, x)));
  const user = h('select', { 'aria-label': 'User', onChange: () => { st.filters.userId = user.value; st.page = 1; load(); } }, h('option', { value: '' }, 'User: all'), opts.users().map((o) => h('option', { value: o.value }, o.label)));
  clear(main, pageHeader('Audit log', 'Every change and sign-in, newest first. Entries cannot be edited from the CRM.'),
    h('section', { class: 'panel list-view' }, h('div', { class: 'toolbar' }, search, entity, user), out, pager));
  await load();
}
